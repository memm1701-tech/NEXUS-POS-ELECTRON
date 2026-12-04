'use strict';

/**
 * Motor centralizado para Productos Compuestos (Combos / Recetas / Kits).
 * Gestiona normalización, cálculo de stock armable virtual, expansión y consolidación
 * de consumo de componentes para ventas, anulaciones y notas de crédito.
 */

function parseJsonSeguro(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    if (typeof raw !== 'string') return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
        return {};
    }
}

function esProductoNoFisico(item) {
    if (!item) return true;
    const nombre = String(item.nombre || item.name || '').toUpperCase();
    const id = String(item.id || item.producto_id || item.producto_ID || '').toUpperCase();
    return (
        id === 'PAGO-DEUDA' ||
        nombre.includes('ABONO') ||
        nombre.includes('DEUDA') ||
        nombre.includes('SERVICIO')
    );
}

/**
 * Normaliza y consolida una lista de componentes de un producto compuesto.
 * Impide auto-referencia (ciclo directo) y cantidades <= 0.
 */
function normalizarComponentes(rawComponentes, productoPadreId = null) {
    let lista = rawComponentes;
    if (typeof lista === 'string') {
        try {
            lista = JSON.parse(lista);
        } catch (_) {
            lista = [];
        }
    }
    if (!Array.isArray(lista)) return [];

    const padreClean = productoPadreId ? String(productoPadreId).trim() : null;
    const consolidados = new Map();

    for (const raw of lista) {
        if (!raw || typeof raw !== 'object') continue;
        const compIdRaw = raw.producto_id || raw.producto_hijo_id || raw.id || raw.producto_ID;
        if (!compIdRaw) continue;

        const compId = String(compIdRaw).trim();
        if (!compId || (padreClean && compId === padreClean)) continue;

        const cant = parseFloat(raw.cantidad ?? raw.qty ?? 0);
        if (!Number.isFinite(cant) || cant <= 0) continue;

        const costoRaw = parseFloat(raw.costo_unitario ?? raw.precio_compra ?? raw.costo ?? 0);
        const costoUnit = Number.isFinite(costoRaw) && costoRaw >= 0 ? costoRaw : 0;

        if (consolidados.has(compId)) {
            const prev = consolidados.get(compId);
            prev.cantidad = Number((prev.cantidad + cant).toFixed(4));
            if (!prev.nombre && (raw.nombre || raw.nombre_hijo)) {
                prev.nombre = String(raw.nombre || raw.nombre_hijo).trim();
            }
            if (!prev.codigo && (raw.codigo || raw.codigo_hijo)) {
                prev.codigo = String(raw.codigo || raw.codigo_hijo).trim();
            }
        } else {
            consolidados.set(compId, {
                producto_id: compId,
                nombre: String(raw.nombre || raw.nombre_hijo || '').trim(),
                codigo: String(raw.codigo || raw.codigo_hijo || '').trim(),
                cantidad: Number(cant.toFixed(4)),
                unidad: String(raw.unidad || raw.unit || 'UN').trim().toUpperCase() || 'UN',
                costo_unitario: Number(costoUnit.toFixed(4)),
                moneda: String(raw.moneda || raw.currency || 'USD').trim().toUpperCase() || 'USD'
            });
        }
    }

    return Array.from(consolidados.values());
}

/**
 * Extrae el flag es_compuesto (0/1) y el arreglo normalizado de componentes
 * combinando columnas de tabla y datos_json.
 */
function extraerInfoCompuestoDeProducto(rowOrObj) {
    if (!rowOrObj || typeof rowOrObj !== 'object') {
        return { esCompuesto: false, es_compuesto: 0, componentes: [] };
    }
    const datos = parseJsonSeguro(rowOrObj.datos_json);
    const idPadre = rowOrObj.id || rowOrObj.producto_ID || rowOrObj.producto_id || datos.id || datos.producto_ID || null;

    const rawComponentes = Array.isArray(rowOrObj.componentes)
        ? rowOrObj.componentes
        : (Array.isArray(datos.componentes) ? datos.componentes : []);

    const componentes = normalizarComponentes(rawComponentes, idPadre);
    const flagExplicito =
        rowOrObj.es_compuesto === 1 ||
        rowOrObj.es_compuesto === true ||
        rowOrObj.es_compuesto === '1' ||
        datos.es_compuesto === 1 ||
        datos.es_compuesto === true ||
        datos.es_compuesto === '1';

    const esCompuesto = Boolean(flagExplicito && componentes.length > 0);
    return {
        esCompuesto,
        es_compuesto: esCompuesto ? 1 : 0,
        componentes: esCompuesto ? componentes : []
    };
}

/**
 * Sincroniza la tabla relacional producto_componentes con la definición actual del producto padre.
 */
function sincronizarComponentesProductoDb(dbConn, productoPadreId, companyId, esCompuesto, componentes, fechaMod = null, estadoSync = 0) {
    if (!dbConn || !productoPadreId) return { changes: 0 };
    const padreId = String(productoPadreId).trim();
    if (!padreId) return { changes: 0 };

    const normalizados = esCompuesto ? normalizarComponentes(componentes, padreId) : [];

    const ejecutar = () => {
        dbConn.prepare('DELETE FROM producto_componentes WHERE producto_padre_id = ?').run(padreId);
        if (!esCompuesto || normalizados.length === 0) {
            return { changes: 0 };
        }

        const stmtInsert = dbConn.prepare(`
            INSERT INTO producto_componentes (
                id, company_id, producto_padre_id, producto_hijo_id,
                nombre_hijo, codigo_hijo, cantidad, unidad, costo_unitario,
                status, estado_sync, fecha_modificacion
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, COALESCE(?, datetime('now', '-4 hours')))
        `);

        let inserted = 0;
        for (const comp of normalizados) {
            const rowId = `${padreId}__${comp.producto_id}`;
            stmtInsert.run(
                rowId,
                companyId || null,
                padreId,
                comp.producto_id,
                comp.nombre || '',
                comp.codigo || '',
                comp.cantidad,
                comp.unidad || 'UN',
                comp.costo_unitario || 0,
                estadoSync ? 1 : 0,
                fechaMod || null
            );
            inserted++;
        }
        return { changes: inserted };
    };

    if (typeof dbConn.transaction === 'function') {
        return dbConn.transaction(ejecutar)();
    }
    return ejecutar();
}

/**
 * Obtiene los componentes de un producto desde producto_componentes (con fallback a datos_json).
 */
function obtenerComponentesProductoDb(dbConn, productoPadreId) {
    if (!dbConn || !productoPadreId) return [];
    const padreId = String(productoPadreId).trim();

    try {
        const filas = dbConn.prepare(`
            SELECT producto_hijo_id as producto_id, nombre_hijo as nombre, codigo_hijo as codigo,
                   cantidad, unidad, costo_unitario
            FROM producto_componentes
            WHERE producto_padre_id = ? AND COALESCE(status, 1) != -1
        `).all(padreId);

        if (Array.isArray(filas) && filas.length > 0) {
            return normalizarComponentes(filas, padreId);
        }
    } catch (_) {
        // Fallback a datos_json si la tabla aún no existiera en algún entorno legado
    }

    try {
        const row = dbConn.prepare('SELECT id, es_compuesto, datos_json FROM productos_locales WHERE id = ?').get(padreId);
        if (row) {
            return extraerInfoCompuestoDeProducto(row).componentes;
        }
    } catch (_) {}

    return [];
}

/**
 * Devuelve qué productos compuestos activos usan a productoHijoId como ingrediente/componente.
 */
function obtenerPadresQueUsanComponenteDb(dbConn, productoHijoId, companyId = null) {
    if (!dbConn || !productoHijoId) return [];
    const hijoId = String(productoHijoId).trim();
    const encontrados = new Map();

    try {
        let sql = `
            SELECT pc.producto_padre_id AS id, p.nombre, p.codigo, pc.cantidad, pc.unidad
            FROM producto_componentes pc
            INNER JOIN productos_locales p ON p.id = pc.producto_padre_id
            WHERE pc.producto_hijo_id = ?
              AND COALESCE(pc.status, 1) != -1
              AND COALESCE(p.status, 1) != -1
              AND COALESCE(p.es_compuesto, 0) = 1
        `;
        const params = [hijoId];
        if (companyId) {
            sql += ' AND p.company_id = ?';
            params.push(String(companyId));
        }
        const rows = dbConn.prepare(sql).all(...params);
        for (const r of rows) {
            encontrados.set(String(r.id), {
                id: String(r.id),
                nombre: r.nombre || '',
                codigo: r.codigo || '',
                cantidad: Number(r.cantidad) || 0,
                unidad: r.unidad || 'UN'
            });
        }
    } catch (_) {}

    // Fallback por si hay compuestos antiguos guardados solo en datos_json
    try {
        let sqlProd = `
            SELECT id, nombre, codigo, es_compuesto, datos_json
            FROM productos_locales
            WHERE COALESCE(status, 1) != -1
              AND (COALESCE(es_compuesto, 0) = 1 OR datos_json LIKE '%"componentes"%')
        `;
        const paramsProd = [];
        if (companyId) {
            sqlProd += ' AND company_id = ?';
            paramsProd.push(String(companyId));
        }
        const prods = dbConn.prepare(sqlProd).all(...paramsProd);
        for (const p of prods) {
            if (encontrados.has(String(p.id))) continue;
            const info = extraerInfoCompuestoDeProducto(p);
            if (!info.esCompuesto) continue;
            const match = info.componentes.find(c => c.producto_id === hijoId);
            if (match) {
                encontrados.set(String(p.id), {
                    id: String(p.id),
                    nombre: p.nombre || '',
                    codigo: p.codigo || '',
                    cantidad: match.cantidad,
                    unidad: match.unidad
                });
            }
        }
    } catch (_) {}

    return Array.from(encontrados.values());
}

/**
 * Construye un Map<producto_id, stock> desde un arreglo de filas de stock, Map u objeto plano.
 */
function normalizarMapaStock(stockMapOrArray) {
    if (stockMapOrArray instanceof Map) return stockMapOrArray;
    const mapa = new Map();
    if (Array.isArray(stockMapOrArray)) {
        for (const row of stockMapOrArray) {
            if (!row) continue;
            const pId = row.producto_id || row.id || row.producto_ID;
            if (!pId) continue;
            const val = parseFloat(row.stock_sucursal ?? row.cantidad_real ?? row.stock ?? 0);
            mapa.set(String(pId), Number.isFinite(val) ? val : 0);
        }
    } else if (stockMapOrArray && typeof stockMapOrArray === 'object') {
        for (const [k, v] of Object.entries(stockMapOrArray)) {
            const val = parseFloat(v);
            mapa.set(String(k), Number.isFinite(val) ? val : 0);
        }
    }
    return mapa;
}

/**
 * Calcula cuántas unidades completas de un producto compuesto pueden armarse
 * con el stock actual de sus componentes.
 */
function calcularStockArmableCompuesto(componentes, stockMapOrArray) {
    const lista = normalizarComponentes(componentes);
    if (lista.length === 0) return 0;

    const mapaStock = normalizarMapaStock(stockMapOrArray);
    let minArmables = Infinity;

    for (const comp of lista) {
        const cantReq = parseFloat(comp.cantidad) || 0;
        if (cantReq <= 0) continue;
        const stockHijo = Math.max(0, mapaStock.get(comp.producto_id) || 0);
        const armables = Math.floor((stockHijo + 1e-9) / cantReq);
        if (armables < minArmables) {
            minArmables = armables;
        }
    }

    if (!Number.isFinite(minArmables)) return 0;
    return Math.max(0, minArmables);
}

/**
 * Expande los ítems vendidos/anulados que sean productos compuestos en sus componentes físicos
 * y consolida las cantidades totales requeridas por producto_id.
 *
 * @param {object|null} dbConn Conexión SQLite (opcional si los ítems ya traen datos_json/componentes)
 * @param {Array} items Ítems de carrito o factura
 * @param {object} opciones { usarSnapshot: boolean }
 */
function expandirYConsolidarItemsStock(dbConn, items, opciones = {}) {
    const listaItems = Array.isArray(items) ? items : [];
    const usarSnapshot = Boolean(opciones && opciones.usarSnapshot);

    const consolidado = new Map();
    const itemsOriginalesConSnapshot = [];
    let huboCompuestos = false;

    const stmtProducto = dbConn
        ? dbConn.prepare('SELECT id, nombre, es_compuesto, datos_json FROM productos_locales WHERE id = ?')
        : null;

    const agregarRequerimiento = (prodId, cant, nombre, sucursalId, origenPadre = null) => {
        const key = `${prodId}__${sucursalId || ''}`;
        const prev = consolidado.get(key);
        if (prev) {
            prev.cantidad = Number((prev.cantidad + cant).toFixed(4));
            if (origenPadre && !prev.origenes.includes(origenPadre)) {
                prev.origenes.push(origenPadre);
            }
            if (!prev.nombre && nombre) prev.nombre = nombre;
        } else {
            consolidado.set(key, {
                id: prodId,
                producto_id: prodId,
                nombre: nombre || prodId,
                cantidad: Number(cant.toFixed(4)),
                sucursalId: sucursalId || undefined,
                sucursal_id: sucursalId || undefined,
                _es_expansion_componente: true,
                origenes: origenPadre ? [origenPadre] : []
            });
        }
    };

    for (const item of listaItems) {
        if (!item || typeof item !== 'object') continue;
        const prodId = item.id || item.producto_id || item.producto_ID || item.productId;
        if (!prodId) continue;

        const clonItem = { ...item };
        if (esProductoNoFisico(item)) {
            itemsOriginalesConSnapshot.push(clonItem);
            continue;
        }

        const cantPadre = parseFloat(item.cantidad ?? item.quantity ?? item.qty ?? 0);
        if (!Number.isFinite(cantPadre) || cantPadre <= 0) {
            itemsOriginalesConSnapshot.push(clonItem);
            continue;
        }

        const sIdItem = item.sucursalId || item.sucursal_id || null;
        const nombrePadre = String(item.nombre || item.name || prodId).trim();

        // 1. Si ya viene marcado como expansión ya calculada o si es anulación/NC con snapshot previo
        if (item._es_expansion_componente) {
            agregarRequerimiento(String(prodId), cantPadre, nombrePadre, sIdItem);
            itemsOriginalesConSnapshot.push(clonItem);
            continue;
        }

        if (usarSnapshot && Array.isArray(item.componentes_descontados) && item.componentes_descontados.length > 0) {
            huboCompuestos = true;
            for (const snap of item.componentes_descontados) {
                const hId = snap.producto_id || snap.id;
                const hCant = parseFloat(snap.cantidad_total ?? snap.cantidad ?? 0);
                if (hId && Number.isFinite(hCant) && hCant > 0) {
                    agregarRequerimiento(String(hId), hCant, snap.nombre || String(hId), sIdItem, nombrePadre);
                }
            }
            itemsOriginalesConSnapshot.push(clonItem);
            continue;
        }

        // 2. Determinar si el ítem es compuesto desde el payload o desde BD
        let info = extraerInfoCompuestoDeProducto(item);
        if ((!info.esCompuesto || info.componentes.length === 0) && dbConn) {
            try {
                const rowDb = stmtProducto.get(String(prodId));
                if (rowDb) {
                    info = extraerInfoCompuestoDeProducto(rowDb);
                }
                if ((!info.esCompuesto || info.componentes.length === 0) && rowDb && Number(rowDb.es_compuesto) === 1) {
                    const compsTabla = obtenerComponentesProductoDb(dbConn, String(prodId));
                    if (compsTabla.length > 0) {
                        info = { esCompuesto: true, es_compuesto: 1, componentes: compsTabla };
                    }
                }
            } catch (_) {}
        }

        if (info.esCompuesto && info.componentes.length > 0) {
            huboCompuestos = true;
            const snapshot = [];
            const visitados = new Set([String(prodId)]);

            for (const comp of info.componentes) {
                if (!comp.producto_id || visitados.has(comp.producto_id)) continue;
                const cantTotalComp = Number((cantPadre * comp.cantidad).toFixed(4));
                if (cantTotalComp <= 0) continue;

                // Soporta 1 nivel de seguridad sin permitir ciclos si un componente no tuviera anulación previa
                agregarRequerimiento(
                    comp.producto_id,
                    cantTotalComp,
                    comp.nombre || comp.producto_id,
                    sIdItem,
                    nombrePadre
                );

                snapshot.push({
                    producto_id: comp.producto_id,
                    nombre: comp.nombre || '',
                    unidad: comp.unidad || 'UN',
                    cantidad_unitaria: comp.cantidad,
                    cantidad_total: cantTotalComp
                });
            }

            clonItem.es_compuesto = 1;
            clonItem.componentes_descontados = snapshot;
        } else {
            agregarRequerimiento(String(prodId), cantPadre, nombrePadre, sIdItem);
        }

        itemsOriginalesConSnapshot.push(clonItem);
    }

    const itemsExpandidos = Array.from(consolidado.values()).map(req => ({
        ...req,
        nombreDisplay: req.origenes.length > 0
            ? `${req.nombre} (requerido por: ${req.origenes.join(', ')})`
            : req.nombre
    }));

    return {
        itemsExpandidos,
        itemsOriginalesConSnapshot,
        huboCompuestos
    };
}

module.exports = {
    parseJsonSeguro,
    esProductoNoFisico,
    normalizarComponentes,
    extraerInfoCompuestoDeProducto,
    sincronizarComponentesProductoDb,
    obtenerComponentesProductoDb,
    obtenerPadresQueUsanComponenteDb,
    calcularStockArmableCompuesto,
    expandirYConsolidarItemsStock
};
