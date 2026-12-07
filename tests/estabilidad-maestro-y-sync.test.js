'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const syncResiliencia = require('../services/sync-resiliencia');
const { crearGestorConexion } = require('../services/conexion-maestro');
const { loadSchemaObject, ROOT } = require('./helpers/sqlite-test-db');

test('sync-resiliencia clasifica 4xx permanentes vs 5xx/red y aplica cuarentena/backoff', () => {
    assert.equal(syncResiliencia.esErrorHttpPermanente(400), true);
    assert.equal(syncResiliencia.esErrorHttpPermanente(422), true);
    assert.equal(syncResiliencia.esErrorHttpPermanente(408), false);
    assert.equal(syncResiliencia.esErrorHttpPermanente(429), false);
    assert.equal(syncResiliencia.esErrorHttpPermanente(500), false);

    assert.equal(syncResiliencia.extraerStatusHttpDeError('HTTP 400 Bad Request'), 400);
    assert.equal(syncResiliencia.extraerStatusHttpDeError('422: monto excede limite'), 422);

    const ahora = Date.UTC(2026, 11, 7, 12, 0, 0);
    const r1 = syncResiliencia.calcularSiguienteReintentoSync({
        intentosActuales: 0,
        statusCode: 400,
        errorMsg: 'HTTP 400',
        ahoraMs: ahora
    });
    assert.equal(r1.estado, 'PENDIENTE');
    assert.equal(r1.cuarentena, false);
    assert.equal(r1.esperaSegundos, 30);

    const r3 = syncResiliencia.calcularSiguienteReintentoSync({
        intentosActuales: 2,
        statusCode: 400,
        errorMsg: 'HTTP 400',
        ahoraMs: ahora
    });
    assert.equal(r3.estado, 'CUARENTENA');
    assert.equal(r3.cuarentena, true);
    assert.equal(r3.proximoIntentoIso, null);

    const r500 = syncResiliencia.calcularSiguienteReintentoSync({
        intentosActuales: 2,
        statusCode: 503,
        errorMsg: 'HTTP 503',
        ahoraMs: ahora
    });
    assert.equal(r500.estado, 'PENDIENTE');
    assert.equal(r500.cuarentena, false);
    assert.equal(r500.esperaSegundos, 120);
});

test('sync-resiliencia valida montos de cierre >= 1e12 o no finitos y limpia imagen duplicada en datos_json', () => {
    const ok = syncResiliencia.validarMontosCierre({ total_ventas_bs: 1500.25, total_ventas_usd: 30 });
    assert.equal(ok.valido, true);
    assert.equal(ok.anomalias.length, 0);

    const anom = syncResiliencia.validarMontosCierre({ total_ventas_bs: 1e12, total_diferencia_usd: NaN });
    assert.equal(anom.valido, false);
    assert.equal(anom.anomalias.length, 2);

    const limpio = syncResiliencia.sanitizarDatosJsonSinImagenDuplicada(
        { id: 'P1', nombre: 'Café', imagen: 'data:image/jpeg;base64,AAAA', precio: 5 },
        'data:image/jpeg;base64,AAAA'
    );
    const parsed = JSON.parse(limpio);
    assert.equal(parsed.imagen, undefined);
    assert.equal(parsed.nombre, 'Café');
});

test('conexion-maestro emite sin_ip y detiene polling cuando caja hija no tiene IP ni maestro en LAN', async () => {
    const eventos = [];
    let escaneos = 0;
    const gestor = crearGestorConexion({
        getIpMaestro: () => null,
        esMaestro: () => false,
        escanear: async () => {
            escaneos++;
            return { success: false, ip: null };
        },
        ping: async () => ({ ok: false }),
        persistirIp: async () => {},
        emitir: (ev) => eventos.push(ev)
    });

    gestor.iniciar();
    await new Promise((r) => setTimeout(r, 40));
    gestor.detener();

    assert.equal(escaneos, 1);
    assert.ok(eventos.some(e => e.estado === 'sin_ip'), 'Debe emitir estado sin_ip en vez de hacer loop infinito');
});

test('Paridad de esquemas SQLite para pagos_moviles_locales, cierres_caja y sync_queue', () => {
    const local = loadSchemaObject('local');
    const maestro = loadSchemaObject('maestro');
    const maestroLocal = loadSchemaObject('maestroLocal');

    assert.ok(local.pagos_moviles_locales);
    assert.ok(maestro.pagos_moviles_locales);
    assert.ok(maestroLocal.pagos_moviles_locales);

    for (const col of ['sync_intentos', 'sync_ultimo_error', 'sync_proximo_intento']) {
        assert.ok(local.cierres_caja_locales[col], `Falta ${col} en cierres_caja_locales`);
        assert.ok(maestro.cierres_caja_maestros[col], `Falta ${col} en ESQUEMA_MAESTRO.cierres_caja_maestros`);
        assert.ok(maestroLocal.cierres_caja_maestros[col], `Falta ${col} en ESQUEMA_MAESTRO_LOCAL.cierres_caja_maestros`);
    }

    assert.ok(local.sync_queue.proximo_intento);
    assert.ok(local.sync_queue.http_status);
});

test('main.js inicializa WAL y tablas antes de consultas de configuracion e indices', () => {
    const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

    const idxNewDb = main.indexOf('const db = new Database(dbPath');
    const idxWal = main.indexOf("db.pragma('journal_mode = WAL')", idxNewDb);
    const idxCreateCfg = main.indexOf('CREATE TABLE IF NOT EXISTS configuracion', idxNewDb);
    const idxSelectCfg = main.indexOf("SELECT valor FROM configuracion WHERE clave = 'isServer'", idxNewDb);
    assert.ok(idxNewDb !== -1 && idxWal > idxNewDb);
    assert.ok(idxCreateCfg > idxWal && idxSelectCfg > idxCreateCfg, 'Debe crear tabla configuracion y aplicar WAL antes de leer isServer');

    const fnInitStart = main.indexOf('function inicializarTablas()');
    const fnInitEnd = main.indexOf('if (masterDbDirect)', fnInitStart);
    const blockInit = main.slice(fnInitStart, fnInitEnd);
    const posAsegurar = blockInit.indexOf('asegurarEsquema(db, ESQUEMA_LOCAL)');
    const posIndex = blockInit.indexOf('CREATE INDEX IF NOT EXISTS idx_productos_codigo');
    assert.ok(posAsegurar !== -1 && posIndex !== -1 && posAsegurar < posIndex, 'asegurarEsquema debe correr antes de CREATE INDEX');
});

test('server.js expone rutas faltantes del Maestro, streaming y límite JSON ampliado', () => {
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(server.includes("server.use(express.json({ limit: '50mb' }))"));
    assert.ok(server.includes("server.get('/api/maestro/categorias/:companyId'"));
    assert.ok(server.includes("server.post('/api/maestro/registrar-pago-movil'"));
    assert.ok(server.includes("server.post('/api/maestro/validar-clave-admin'"));
    assert.ok(server.includes("server.get('/api/maestro/producto-imagen/:id'"));
    assert.ok(server.includes('enviarProductosEnStream'));
    assert.ok(server.includes('tx.immediate()'));
});

test('Vistas HTML corrigen enrutamiento local, DOM nulls, CSP FontAwesome y subdominio api', () => {
    const facturacion = fs.readFileSync(path.join(ROOT, 'public/index_cajera/punto-de-venta/facturacion.html'), 'utf8');
    assert.ok(facturacion.includes('function obtenerUrlMaestroLocal()'));
    assert.equal(facturacion.includes('${window.SERVER_URL}/api/maestro/buscar-productos-local'), false);
    assert.equal(facturacion.includes('${window.SERVER_URL}/api/maestro/categorias-local'), false);

    const salidas = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/gestion_de_inventario/salidas_de_inventario.html'), 'utf8');
    assert.equal(salidas.includes("document.getElementById('filtro-desde').value"), false);

    const cats = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/datos_basicos/categoria_de_productos.html'), 'utf8');
    assert.equal(cats.includes('obtenerInventarioLocal'), false);

    const tiendaCfg = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/tienda_online/configuracion.html'), 'utf8');
    assert.equal(tiendaCfg.includes('tienda.nexusposgobal.com/api/maestro'), false);
    assert.ok(tiendaCfg.includes('https://api.nexusposgobal.com/api/maestro/configuracion_tienda'));

    const tiendaHtml = fs.readFileSync(path.join(ROOT, 'public/index_inicio_admin/tienda_online/tienda.html'), 'utf8');
    assert.ok(tiendaHtml.includes('const API_BASE_URL = "https://api.nexusposgobal.com/api";'));

    const htmlFiles = [
        'public/inicio.html',
        'public/inicio_cajera.html',
        'public/ayuda.html',
        'public/modulos_sistema.html',
        'public/index_inicio_admin/ayuda/ayuda.html',
        'public/index_inicio_admin/ayuda/help.html',
        'public/index_inicio_admin/ayuda/modulos_sistema.html'
    ];
    for (const rel of htmlFiles) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.equal(html.includes('cdnjs.cloudflare.com/ajax/libs/font-awesome'), false, `${rel} no debe cargar FontAwesome desde cdnjs`);
    }
});
