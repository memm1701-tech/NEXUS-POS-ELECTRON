'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');

const { crearGestorConsolas } = require('../services/consola-nexus');
const {
    RUTA_SUBIDA_VPS,
    PERIODO_ENVIO_MS,
    ESQUEMA_REGISTRO_ERRORES,
    sanearTexto,
    calcularHuella,
    debeDetallarEvento,
    crearRegistroErrores,
} = require('../services/registro-errores');

function crearTempDir(prefijo) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefijo));
}

function crearMockElectronVentanas({ fallarSetDevTools = false } = {}) {
    const instanciasHost = [];
    const vistasCreadas = [];

    class MockWebContents extends EventEmitter {
        constructor(id) {
            super();
            this.id = id;
            this.destroyed = false;
            this.closed = false;
            this.scriptsEjecutados = [];
            this.devToolsTarget = null;
            this.openDevToolsCalls = [];
            this.closeDevToolsCalls = 0;
        }
        isDestroyed() { return this.destroyed; }
        executeJavaScript(code) {
            this.scriptsEjecutados.push(code);
            return Promise.resolve();
        }
        setDevToolsWebContents(wc) {
            if (fallarSetDevTools) throw new Error('setDevToolsWebContents no soportado');
            this.devToolsTarget = wc;
        }
        openDevTools(opts) {
            this.openDevToolsCalls.push(opts || {});
        }
        closeDevTools() {
            this.closeDevToolsCalls++;
        }
        close() {
            this.closed = true;
            this.destroyed = true;
        }
    }

    class MockWebContentsView {
        constructor() {
            this.webContents = new MockWebContents(`view-${vistasCreadas.length + 1}`);
            this.bounds = null;
            vistasCreadas.push(this);
        }
        setBounds(b) { this.bounds = b; }
    }

    class MockBrowserWindow extends EventEmitter {
        constructor(opts = {}) {
            super();
            this.opts = opts;
            this.destroyed = false;
            this.shown = true;
            this.focused = false;
            this.restored = false;
            this.webContents = new MockWebContents(`win-${instanciasHost.length + 1}`);
            this.childViews = [];
            this.contentView = {
                addChildView: (v) => { this.childViews.push(v); },
                removeChildView: (v) => { this.childViews = this.childViews.filter((x) => x !== v); },
            };
            if (opts.title === 'NEXUS POS - Consola DevTools') {
                instanciasHost.push(this);
            }
        }
        isDestroyed() { return this.destroyed; }
        isMinimized() { return false; }
        restore() { this.restored = true; }
        show() { this.shown = true; }
        focus() { this.focused = true; }
        getContentBounds() { return { width: 1120, height: 720 }; }
        close() {
            this.destroyed = true;
            this.emit('closed');
        }
    }

    return {
        BrowserWindow: MockBrowserWindow,
        WebContentsView: MockWebContentsView,
        instanciasHost,
        vistasCreadas,
    };
}

// ============================================================================
// PARTE 1: CONSOLAS PERSISTENTES (CMD + CHROME DEVTOOLS)
// ============================================================================

test('consola-nexus: en modo desarrollo (isTTY=true) NO abre segunda ventana CMD', (t) => {
    const dir = crearTempDir('nexus-cons-tty-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    let spawnCount = 0;
    const gestor = crearGestorConsolas({
        baseDataDir: dir,
        platform: 'win32',
        isTTY: true,
        spawn: () => { spawnCount++; return new EventEmitter(); },
    });

    const res = gestor.abrirCmd();
    assert.equal(res.abierta, false);
    assert.equal(res.motivo, 'modo-desarrollo-tty');
    assert.equal(spawnCount, 0);
});

test('consola-nexus: abre CMD UTF-8 en modo compilado, rota archivo vivo y mata PID al cerrarTodo()', (t) => {
    const dir = crearTempDir('nexus-cons-cmd-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const spawns = [];
    const kills = [];
    const mockElectron = crearMockElectronVentanas();

    const gestor = crearGestorConsolas({
        baseDataDir: dir,
        platform: 'win32',
        isTTY: false,
        maxLogBytes: 120,
        BrowserWindow: mockElectron.BrowserWindow,
        WebContentsView: mockElectron.WebContentsView,
        spawn: (file, args, opts) => {
            const child = new EventEmitter();
            child.pid = 43210 + spawns.length;
            child.killed = false;
            spawns.push({ file, args, opts });
            return child;
        },
        execFileSync: (file, args) => {
            kills.push({ file, args });
            return '';
        },
    });

    const r1 = gestor.abrirCmd();
    assert.equal(r1.abierta, true);
    assert.equal(r1.pid, 43210);
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].file, 'powershell.exe');
    assert.equal(spawns[0].opts.detached, true);
    assert.equal(spawns[0].opts.env.NEXUS_LIVE_LOG_PATH, gestor.liveLogPath);

    // No duplica si ya está abierta
    const r2 = gestor.abrirCmd();
    assert.equal(r2.yaAbierta, true);
    assert.equal(spawns.length, 1);

    // Escribir logs hasta provocar rotación (>120 bytes)
    gestor.escribirLog({ origen: 'MAESTRO', nivel: 'LOG', texto: 'A'.repeat(90) });
    gestor.escribirLog({ origen: 'PAGOS', nivel: 'ERROR', texto: 'B'.repeat(90) });

    const rotatedPath = path.join(dir, 'logs', 'consola-en-vivo.1.log');
    assert.equal(fs.existsSync(rotatedPath), true, 'Debe rotar consola-en-vivo.log al superar maxLogBytes');

    gestor.cerrarTodo();
    assert.ok(kills.some((k) => k.file === 'taskkill.exe' && k.args.includes('43210')));
});

test('consola-nexus: ventana anfitriona DevTools persiste entre index -> inicio -> index -> inicio_cajera e historial se conserva', (t) => {
    const dir = crearTempDir('nexus-cons-dt-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const mockElectron = crearMockElectronVentanas();
    const gestor = crearGestorConsolas({
        baseDataDir: dir,
        platform: 'win32',
        isTTY: true,
        BrowserWindow: mockElectron.BrowserWindow,
        WebContentsView: mockElectron.WebContentsView,
    });

    gestor.escribirLog({ origen: 'MAIN', nivel: 'LOG', texto: 'Arranque maestro completado' });

    const winIndex1 = new mockElectron.BrowserWindow({ title: 'Login' });
    const res1 = gestor.aplicarPreferencia(true, winIndex1);
    assert.equal(res1.acoplada, true);
    assert.equal(res1.modo, 'persistente');
    assert.equal(mockElectron.instanciasHost.length, 1, 'Solo debe crearse UNA ventana anfitriona DevTools');

    const hostWin = mockElectron.instanciasHost[0];
    assert.equal(hostWin.childViews.length, 1);
    const vista1 = mockElectron.vistasCreadas[0];

    // Transición a inicio.html (ventana nueva; la vieja se cierra)
    const winInicio = new mockElectron.BrowserWindow({ title: 'Admin' });
    const res2 = gestor.acoplarVentana(winInicio);
    assert.equal(res2.acoplada, true);
    winIndex1.close();

    assert.equal(mockElectron.instanciasHost.length, 1, 'La anfitriona NO se destruye ni recrea al entrar a inicio.html');
    assert.equal(hostWin.destroyed, false);
    assert.equal(vista1.webContents.closed, true, 'La vista anterior se cierra al acoplar la nueva');
    assert.equal(hostWin.childViews.length, 1);

    // Transición de vuelta a index.html y luego a inicio_cajera.html
    const winIndex2 = new mockElectron.BrowserWindow({ title: 'Login 2' });
    gestor.acoplarVentana(winIndex2);
    winInicio.close();

    const winCajera = new mockElectron.BrowserWindow({ title: 'Cajera' });
    gestor.acoplarVentana(winCajera);
    winIndex2.close();

    assert.equal(mockElectron.instanciasHost.length, 1);
    assert.equal(hostWin.destroyed, false);
    assert.ok(
        winCajera.webContents.scriptsEjecutados.some((s) => s.includes('Historial previo') && s.includes('Arranque maestro completado')),
        'Debe reinyectar el historial previo en la nueva ventana'
    );

    // Desactivar en caliente sin reiniciar
    gestor.aplicarPreferencia(false, winCajera);
    assert.equal(hostWin.destroyed, true);
    assert.equal(gestor.obtenerEstado().habilitada, false);

    // Reactivar en caliente
    gestor.aplicarPreferencia(true, winCajera);
    assert.equal(mockElectron.instanciasHost.length, 2);
    assert.equal(gestor.obtenerEstado().habilitada, true);
    gestor.cerrarTodo();
});

test('consola-nexus: hace fallback a openDevTools(detach) si setDevToolsWebContents falla', (t) => {
    const dir = crearTempDir('nexus-cons-fb-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const mockElectron = crearMockElectronVentanas({ fallarSetDevTools: true });
    const gestor = crearGestorConsolas({
        baseDataDir: dir,
        platform: 'win32',
        isTTY: true,
        BrowserWindow: mockElectron.BrowserWindow,
        WebContentsView: mockElectron.WebContentsView,
    });

    const winPos = new mockElectron.BrowserWindow({ title: 'POS' });
    const res = gestor.aplicarPreferencia(true, winPos);
    assert.equal(res.acoplada, true);
    assert.equal(res.modo, 'fallback-detach');
    assert.deepEqual(winPos.webContents.openDevToolsCalls[0], { mode: 'detach' });
    gestor.cerrarTodo();
});

// ============================================================================
// PARTE 2: REGISTRO INTEGRAL DE ERRORES (.md + SUBIDA CADA 48H)
// ============================================================================

test('registro-errores: sanea secretos pero conserva RIF/cédulas, rutas API y códigos 404/500', () => {
    const crudo = [
        'Error HTTP 404 POST /api/maestro/ventas/sincronizar para RIF J-30111222-3 y cliente V-12345678.',
        'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secreto123',
        'clave_aud_fis=99887766 NEXUS_ENC_KEY=abc123def456 NEXUS_ERRORES_HMAC_KEY=hmacsecret999',
        'password=miClaveSuperSecreta data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
    ].join('\n');

    const saneado = sanearTexto(crudo);
    assert.ok(saneado.includes('J-30111222-3'), 'Debe conservar RIF jurídico');
    assert.ok(saneado.includes('V-12345678'), 'Debe conservar cédula/RIF personal');
    assert.ok(saneado.includes('HTTP 404 POST /api/maestro/ventas/sincronizar'), 'Debe conservar código HTTP y ruta API exacta');
    assert.equal(saneado.includes('secreto123'), false);
    assert.equal(saneado.includes('99887766'), false);
    assert.equal(saneado.includes('abc123def456'), false);
    assert.equal(saneado.includes('hmacsecret999'), false);
    assert.equal(saneado.includes('miClaveSuperSecreta'), false);
    assert.ok(saneado.includes('data:image/[BASE64_OMITIDO]'));
});

test('registro-errores: WARN rutinarios solo se cuentan, pero HTTP 404/500 y sync se registran completos; huella separa rutas y códigos', () => {
    const evalRutinario = debeDetallarEvento({
        nivel: 'WARN',
        mensaje: '⚠️ No se pudo verificar impresora secundaria en segundo plano',
    });
    assert.equal(evalRutinario.detallar, false);
    assert.equal(evalRutinario.nivelEfectivo, 'WARN');

    const eval404 = debeDetallarEvento({
        nivel: 'WARN',
        mensaje: '⚠️ [SYNC VENTAS VPS] GET /api/maestro/ventas/emp1 devolvió HTTP 404 (pendiente)',
    });
    assert.equal(eval404.detallar, true);
    assert.equal(eval404.nivelEfectivo, 'ERROR');

    const h1 = calcularHuella({
        categoria: 'HTTP',
        mensaje: 'HTTP 404 GET /api/maestro/ventas/123456 en 2026-12-04 08:00:00',
        pila: '',
    });
    const h2 = calcularHuella({
        categoria: 'HTTP',
        mensaje: 'HTTP 404 GET /api/maestro/ventas/999888 en 2026-12-04 09:15:00',
        pila: '',
    });
    const h3 = calcularHuella({
        categoria: 'HTTP',
        mensaje: 'HTTP 500 GET /api/maestro/ventas/123456 en 2026-12-04 08:00:00',
        pila: '',
    });
    const h4 = calcularHuella({
        categoria: 'HTTP',
        mensaje: 'HTTP 404 POST /api/maestro/inventario/salidas/sincronizar en 2026-12-04 08:00:00',
        pila: '',
    });

    assert.equal(h1, h2, 'Misma ruta y código HTTP con distinto ID/fecha deben agruparse');
    assert.notEqual(h1, h3, 'HTTP 404 y HTTP 500 deben tener huellas distintas');
    assert.notEqual(h1, h4, 'Rutas API distintas deben tener huellas distintas');
});

test('registro-errores: deduplicación, modo tormenta, FATAL síncrono, anti-bucle y sellado Markdown con SQLite :memory:', async (t) => {
    const dir = crearTempDir('nexus-err-reg-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());

    const colsCfg = 'clave TEXT PRIMARY KEY, valor TEXT, fecha_actualizacion DATETIME';
    db.exec(`CREATE TABLE configuracion (${colsCfg})`);
    const colsErr = Object.entries(ESQUEMA_REGISTRO_ERRORES).map(([k, v]) => `${k} ${v}`).join(', ');
    db.exec(`CREATE TABLE registro_errores (${colsErr})`);

    let reloj = Date.UTC(2026, 11, 4, 12, 0, 0);
    const reg = crearRegistroErrores({
        baseDataDir: dir,
        nowFn: () => reloj,
        maxEventosPorMinuto: 10,
        getContexto: () => ({
            equipo: 'CAJA-01',
            companyId: 'EMP-VE-01',
            branchId: 'SUC-CARACAS',
            rolNodo: 'maestro',
            rolUsuario: 'cajera',
            pagina: 'facturacion.html',
            versionApp: '2.0.9',
        }),
    });
    reg.vincularBaseDatos(db);
    reg.registrarMiga('Iniciando facturación');

    // Anti-bucle
    const bucle = reg.registrarError({ nivel: 'ERROR', mensaje: `Fallo en ${RUTA_SUBIDA_VPS}` });
    assert.equal(bucle, null);

    // WARN rutinario solo cuenta
    reg.registrarError({ nivel: 'WARN', mensaje: 'Advertencia menor de interfaz' });

    // Error exacto HTTP 500 + deduplicación dentro de 10 min
    reg.registrarError({
        nivel: 'ERROR',
        origen: 'renderer',
        categoria: 'HTTP',
        statusCode: 500,
        rutaHttp: 'POST /api/maestro/registrar-venta',
        mensaje: 'HTTP 500 POST /api/maestro/registrar-venta — SQLITE_BUSY',
    });
    reg.registrarError({
        nivel: 'ERROR',
        origen: 'renderer',
        categoria: 'HTTP',
        statusCode: 500,
        rutaHttp: 'POST /api/maestro/registrar-venta',
        mensaje: 'HTTP 500 POST /api/maestro/registrar-venta — SQLITE_BUSY',
    });

    // FATAL escribe de inmediato en disco de forma síncrona
    reg.registrarErrorSync({
        nivel: 'FATAL',
        origen: 'main',
        categoria: 'MAIN',
        mensaje: 'Fallo crítico simulado en memoria',
        error: new Error('Fallo crítico simulado en memoria'),
    });

    assert.equal(fs.existsSync(reg.activoPath), true);
    const activoTxt = fs.readFileSync(reg.activoPath, 'utf8');
    assert.ok(activoTxt.includes('HTTP 500 POST /api/maestro/registrar-venta'));
    assert.ok(activoTxt.includes('FATAL'));

    // Modo tormenta (>10 eventos/min)
    for (let i = 0; i < 15; i++) {
        reg.registrarError({ nivel: 'ERROR', mensaje: `Error distinto numero ${i} en ciclo` });
    }

    const resumenAntes = reg.obtenerResumen();
    assert.equal(resumenAntes.warnsContados, 1);
    assert.ok(resumenAntes.fatalesPeriodo >= 1);

    // Verificar tabla SQLite en ACTIVO
    const filasActivas = db.prepare("SELECT * FROM registro_errores WHERE estado = 'ACTIVO'").all();
    assert.ok(filasActivas.length >= 2);
    const fila500 = filasActivas.find((f) => f.mensaje.includes('HTTP 500'));
    assert.equal(fila500.ocurrencias, 2);

    // Sellar periodo
    const sellado = await reg.sellarPeriodo({ motivo: 'TEST_MANUAL' });
    assert.ok(sellado && fs.existsSync(sellado.ruta));
    const mdFinal = fs.readFileSync(sellado.ruta, 'utf8');
    assert.ok(mdFinal.includes('equipo: CAJA-01'));
    assert.ok(mdFinal.includes('sha256:'));
    assert.ok(mdFinal.includes('## Resumen'));
    assert.ok(mdFinal.includes('## Por categoría'));
    assert.ok(mdFinal.includes('## Detalle cronológico'));

    const filasSelladas = db.prepare("SELECT * FROM registro_errores WHERE estado = 'SELLADO'").all();
    assert.ok(filasSelladas.length >= 2);

    // Periodo vacío genera latido de 0 errores
    const latido = await reg.sellarPeriodo({ motivo: 'LATIDO_VACIO' });
    const mdLatido = fs.readFileSync(latido.ruta, 'utf8');
    assert.ok(mdLatido.includes('latido de salud'));
    assert.ok(mdLatido.includes('total_eventos: 0'));
    reg.detener();
});

test('registro-errores: ciclo 48h, firma HMAC-SHA256, 200/409/404/500 y retención de 30 días', async (t) => {
    const dir = crearTempDir('nexus-err-sync-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const secretHmac = 'secreto_hmac_prueba_123456';
    let reloj = Date.UTC(2026, 11, 1, 12, 0, 0);
    let modoHttp = 200;
    const requests = [];

    const mockAxios = {
        post: async (url, rawBody, cfg) => {
            requests.push({ url, rawBody, headers: cfg.headers });
            if (modoHttp === 200) return { status: 200, data: { ok: true } };
            if (modoHttp === 409) {
                const err = new Error('Conflict');
                err.response = { status: 409 };
                throw err;
            }
            if (modoHttp === 404) {
                const err = new Error('Not Found');
                err.response = { status: 404 };
                throw err;
            }
            const err = new Error('Server Error');
            err.response = { status: 500 };
            throw err;
        },
    };

    const reg = crearRegistroErrores({
        baseDataDir: dir,
        nowFn: () => reloj,
        axiosClient: mockAxios,
        getVpsBaseUrl: () => 'http://68.168.218.147:4010',
        getHmacSecret: () => secretHmac,
        getInstalacionId: () => 'INST-TEST-01',
        getContexto: () => ({
            equipo: 'CAJA-TEST',
            companyId: 'EMP-1',
            branchId: 'SUC-1',
            rolNodo: 'hija',
            versionApp: '2.0.9',
        }),
    });

    // Fijar último envío hace 49 horas -> debe hacer catch-up automático
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.exec('CREATE TABLE configuracion (clave TEXT PRIMARY KEY, valor TEXT, fecha_actualizacion DATETIME)');
    const colsErr = Object.entries(ESQUEMA_REGISTRO_ERRORES).map(([k, v]) => `${k} ${v}`).join(', ');
    db.exec(`CREATE TABLE registro_errores (${colsErr})`);
    db.prepare("INSERT INTO configuracion (clave, valor) VALUES ('errores_ultimo_envio', ?)").run(
        String(reloj - (PERIODO_ENVIO_MS + 3600000))
    );
    reg.vincularBaseDatos(db);

    reg.registrarError({
        nivel: 'ERROR',
        categoria: 'SYNC_VPS',
        mensaje: 'Error 500 al sincronizar factura',
    });

    // 1. Subida exitosa (200) y verificación de HMAC + gzip
    const res200 = await reg.revisarCiclo48h();
    assert.equal(res200.subidos, 1);
    assert.equal(res200.pendientes, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `http://68.168.218.147:4010${RUTA_SUBIDA_VPS}`);

    const reqHeaders = requests[0].headers;
    const expectedHmac = `sha256=${crypto
        .createHmac('sha256', secretHmac)
        .update(`${reqHeaders['x-nexus-timestamp']}.${requests[0].rawBody}`)
        .digest('hex')}`;
    assert.equal(reqHeaders['x-nexus-firma'], expectedHmac);
    assert.equal(reqHeaders['x-nexus-instalacion'], 'INST-TEST-01');

    const bodyParsed = JSON.parse(requests[0].rawBody);
    const mdDescomprimido = zlib.gunzipSync(Buffer.from(bodyParsed.contenido_md_gzip_base64, 'base64')).toString('utf8');
    assert.ok(mdDescomprimido.includes('Error 500 al sincronizar factura'));
    assert.equal(fs.readdirSync(reg.enviadosDir).length, 1);

    // 2. Respuesta 404 -> se queda en pendientes sin mover ni borrar
    reloj += 5000;
    modoHttp = 404;
    await reg.sellarPeriodo({ motivo: 'TEST_404' });
    const res404 = await reg.subirPendientes();
    assert.equal(res404.subidos, 0);
    assert.equal(res404.pendientes, 1);
    assert.equal(reg.listarPendientes().length, 1);

    // 3. Respuesta 500 -> también se queda en pendientes
    modoHttp = 500;
    const res500 = await reg.subirPendientes();
    assert.equal(res500.subidos, 0);
    assert.equal(res500.pendientes, 1);

    // 4. Respuesta 409 (idempotente) -> mueve a enviados/
    modoHttp = 409;
    const res409 = await reg.subirPendientes();
    assert.equal(res409.subidos, 1);
    assert.equal(res409.pendientes, 0);

    // 5. Retención de 30 días en enviados/ (sin tocar pendientes/)
    const viejoPath = path.join(reg.enviadosDir, 'viejo.md');
    fs.writeFileSync(viejoPath, 'antiguo', 'utf8');
    const hace35Dias = new Date(reloj - 35 * 24 * 60 * 60 * 1000);
    fs.utimesSync(viejoPath, hace35Dias, hace35Dias);

    const borrados = reg.purgarEnviadosAntiguos();
    assert.equal(borrados, 1);
    assert.equal(fs.existsSync(viejoPath), false);
    assert.equal(fs.readdirSync(reg.enviadosDir).length, 2, 'Los archivos recientes de enviados/ deben conservarse');

    reg.detener();
});
