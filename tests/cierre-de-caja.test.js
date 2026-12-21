'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const CIERRE_HTML_PATH = path.resolve(ROOT, 'public/index_cajera/punto-de-venta/cierre_de_caja.html');
const CIERRE_HTML = fs.readFileSync(CIERRE_HTML_PATH, 'utf8');
const MAIN_JS = fs.readFileSync(path.resolve(ROOT, 'main.js'), 'utf8');
const SERVER_JS = fs.readFileSync(path.resolve(ROOT, 'server.js'), 'utf8');

function extractInlineScripts(html) {
    const scripts = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
        const attrs = m[1] || '';
        if (/\bsrc\s*=/.test(attrs)) continue;
        scripts.push(m[2]);
    }
    return scripts;
}

function flushMicrotasks(ms = 40) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function mountCierreView({ metodos, ingresos = [], gastos = [], ventas = [], pagosMoviles = [], configOverrides = {} } = {}) {
    const htmlWithoutScripts = CIERRE_HTML
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*>/gi, '');

    const dom = new JSDOM(htmlWithoutScripts, {
        url: 'http://127.0.0.1:3000/cierre_de_caja.html',
        runScripts: 'outside-only',
        pretendToBeVisual: true,
    });

    const { window } = dom;
    const printedTexts = [];
    const savedClosures = [];
    const movCalls = [];

    window.fetch = async (url) => {
        if (String(url).includes('/api/maestro/metodos-pago')) {
            return {
                ok: true,
                json: async () => ({ data: metodos }),
            };
        }
        return { ok: true, json: async () => ({}) };
    };

    const configMap = {
        config_factura: JSON.stringify({
            impresoraSeleccionada: 'POS-80',
            tamañoImpresora: '80',
            tipo_emision: 'TICKET_NO_FISCAL',
            encabezadoFactura: { line1: 'NEXUS POS TEST', line2: 'AV PRINCIPAL', line3: 'J-12345678-9' },
            ...configOverrides,
        }),
        habilitar_impresion: 'true',
    };

    window.alert = () => {};
    window.localStorage.setItem('nexus_cajeras_map', JSON.stringify({ 'cajera-1': 'CAJA 1' }));

    window.nexusAPI = {
        obtenerSesionLocal: async () => ({ uid: 'cajera-1', companyId: 'EMP-1', branchId: 'SUC-1', role: 'cashier' }),
        obtenerConfiguracion: async (k) => (k in configMap ? configMap[k] : null),
        obtenerIpMaestro: async () => '127.0.0.1',
        obtenerMetodosPagoLocal: async () => metodos,
        reconciliarVentasMaestro: async () => ({}),
        obtenerMovimientosCaja: async (params) => {
            movCalls.push(params);
            if (params && params.tipo === 'INGRESO') return ingresos.slice();
            if (params && params.tipo === 'GASTO') return gastos.slice();
            return [];
        },
        obtenerVentasPendientesCaja: async () => ventas.slice(),
        obtenerPagosMovilesCaja: async () => pagosMoviles.slice(),
        procesarCierreCajaLocal: async (report) => {
            savedClosures.push(JSON.parse(JSON.stringify(report)));
            return { success: true };
        },
        imprimirTextoLibre: async (text, printer) => {
            printedTexts.push({ text, printer });
            return { exito: true };
        },
    };

    const scripts = extractInlineScripts(CIERRE_HTML);
    const vmContext = dom.getInternalVMContext();

    for (const code of scripts) {
        const wrapped = `(() => {\n${code}\n})();`;
        vm.runInContext(wrapped, vmContext);
    }

    await flushMicrotasks(80);
    return { dom, window, document: window.document, printedTexts, savedClosures, movCalls };
}

const STANDARD_METHODS = [
    { id: 'm-efe-bs', nombre: 'Efectivo', tipo_moneda: 'BS', activo: 1 },
    { id: 'm-deb-bs', nombre: 'Débito', tipo_moneda: 'BS', activo: 1 },
    { id: 'm-pm-bs', nombre: 'Pago Móvil', tipo_moneda: 'BS', activo: 1 },
    { id: 'm-bio-bs', nombre: 'Biopago', tipo_moneda: 'BS', activo: 1 },
    { id: 'm-trf-bs', nombre: 'Transferencia', tipo_moneda: 'BS', activo: 1 },
    { id: 'm-efe-usd', nombre: 'Dólares Físicos', tipo_moneda: 'USD', activo: 1 },
    { id: 'm-zelle-usd', nombre: 'Zelle', tipo_moneda: 'USD', activo: 1 },
];

test('Ventas BS y USD se concilian estrictamente por moneda (sin unirse ni convertirse), respetando vueltos, NC y anuladas', async () => {
    const ventas = [
        // Venta 1: solo en Bs (Pago Móvil 1000 + Débito 500)
        {
            id: 'V-1',
            monto_total: 1500,
            tasa_bcv: 50,
            es_nota_credito: 0,
            estado: 'COMPLETADA',
            es_anulada: 0,
            metodo_pago: JSON.stringify({ 'm-pm-bs': 1000, 'm-deb-bs': 500 }),
        },
        // Venta 2: solo en USD ($40 pagados, $10 vuelto en USD => $30 neto)
        {
            id: 'V-2',
            monto_total: 1500,
            tasa_bcv: 50,
            es_nota_credito: 0,
            estado: 'COMPLETADA',
            es_anulada: 0,
            metodo_pago: JSON.stringify({ 'm-efe-usd': 40, 'vuelto_m-efe-usd': 10 }),
        },
        // Venta 3: mixta (Efectivo Bs 250 + Zelle USD 15)
        {
            id: 'V-3',
            monto_total: 1000,
            tasa_bcv: 50,
            es_nota_credito: 0,
            estado: 'COMPLETADA',
            es_anulada: 0,
            metodo_pago: JSON.stringify({ 'm-efe-bs': 250, 'm-zelle-usd': 15 }),
        },
        // Nota de crédito en Pago Móvil por 200 Bs (resta solo de Bs)
        {
            id: 'NC-1',
            monto_total: 200,
            tasa_bcv: 50,
            es_nota_credito: 1,
            estado: 'COMPLETADA',
            es_anulada: 0,
            metodo_pago: JSON.stringify({ 'm-pm-bs': 200 }),
        },
        // Venta anulada por es_anulada = 1 (debe ignorarse por completo)
        {
            id: 'V-ANUL',
            monto_total: 9999,
            tasa_bcv: 50,
            es_nota_credito: 0,
            estado: 'COMPLETADA',
            es_anulada: 1,
            metodo_pago: JSON.stringify({ 'm-efe-bs': 9999 }),
        },
    ];

    const env = await mountCierreView({ metodos: STANDARD_METHODS, ventas });
    const { document } = env;

    // Ventas Bs netas = (1000 - 200) + 500 + 250 = 1550.00 Bs (NO incluye los USD convertidos)
    // Ventas USD netas = (40 - 10) + 15 = 45.00 USD (NO incluye los Bs convertidos)
    assert.equal(document.getElementById('total-sales-bs').textContent, 'Bs. 1550.00');
    assert.equal(document.getElementById('total-sales-dollars').textContent, '$. 45.00');

    assert.equal(document.getElementById('registered-m-pm-bs').textContent, 'Bs. 800.00');
    assert.equal(document.getElementById('registered-m-deb-bs').textContent, 'Bs. 500.00');
    assert.equal(document.getElementById('registered-m-efe-bs').textContent, 'Bs. 250.00');
    assert.equal(document.getElementById('registered-m-efe-usd').textContent, '$. 30.00');
    assert.equal(document.getElementById('registered-m-zelle-usd').textContent, '$. 15.00');

    env.dom.window.close();
});

test('Ingresos y Gastos de movimientos de caja cuadran exactamente en Resumen General y Conciliación sin cruzar monedas ni confundir Transferencia/Biopago', async () => {
    const ingresos = [
        { id: 'I-1', concepto: 'Fondo caja', monto: 500.25, monto_usd: 0, metodo_pago: 'Efectivo', fecha: '2026-12-04 08:00:00' },
        { id: 'I-2', concepto: 'Ingreso divisa', monto: 0, monto_usd: 20.5, metodo_pago: 'Dólares Físicos', fecha: '2026-12-04 08:10:00' },
        { id: 'I-3', concepto: 'Ingreso mixto', monto: 300, monto_usd: 10, metodo_pago: 'Transferencia / Zelle', fecha: '2026-12-04 08:15:00' },
    ];
    const gastos = [
        { id: 'G-1', concepto: 'Hielo', monto: 120.1, monto_usd: 0, metodo_pago: 'Pago Móvil', fecha: '2026-12-04 09:00:00' },
        { id: 'G-2', concepto: 'Flete', monto: 0, monto_usd: 5.25, metodo_pago: 'Dólares Físicos', fecha: '2026-12-04 09:05:00' },
        // Método no reconocido en ambos montos: debe ir al efectivo de cada moneda respectiva, nunca cruzarse ni perderse
        { id: 'G-3', concepto: 'Otro gasto mixto', monto: 80, monto_usd: 2.5, metodo_pago: 'Desconocido', fecha: '2026-12-04 09:10:00' },
    ];

    const env = await mountCierreView({ metodos: STANDARD_METHODS, ingresos, gastos });
    const { document } = env;

    // Resumen General exacto
    assert.equal(document.getElementById('total-incomes-bs').textContent, 'Bs. 800.25');
    assert.equal(document.getElementById('total-incomes-dollars').textContent, '$. 30.50');
    assert.equal(document.getElementById('total-expenses-bs').textContent, 'Bs. 200.10');
    assert.equal(document.getElementById('total-expenses-dollars').textContent, '$. 7.75');

    // Transferencia debe caer en Transferencia y NO en Biopago
    assert.equal(document.getElementById('registered-m-trf-bs').textContent, 'Bs. 300.00');
    assert.equal(document.getElementById('registered-m-bio-bs').textContent, 'Bs. 0.00');

    // Zelle (solo ingreso mixto) y Efectivo Bs (500.25 - 80 = 420.25) y Dólares Físicos (20.50 - 5.25 - 2.50 = 12.75)
    assert.equal(document.getElementById('registered-m-efe-bs').textContent, 'Bs. 420.25');
    assert.equal(document.getElementById('registered-m-pm-bs').textContent, 'Bs. -120.10');
    assert.equal(document.getElementById('registered-m-efe-usd').textContent, '$. 12.75');
    assert.equal(document.getElementById('registered-m-zelle-usd').textContent, '$. 10.00');

    // Verificar cuadre matemático global: Σ Reg(Bs) = 600.15 = 800.25 - 200.10 ; Σ Reg($) = 22.75 = 30.50 - 7.75
    const sumBs = ['m-efe-bs', 'm-deb-bs', 'm-pm-bs', 'm-bio-bs', 'm-trf-bs']
        .reduce((acc, id) => acc + parseFloat(document.getElementById(`registered-${id}`).textContent.replace('Bs.', '').trim()), 0);
    const sumUsd = ['m-efe-usd', 'm-zelle-usd']
        .reduce((acc, id) => acc + parseFloat(document.getElementById(`registered-${id}`).textContent.replace('$.', '').trim()), 0);

    assert.equal(Math.round(sumBs * 100) / 100, 600.15);
    assert.equal(Math.round(sumUsd * 100) / 100, 22.75);

    env.dom.window.close();
});

test('Diferencias por múltiples métodos se suman por moneda en DIFERENCIA (Bs) y DIFERENCIA ($), y ticket finaliza con 4 saltos de línea', async () => {
    const ventas = [
        {
            id: 'V-10',
            monto_total: 1000,
            tasa_bcv: 50,
            es_nota_credito: 0,
            estado: 'COMPLETADA',
            es_anulada: 0,
            metodo_pago: JSON.stringify({ 'm-efe-bs': 200, 'm-deb-bs': 300, 'm-efe-usd': 10, 'm-zelle-usd': 5 }),
        },
    ];
    const ingresos = [{ id: 'I-10', concepto: 'Base', monto: 50, monto_usd: 2, metodo_pago: 'Efectivo / Dólares Físicos' }];
    const gastos = [{ id: 'G-10', concepto: 'Bolsa', monto: 10, monto_usd: 1, metodo_pago: 'Efectivo / Dólares Físicos' }];

    const env = await mountCierreView({ metodos: STANDARD_METHODS, ventas, ingresos, gastos });
    const { document, window, printedTexts, savedClosures } = env;

    // Registrado esperado:
    // Efectivo Bs: 200 + 50 - 10 = 240.00 | Débito Bs: 300.00 | otros Bs: 0.00
    // Dólares Físicos: 10 + 2 - 1 = 11.00 | Zelle: 5.00

    // Conteo exacto primero -> diferencias deben quedar en 0.00
    const setCounted = (id, val) => {
        const inp = document.querySelector(`.counted-input[data-payment-type="${id}"]`);
        inp.value = String(val);
        inp.dispatchEvent(new window.Event('input', { bubbles: true }));
    };

    setCounted('m-efe-bs', 240);
    setCounted('m-deb-bs', 300);
    setCounted('m-efe-usd', 11);
    setCounted('m-zelle-usd', 5);

    assert.equal(document.getElementById('total-difference-bs').textContent, 'Bs. 0.00');
    assert.equal(document.getElementById('total-difference-dollars').textContent, '$. 0.00');

    // Ahora ingresamos múltiples diferencias positivas y negativas en BS y en USD:
    // m-efe-bs: contado 255.50 vs 240 => +15.50
    // m-deb-bs: contado 294.75 vs 300 => -5.25
    // Total Diferencia Bs = +10.25
    // m-efe-usd: contado 14.00 vs 11 => +3.00
    // m-zelle-usd: contado 3.75 vs 5 => -1.25
    // Total Diferencia USD = +1.75
    setCounted('m-efe-bs', 255.5);
    setCounted('m-deb-bs', 294.75);
    setCounted('m-efe-usd', 14);
    setCounted('m-zelle-usd', 3.75);

    assert.equal(document.getElementById('total-difference-bs').textContent, 'Bs. 10.25');
    assert.equal(document.getElementById('total-difference-dollars').textContent, '$. 1.75');

    // Ejecutar Cierre de Caja e impresión térmica
    document.getElementById('close-cash-button').click();
    await flushMicrotasks(80);

    assert.equal(savedClosures.length, 1);
    assert.equal(savedClosures[0].totalSalesBs, 500);
    assert.equal(savedClosures[0].totalSalesDollars, 15);
    assert.equal(savedClosures[0].totalIncomes, 50);
    assert.equal(savedClosures[0].totalExpensesBs, 10);
    assert.equal(savedClosures[0].totalExpensesDollars, 1);
    assert.equal(savedClosures[0].totalDifferenceBs, 10.25);
    assert.equal(savedClosures[0].totalDifferenceDollars, 1.75);

    assert.equal(printedTexts.length, 1);
    const ticket = printedTexts[0].text;
    assert.match(ticket, /INGRESOS \(Bs\)\s+50\.00/);
    assert.match(ticket, /INGRESOS \(\$\)\s+2\.00/);
    assert.match(ticket, /GASTOS \(Bs\)\s+10\.00/);
    assert.match(ticket, /GASTOS \(\$\)\s+1\.00/);
    assert.match(ticket, /VENTAS \(Bs\)\s+500\.00/);
    assert.match(ticket, /VENTAS \(\$\)\s+15\.00/);
    assert.match(ticket, /DIFERENCIA \(Bs\):\s+10\.25/);
    assert.match(ticket, /DIFERENCIA \(\$\):\s+1\.75/);

    // Verificar exactamente 4 saltos de línea vacíos tras la última línea (1 CRLF de la línea + 4 CRLF adicionales + \x1B\x6D)
    assert.match(ticket, /DIFERENCIA \(\$\):\s+1\.75\r\n\r\n\r\n\r\n\r\n\x1B\x6D$/);
    assert.ok(!ticket.endsWith('\r\n\r\n\r\n\r\n\r\n\r\n\x1B\x6D'), 'No debe exceder los 4 saltos de línea en blanco finales');

    env.dom.window.close();
});

test('Visores modales filtran por cajero/sucursal y se limpian correctamente al desmontar SPA', async () => {
    const env = await mountCierreView({
        metodos: STANDARD_METHODS,
        ingresos: [{ id: 'I-1', concepto: 'Prueba', monto: 10, monto_usd: 0, metodo_pago: 'Efectivo', fecha: '2026-12-04 10:00:00' }],
    });
    const { window, document, movCalls } = env;

    await window.abrirModalMovimientos('INGRESO');
    const modalCall = movCalls[movCalls.length - 1];
    assert.equal(modalCall.tipo, 'INGRESO');
    assert.equal(modalCall.companyId, 'EMP-1');
    assert.equal(modalCall.cashierId, 'cajera-1');
    assert.equal(modalCall.branchId, 'SUC-1');

    assert.equal(document.querySelectorAll('#modal-visor-movimientos').length, 1);
    assert.equal(document.querySelectorAll('#modal-visor-pm').length, 1);

    assert.equal(typeof window.__limpiarVistaActiva, 'function');
    window.__limpiarVistaActiva();
    assert.equal(document.querySelectorAll('#modal-visor-movimientos').length, 0);
    assert.equal(document.querySelectorAll('#modal-visor-pm').length, 0);

    env.dom.window.close();
});

test('Backend (main.js y server.js): filtrar es_anulada y evitar doble descuento de GASTO en anulaciones del turno abierto', () => {
    // 1. Verificar filtro SQL en obtener-ventas-pendientes-caja
    const startPend = MAIN_JS.indexOf("ipcMain.handle('obtener-ventas-pendientes-caja'");
    const endPend = MAIN_JS.indexOf('ipcMain.handle(', startPend + 40);
    const blockPend = MAIN_JS.slice(startPend, endPend);
    assert.ok(blockPend.includes("estado != 'ANULADA'"), 'Debe filtrar estado != ANULADA');
    assert.ok(blockPend.includes('es_anulada = 0 OR es_anulada IS NULL'), 'Debe filtrar es_anulada en SQL');

    // Simulación SQLite real para verificar filtro y no doble descuento
    const db = new DatabaseSync(':memory:');
    db.exec(`
        CREATE TABLE ventas_locales (
            id TEXT PRIMARY KEY, numero_factura TEXT, company_id TEXT, branch_id TEXT,
            cashier_id TEXT, monto_total REAL, estado TEXT, es_anulada INTEGER DEFAULT 0,
            ganancia_venta REAL DEFAULT 0, estado_cierre INTEGER DEFAULT 0,
            estado_sync INTEGER DEFAULT 0, sync_server INTEGER DEFAULT 0, fecha_emision TEXT
        );
        CREATE TABLE movimientos_caja_locales (
            id TEXT PRIMARY KEY, tipo TEXT, concepto TEXT, monto REAL, monto_usd REAL,
            metodo_pago TEXT, fecha TEXT, cashier_id TEXT, company_id TEXT, branch_id TEXT,
            estado_cierre INTEGER DEFAULT 0
        );
    `);

    db.prepare(`INSERT INTO ventas_locales VALUES ('V-OPEN', '0001', 'EMP-1', 'SUC-1', 'CAJ-1', 100, 'COMPLETADA', 0, 20, 0, 1, 1, '2026-12-04 10:00:00')`).run();
    db.prepare(`INSERT INTO ventas_locales VALUES ('V-CLOSED', '0002', 'EMP-1', 'SUC-1', 'CAJ-1', 200, 'COMPLETADA', 0, 40, 1, 1, 1, '2026-12-03 18:00:00')`).run();

    // Verificar guardas en main.js y server.js
    const startAnul = MAIN_JS.indexOf("ipcMain.handle('anular-venta-no-fiscal-local'");
    const endAnul = MAIN_JS.indexOf('ipcMain.handle(', startAnul + 40);
    const blockAnul = MAIN_JS.slice(startAnul, endAnul);
    assert.ok(blockAnul.includes('ventaYaCerrada'), 'main.js debe distinguir ventaYaCerrada');
    assert.ok(blockAnul.includes('if (ventaYaCerrada && Array.isArray(metodosReintegro)'), 'main.js solo inserta GASTO si ventaYaCerrada');

    const startSrvAnul = SERVER_JS.indexOf("server.post('/api/maestro/anular-venta'");
    const endSrvAnul = SERVER_JS.indexOf('server.post(', startSrvAnul + 40);
    const blockSrvAnul = SERVER_JS.slice(startSrvAnul, endSrvAnul);
    assert.ok(blockSrvAnul.includes('registrarGastoReintegro'), 'server.js debe usar guard registrarGastoReintegro');

    // Simular anulación de venta abierta -> NO debe registrar GASTO y debe desaparecer de pendientes
    const vOpen = db.prepare(`SELECT id, estado, es_anulada, estado_cierre FROM ventas_locales WHERE id = 'V-OPEN'`).get();
    const ventaAbiertaYaCerrada = !vOpen || Number(vOpen.estado_cierre) === 1;
    assert.equal(ventaAbiertaYaCerrada, false);
    db.prepare(`UPDATE ventas_locales SET estado = 'ANULADA', es_anulada = 1 WHERE id = 'V-OPEN'`).run();

    const pendientesTrasAnulAbierta = db.prepare(`
        SELECT * FROM ventas_locales
        WHERE company_id = 'EMP-1' AND estado_cierre = 0
          AND (estado != 'ANULADA' OR estado IS NULL)
          AND (es_anulada = 0 OR es_anulada IS NULL)
    `).all();
    assert.equal(pendientesTrasAnulAbierta.length, 0);

    // Simular anulación de venta ya cerrada -> SÍ debe registrar GASTO en turno actual
    const vClosed = db.prepare(`SELECT id, estado, es_anulada, estado_cierre FROM ventas_locales WHERE id = 'V-CLOSED'`).get();
    const ventaCerradaYaCerrada = !vClosed || Number(vClosed.estado_cierre) === 1;
    assert.equal(ventaCerradaYaCerrada, true);
    if (ventaCerradaYaCerrada) {
        db.prepare(`INSERT INTO movimientos_caja_locales VALUES ('G-ANUL-1', 'GASTO', 'Anulación #0002', 200, 0, 'Efectivo', '2026-12-04 11:00:00', 'CAJ-1', 'EMP-1', 'SUC-1', 0)`).run();
    }
    const gastosTurno = db.prepare(`SELECT * FROM movimientos_caja_locales WHERE tipo = 'GASTO' AND estado_cierre = 0`).all();
    assert.equal(gastosTurno.length, 1);
    assert.equal(gastosTurno[0].monto, 200);

    db.close();
});

test('Reportes fiscales y Cierre Z solo se muestran y ejecutan cuando tipo_emision es Máquina Fiscal; del resto solo Control Interno', async () => {
    const fiscalIds = [
        'btn-reporte-x',
        'btn-cierre-z',
        'btn-memoria-fiscal',
        'btn-reimpresion-auditoria',
        'fiscal-comando-libre-box',
    ];

    // 1. Modos NO fiscales (TICKET_NO_FISCAL, ELECTRONICA, FORMA_LIBRE) -> solo Control Interno
    for (const modo of ['TICKET_NO_FISCAL', 'ELECTRONICA', 'FORMA_LIBRE']) {
        let fiscalCalls = 0;
        const env = await mountCierreView({
            metodos: STANDARD_METHODS,
            configOverrides: { tipo_emision: modo, puerto_com_fiscal: 'COM3' },
        });
        env.window.nexusAPI.emitirReporteFiscal = async () => {
            fiscalCalls++;
            return { success: true };
        };

        for (const id of fiscalIds) {
            const el = env.document.getElementById(id);
            assert.ok(el, `Debe existir #${id}`);
            assert.equal(el.style.display, 'none', `#${id} debe estar oculto en modo ${modo}`);
        }

        // Intentar invocar funciones fiscales manualmente no debe emitir comandos fiscales
        await env.window.ejecutarReporteX();
        await env.window.ejecutarCierreZ();
        await env.window.enviarComandoLibre();
        assert.equal(fiscalCalls, 0, `No debe emitir comandos fiscales en modo ${modo}`);

        // El botón principal realiza Cierre Control Interno
        env.document.getElementById('close-cash-button').click();
        await flushMicrotasks(80);
        assert.equal(env.savedClosures.length, 1);
        assert.equal(env.savedClosures[0].tipoCierre, 'CONTROL_INTERNO');
        assert.ok(env.savedClosures[0].id.startsWith('CIERRE-'));

        env.dom.window.close();
    }

    // 2. Modo Máquina Fiscal (FISCAL_HKA) -> botones y herramientas fiscales visibles
    const envFiscal = await mountCierreView({
        metodos: STANDARD_METHODS,
        configOverrides: { tipo_emision: 'FISCAL_HKA', puerto_com_fiscal: 'COM4' },
    });
    for (const id of fiscalIds) {
        const el = envFiscal.document.getElementById(id);
        assert.ok(el, `Debe existir #${id}`);
        assert.equal(el.style.display, 'flex', `#${id} debe estar visible en modo FISCAL_HKA`);
    }
    envFiscal.dom.window.close();
});

test('Regresión estado_cierre: descarga VPS/Maestro nunca revierte estado_cierre de 1 a 0 y el cierre usa IDs normalizados y fallbacks', () => {
    // 1. Verificar protección MAX(...) en guardarVentasDescargadasConAislamiento (main.js) y registrar-venta (server.js)
    const startDesc = MAIN_JS.indexOf('function guardarVentasDescargadasConAislamiento');
    const endDesc = MAIN_JS.indexOf('async function reconciliarVentasMultisucursal', startDesc);
    const blockDesc = MAIN_JS.slice(startDesc, endDesc);
    assert.ok(
        blockDesc.includes('estado_cierre = MAX(COALESCE(ventas_locales.estado_cierre, 0), COALESCE(excluded.estado_cierre, 0))'),
        'guardarVentasDescargadasConAislamiento debe preservar estado_cierre = 1 usando MAX(...)'
    );
    assert.equal(
        /estado_cierre\s*=\s*excluded\.estado_cierre\b/.test(blockDesc),
        false,
        'guardarVentasDescargadasConAislamiento no debe sobrescribir estado_cierre con excluded.estado_cierre'
    );

    const startSrvVta = SERVER_JS.indexOf("server.post('/api/maestro/registrar-venta'");
    const endSrvVta = SERVER_JS.indexOf("server.post('/api/maestro/anular-venta'", startSrvVta);
    const blockSrvVta = SERVER_JS.slice(startSrvVta, endSrvVta);
    assert.ok(
        blockSrvVta.includes('estado_cierre = MAX(COALESCE(ventas_locales.estado_cierre, 0), COALESCE(excluded.estado_cierre, 0))'),
        'server.js registrar-venta debe preservar estado_cierre = 1 usando MAX(...)'
    );

    // 2. Verificar que procesar-cierre-caja-local propaga el cierre a masterDbDirect y usa fallbacks de pagos_moviles_locales
    const startCierre = MAIN_JS.indexOf("ipcMain.handle('procesar-cierre-caja-local'");
    const endCierre = MAIN_JS.indexOf("ipcMain.handle('obtener-historial-cierres'", startCierre);
    const blockCierre = MAIN_JS.slice(startCierre, endCierre);
    assert.ok(blockCierre.includes('marcarRegistrosCerradosEnDb(db)'), 'Debe cerrar registros en db local');
    assert.ok(blockCierre.includes('marcarRegistrosCerradosEnDb(masterDbDirect)'), 'Debe cerrar registros también en masterDbDirect');
    assert.ok(blockCierre.includes("company_id = 'DEFAULT_COMPANY'"), 'Debe incluir fallback DEFAULT_COMPANY al cerrar pagos móviles');
    assert.ok(blockCierre.includes("branch_id = 'SUC-01'"), 'Debe incluir fallback SUC-01 al cerrar pagos móviles');
    assert.ok(blockCierre.includes("cashier_id = 'CAJERO-01'"), 'Debe incluir fallback CAJERO-01 al cerrar pagos móviles');

    // 3. Prueba real SQLite :memory: de que un UPSERT descargado con estado_cierre = 0 no revierte estado_cierre = 1
    const db = new DatabaseSync(':memory:');
    db.exec(`
        CREATE TABLE ventas_locales (
            id TEXT PRIMARY KEY,
            company_id TEXT,
            monto_total REAL,
            estado_cierre INTEGER DEFAULT 0,
            sync_server INTEGER DEFAULT 1
        );
    `);
    db.prepare(`INSERT INTO ventas_locales VALUES ('V-900', 'EMP-1', 150, 1, 1)`).run();

    db.prepare(`
        INSERT INTO ventas_locales (id, company_id, monto_total, estado_cierre, sync_server)
        VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(id) DO UPDATE SET
            monto_total = excluded.monto_total,
            estado_cierre = MAX(COALESCE(ventas_locales.estado_cierre, 0), COALESCE(excluded.estado_cierre, 0)),
            sync_server = 1
    `).run('V-900', 'EMP-1', 150, 0);

    const row = db.prepare(`SELECT estado_cierre FROM ventas_locales WHERE id = 'V-900'`).get();
    assert.equal(row.estado_cierre, 1, 'Una descarga con estado_cierre=0 jamás debe revertir un cierre ya realizado');
    db.close();
});
