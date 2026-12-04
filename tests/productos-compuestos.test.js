'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createSqliteTestDb, loadSchemaObject } = require('./helpers/sqlite-test-db');
const compSvc = require('../services/productos-compuestos');

test('Esquemas local, maestro y maestroLocal incluyen es_compuesto DEFAULT 0 y tabla producto_componentes', () => {
    for (const target of ['local', 'maestro', 'maestroLocal']) {
        const schema = loadSchemaObject(target);
        assert.ok(schema.productos_locales.es_compuesto, `${target}.productos_locales debe tener es_compuesto`);
        assert.match(schema.productos_locales.es_compuesto, /INTEGER\s+DEFAULT\s+0/i);
        assert.ok(schema.producto_componentes, `${target} debe definir tabla producto_componentes`);
        assert.ok(schema.producto_componentes.producto_padre_id);
        assert.ok(schema.producto_componentes.producto_hijo_id);
        assert.ok(schema.producto_componentes.cantidad);
    }

    const db = createSqliteTestDb('local');
    db.prepare(`
        INSERT INTO productos_locales (id, company_id, nombre, precio)
        VALUES ('P-SIMPLE', 'EMP-1', 'Pan', 1.0)
    `).run();
    const row = db.prepare('SELECT es_compuesto FROM productos_locales WHERE id = ?').get('P-SIMPLE');
    assert.equal(row.es_compuesto, 0);
    db.close();
});

test('normalizarComponentes evita auto-referencia, filtra <= 0 y consolida duplicados', () => {
    const res = compSvc.normalizarComponentes([
        { producto_id: 'PADRE-1', nombre: 'Auto', cantidad: 1 },
        { producto_id: 'PAN', nombre: 'Pan', cantidad: 1, unidad: 'un' },
        { producto_id: 'PAN', nombre: 'Pan', cantidad: 1, unidad: 'un' },
        { producto_id: 'CARNE', nombre: 'Carne', cantidad: 0.18, unidad: 'kg', costo_unitario: 6.5 },
        { producto_id: 'ZERO', nombre: 'Invalido', cantidad: 0 }
    ], 'PADRE-1');

    assert.equal(res.length, 2);
    assert.equal(res[0].producto_id, 'PAN');
    assert.equal(res[0].cantidad, 2);
    assert.equal(res[0].unidad, 'UN');
    assert.equal(res[1].producto_id, 'CARNE');
    assert.equal(res[1].cantidad, 0.18);
    assert.equal(res[1].unidad, 'KG');
});

test('calcularStockArmableCompuesto calcula mínimo armable con enteros y decimales (carnicería)', () => {
    const recetaHamburguesa = [
        { producto_id: 'PAN', cantidad: 1 },
        { producto_id: 'CARNE', cantidad: 0.2 },
        { producto_id: 'QUESO', cantidad: 2 }
    ];

    const stock = [
        { producto_id: 'PAN', cantidad_real: 20 },
        { producto_id: 'CARNE', cantidad_real: 0.6 }, // Exacto para 3 (prueba precisión flotante 0.6 / 0.2)
        { producto_id: 'QUESO', cantidad_real: 50 }
    ];

    assert.equal(compSvc.calcularStockArmableCompuesto(recetaHamburguesa, stock), 3);

    const stockSinCarne = [
        { producto_id: 'PAN', cantidad_real: 20 },
        { producto_id: 'CARNE', cantidad_real: 0.15 },
        { producto_id: 'QUESO', cantidad_real: 50 }
    ];
    assert.equal(compSvc.calcularStockArmableCompuesto(recetaHamburguesa, stockSinCarne), 0);
});

test('sincronizarComponentesProductoDb, obtenerPadresQueUsanComponenteDb y conversión reversible', () => {
    const db = createSqliteTestDb('local');

    db.prepare(`INSERT INTO productos_locales (id, company_id, nombre, precio, es_compuesto) VALUES ('PAN', 'EMP-1', 'Pan Hamburguesa', 0.5, 0)`).run();
    db.prepare(`INSERT INTO productos_locales (id, company_id, nombre, precio, es_compuesto) VALUES ('CARNE', 'EMP-1', 'Carne Molida', 8.0, 0)`).run();
    db.prepare(`INSERT INTO productos_locales (id, company_id, nombre, codigo, precio, es_compuesto, datos_json) VALUES ('HAMB-1', 'EMP-1', 'Hamburguesa Clásica', 'H01', 5.0, 1, ?)`).run(
        JSON.stringify({
            es_compuesto: true,
            componentes: [
                { producto_id: 'PAN', nombre: 'Pan Hamburguesa', cantidad: 1, unidad: 'UN' },
                { producto_id: 'CARNE', nombre: 'Carne Molida', cantidad: 0.18, unidad: 'KG' }
            ]
        })
    );

    compSvc.sincronizarComponentesProductoDb(db, 'HAMB-1', 'EMP-1', true, [
        { producto_id: 'PAN', nombre: 'Pan Hamburguesa', cantidad: 1, unidad: 'UN' },
        { producto_id: 'CARNE', nombre: 'Carne Molida', cantidad: 0.18, unidad: 'KG' }
    ]);

    const comps = compSvc.obtenerComponentesProductoDb(db, 'HAMB-1');
    assert.equal(comps.length, 2);

    const padresDePan = compSvc.obtenerPadresQueUsanComponenteDb(db, 'PAN', 'EMP-1');
    assert.equal(padresDePan.length, 1);
    assert.equal(padresDePan[0].id, 'HAMB-1');

    // Revertir de compuesto a simple
    db.prepare(`UPDATE productos_locales SET es_compuesto = 0, datos_json = '{}' WHERE id = 'HAMB-1'`).run();
    compSvc.sincronizarComponentesProductoDb(db, 'HAMB-1', 'EMP-1', false, []);
    assert.equal(compSvc.obtenerComponentesProductoDb(db, 'HAMB-1').length, 0);
    assert.equal(compSvc.obtenerPadresQueUsanComponenteDb(db, 'PAN', 'EMP-1').length, 0);

    db.close();
});

test('expandirYConsolidarItemsStock consolida carritos mixtos y respeta snapshot en anulaciones', () => {
    const db = createSqliteTestDb('local');

    db.prepare(`INSERT INTO productos_locales (id, company_id, nombre, es_compuesto) VALUES ('PAN', 'EMP-1', 'Pan', 0)`).run();
    db.prepare(`INSERT INTO productos_locales (id, company_id, nombre, es_compuesto) VALUES ('CARNE', 'EMP-1', 'Carne', 0)`).run();
    db.prepare(`INSERT INTO productos_locales (id, company_id, nombre, es_compuesto, datos_json) VALUES ('HAMB', 'EMP-1', 'Hamburguesa', 1, ?)`).run(
        JSON.stringify({
            es_compuesto: true,
            componentes: [
                { producto_id: 'PAN', nombre: 'Pan', cantidad: 1, unidad: 'UN' },
                { producto_id: 'CARNE', nombre: 'Carne', cantidad: 0.25, unidad: 'KG' }
            ]
        })
    );

    // Venta mixta: 2 Hamburguesas + 1 Pan suelto + 1 Abono (ignorado)
    const resVenta = compSvc.expandirYConsolidarItemsStock(db, [
        { id: 'HAMB', nombre: 'Hamburguesa', cantidad: 2 },
        { id: 'PAN', nombre: 'Pan', cantidad: 1 },
        { id: 'PAGO-DEUDA', nombre: 'ABONO A DEUDA', cantidad: 1 }
    ]);

    assert.equal(resVenta.huboCompuestos, true);
    assert.equal(resVenta.itemsExpandidos.length, 2);

    const reqPan = resVenta.itemsExpandidos.find(i => i.id === 'PAN');
    const reqCarne = resVenta.itemsExpandidos.find(i => i.id === 'CARNE');
    assert.equal(reqPan.cantidad, 3);
    assert.equal(reqCarne.cantidad, 0.5);

    const itemHambSnap = resVenta.itemsOriginalesConSnapshot.find(i => i.id === 'HAMB');
    assert.equal(itemHambSnap.es_compuesto, 1);
    assert.equal(itemHambSnap.componentes_descontados.length, 2);

    // Cambiar receta después de la venta: ahora la hamburguesa usa 2 panes
    db.prepare(`UPDATE productos_locales SET datos_json = ? WHERE id = 'HAMB'`).run(
        JSON.stringify({
            es_compuesto: true,
            componentes: [
                { producto_id: 'PAN', nombre: 'Pan', cantidad: 2, unidad: 'UN' },
                { producto_id: 'CARNE', nombre: 'Carne', cantidad: 0.5, unidad: 'KG' }
            ]
        })
    );

    // Al anular la venta previa usando snapshot, debe reintegrar 2 panes (no 4) y 0.5 carne (no 1.0)
    const resAnul = compSvc.expandirYConsolidarItemsStock(db, [itemHambSnap], { usarSnapshot: true });
    assert.equal(resAnul.itemsExpandidos.find(i => i.id === 'PAN').cantidad, 2);
    assert.equal(resAnul.itemsExpandidos.find(i => i.id === 'CARNE').cantidad, 0.5);

    db.close();
});
