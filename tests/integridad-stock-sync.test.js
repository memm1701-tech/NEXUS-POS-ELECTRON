'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const syncResiliencia = require('../services/sync-resiliencia');
const { ROOT } = require('./helpers/sqlite-test-db');

test('sync-resiliencia valida cantidades de stock (A7) y rechaza no finitos, negativos y >= 1e6', () => {
    assert.equal(syncResiliencia.validarCantidadStock(10).valido, true);
    assert.equal(syncResiliencia.validarCantidadStock(0).valido, false);
    assert.equal(syncResiliencia.validarCantidadStock(0, { permitirCero: true }).valido, true);
    assert.equal(syncResiliencia.validarCantidadStock(-5).valido, false);
    assert.equal(syncResiliencia.validarCantidadStock(NaN).valido, false);
    assert.equal(syncResiliencia.validarCantidadStock(Infinity).valido, false);
    assert.equal(syncResiliencia.validarCantidadStock('147590006200137').valido, false);
    assert.equal(syncResiliencia.validarCantidadStock(1000000).valido, false);
    assert.equal(syncResiliencia.validarCantidadStock(999999.9999).valido, true);

    const alerta = syncResiliencia.validarCantidadStock(1000, { stockActual: 10 });
    assert.equal(alerta.valido, true);
    assert.equal(alerta.requiereConfirmacion, true);

    const normal = syncResiliencia.validarCantidadStock(25, { stockActual: 10 });
    assert.equal(normal.valido, true);
    assert.equal(normal.requiereConfirmacion, false);
});

test('sync-resiliencia convierte FIJAR a delta (A3) y genera referencias UUID únicas (A4)', () => {
    const pos = syncResiliencia.convertirFijarADelta(20, 25);
    assert.equal(pos.operacion, 'SUMAR');
    assert.equal(pos.cantidad, 5);
    assert.equal(pos.delta, 5);
    assert.equal(pos.tipo_movimiento, 'AJUSTE_POSITIVO');
    assert.equal(pos.sinCambios, false);

    const neg = syncResiliencia.convertirFijarADelta(20, 5);
    assert.equal(neg.operacion, 'RESTAR');
    assert.equal(neg.cantidad, 15);
    assert.equal(neg.delta, -15);
    assert.equal(neg.tipo_movimiento, 'AJUSTE_NEGATIVO');

    const eq = syncResiliencia.convertirFijarADelta(12.5, 12.5);
    assert.equal(eq.sinCambios, true);

    const r1 = syncResiliencia.generarReferenciaMovimiento('aju');
    const r2 = syncResiliencia.generarReferenciaMovimiento('aju');
    assert.ok(r1.startsWith('AJU-'));
    assert.notEqual(r1, r2);
});

test('public/validacion_stock.js expone NexusValidacionStock con bloqueo de escáner y validación', () => {
    const code = fs.readFileSync(path.join(ROOT, 'public/validacion_stock.js'), 'utf8');
    const listeners = {};
    const sandbox = {
        window: {},
        crypto: require('node:crypto').webcrypto,
        Date,
        Event: class Event { constructor(t) { this.type = t; } },
        console
    };
    sandbox.window = sandbox;
    vm.runInNewContext(code, sandbox);

    const api = sandbox.window.NexusValidacionStock;
    assert.ok(api);
    assert.equal(api.validarCantidad('147590006200137').valido, false);
    assert.equal(api.validarCantidad('12.5', { factor: 2 }).valorFinal, 25);
    assert.equal(api.convertirFijarADelta(20, 35).operacion, 'SUMAR');
    assert.equal(api.convertirFijarADelta(20, 35).cantidad, 15);

    let rechazadoMsg = null;
    let prevented = false;
    const fakeInput = {
        dataset: {},
        value: '7591234567890',
        addEventListener(type, fn) { listeners[type] = fn; },
        dispatchEvent() {}
    };
    api.protegerInputContraEscaner(fakeInput, (msg) => { rechazadoMsg = msg; });
    listeners.keydown({
        key: 'Enter',
        preventDefault() { prevented = true; },
        stopImmediatePropagation() {}
    });
    assert.equal(prevented, true);
    assert.equal(fakeInput.value, '');
    assert.ok(rechazadoMsg && rechazadoMsg.includes('escáner'));
});

test('server.js maneja RESTAR, idempotencia, validación, atomicidad, deprecación FIJAR y heartbeat (A1, A6, A7, A8)', () => {
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(server.includes('function prepararItemsMovimientoStock('));
    assert.ok(server.includes('function aplicarItemMovimientoStockAtomico('));
    assert.ok(server.includes("opUpper === 'RESTAR'"));
    assert.ok(server.includes("WHERE company_id = ? AND COALESCE(sucursal_id, '') = ? AND producto_id = ? AND tipo_movimiento = ? AND referencia_id = ?"));
    assert.ok(server.includes('factura_ref: idRegistro'));
    assert.ok(server.includes('syncResiliencia.validarCantidadStock'));
    assert.ok(server.includes('[DEPRECADO'));
    assert.ok(server.includes("server.post('/api/maestro/terminal/heartbeat'"));
    assert.ok(server.includes("server.get('/api/maestro/terminales/pendientes'"));
    assert.ok(server.includes('ON CONFLICT(producto_id, sucursal_id) DO UPDATE SET'), 'descontar-stock-venta debe usar UPSERT');
});

test('main.js no aplica fotos viejas de standby (A5), usa índice único parcial e impulsa reconciliación/heartbeat (A6)', () => {
    const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.equal(main.includes('function aplicarStockStandbyEnMaestro'), false);
    assert.ok(main.includes('function notificarStandbyStockLiberado('));
    assert.ok(main.includes("send('stock-standby-liberado'"));
    assert.equal(main.includes('cantidadEnStandby:'), false);
    assert.ok(main.includes('idx_mov_stock_ref_unique_v2'));
    assert.ok(main.includes("COALESCE(sucursal_id, ''), producto_id, tipo_movimiento, referencia_id"));
    assert.ok(main.includes("migracion_stock_v2_cola"));
    assert.ok(main.includes('async function reportarHeartbeatPendientesMaestro('));
    assert.ok(main.includes("ipcMain.handle('obtener-pendientes-cajas-hijas'"));
    assert.ok(main.includes('}, 15000);'));
    assert.ok(main.includes('/api/maestro/stock/actualizar'));
});

test('Colas y vistas de inventario cumplen A2, A3, A4, A5, A6 y A7 sin FIJAR manual ni registrar-entrada', () => {
    const inicio = fs.readFileSync(path.join(ROOT, 'public/inicio.html'), 'utf8');
    const inicioCajera = fs.readFileSync(path.join(ROOT, 'public/inicio_cajera.html'), 'utf8');
    const entradas = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/gestion_de_inventario/entradas_de_inventario.html'), 'utf8');
    const salidas = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/gestion_de_inventario/salidas_de_inventario.html'), 'utf8');
    const traspasos = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/gestion_de_inventario/traspasos_de_inventario.html'), 'utf8');
    const inventario = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/gestion_de_inventario/inventario.html'), 'utf8');

    for (const [name, content] of [['inicio.html', inicio], ['inicio_cajera.html', inicioCajera]]) {
        assert.ok(content.includes("'movimientos_stock': '/api/maestro/stock/actualizar'"), `${name} debe enrutar movimientos_stock a /stock/actualizar`);
        assert.ok(content.includes('onStockStandbyLiberado'), `${name} debe escuchar stock-standby-liberado`);
        assert.ok(content.includes('src="validacion_stock.js"'), `${name} debe cargar validacion_stock.js`);
        assert.ok(content.includes('formato=envelope'), `${name} debe pedir formato=envelope para cursor server_time UTC`);
        assert.ok(content.includes('rawDelta.server_time'), `${name} debe usar server_time del VPS como cursor`);
        assert.ok(content.includes('nexus_stock_rehidratacion_v2_'), `${name} debe ejecutar re-hidratación única post-upgrade al vaciar colas`);
    }

    assert.equal(entradas.includes("operacion: modoEdicion ? 'FIJAR'"), false);
    assert.equal(entradas.includes('/api/maestro/inventario/registrar-entrada'), false);
    assert.ok(entradas.includes('convertirFijarADelta'));
    assert.ok(entradas.includes('banner-pendientes-hija'));
    assert.ok(entradas.includes('obtenerPendientesCajasHijas'));
    assert.ok(entradas.includes('protegerInputContraEscaner'));
    assert.equal(entradas.includes('border-left: 3px'), false);
    assert.equal(entradas.includes('border-left: 4px'), false);

    assert.ok(salidas.includes('referencia_id: refSalida'));
    assert.ok(salidas.includes('protegerInputContraEscaner'));
    assert.equal(salidas.includes('/api/maestro/inventario/registrar-entrada'), false);

    assert.ok(traspasos.includes('referencia_id: refOrigen'));
    assert.ok(traspasos.includes('referencia_id: refDestino'));
    assert.ok(traspasos.includes('protegerInputContraEscaner'));
    assert.equal(traspasos.includes('/api/maestro/inventario/registrar-entrada'), false);

    assert.ok(inventario.includes('referencia_id: refInv'));
    assert.ok(inventario.includes('protegerInputContraEscaner'));
});
