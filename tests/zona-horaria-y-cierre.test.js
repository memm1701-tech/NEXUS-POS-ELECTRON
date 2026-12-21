'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');

const zonaHorariaVE = require('../services/zona-horaria-ve');

const ROOT = path.resolve(__dirname, '..');

function extraerBloqueHandler(source, handlerName) {
    const marker = `ipcMain.handle('${handlerName}'`;
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, `No se encontró el handler ${handlerName} en main.js`);
    const nextHandle = source.indexOf('ipcMain.handle(', start + marker.length);
    return nextHandle === -1 ? source.slice(start) : source.slice(start, nextHandle);
}

test('asegurarZonaHorariaCaracasSync no modifica el sistema si Windows ya está en Venezuela Standard Time', () => {
    const llamadas = [];
    const logs = [];
    const env = {};

    const res = zonaHorariaVE.asegurarZonaHorariaCaracasSync({
        platform: 'win32',
        env,
        logger: {
            log: (m) => logs.push(m),
            warn: (m) => logs.push(m),
        },
        execFileSync: (file, args) => {
            llamadas.push({ file, args });
            if (file === 'tzutil.exe' && args[0] === '/g') {
                return 'Venezuela Standard Time\r\n';
            }
            throw new Error(`Comando inesperado: ${file} ${args.join(' ')}`);
        },
    });

    assert.equal(env.TZ, 'America/Caracas');
    assert.equal(res.ok, true);
    assert.equal(res.cambiada, false);
    assert.equal(res.zonaAnterior, 'Venezuela Standard Time');
    assert.equal(res.zonaActual, 'Venezuela Standard Time');
    assert.equal(llamadas.length, 1);
    assert.deepEqual(llamadas[0], { file: 'tzutil.exe', args: ['/g'] });
    assert.ok(logs.some((l) => l.includes('Caracas')));
});

test('asegurarZonaHorariaCaracasSync cambia a Venezuela Standard Time vía tzutil si Windows tiene otra zona', () => {
    for (const zonaInicial of ['SA Pacific Standard Time', 'UTC', 'Eastern Standard Time']) {
        let zonaActual = zonaInicial;
        const llamadas = [];
        const env = {};

        const res = zonaHorariaVE.asegurarZonaHorariaCaracasSync({
            platform: 'win32',
            env,
            logger: { log: () => {}, warn: () => {} },
            execFileSync: (file, args) => {
                llamadas.push({ file, args });
                if (file === 'tzutil.exe' && args[0] === '/g') {
                    return `${zonaActual}\r\n`;
                }
                if (file === 'tzutil.exe' && args[0] === '/s') {
                    assert.equal(args[1], 'Venezuela Standard Time');
                    zonaActual = 'Venezuela Standard Time';
                    return '';
                }
                throw new Error(`Comando inesperado: ${file}`);
            },
        });

        assert.equal(env.TZ, 'America/Caracas');
        assert.equal(res.ok, true);
        assert.equal(res.cambiada, true);
        assert.equal(res.metodo, 'tzutil');
        assert.equal(res.zonaAnterior, zonaInicial);
        assert.equal(res.zonaActual, 'Venezuela Standard Time');
        assert.equal(llamadas.length, 3);
        assert.deepEqual(llamadas[1], { file: 'tzutil.exe', args: ['/s', 'Venezuela Standard Time'] });
    }
});

test('asegurarZonaHorariaCaracasSync usa PowerShell Set-TimeZone si tzutil /s falla', () => {
    let zonaActual = 'Pacific Standard Time';
    const llamadas = [];

    const res = zonaHorariaVE.asegurarZonaHorariaCaracasSync({
        platform: 'win32',
        env: {},
        logger: { log: () => {}, warn: () => {} },
        execFileSync: (file, args) => {
            llamadas.push({ file, args });
            if (file === 'tzutil.exe' && args[0] === '/g') {
                return zonaActual;
            }
            if (file === 'tzutil.exe' && args[0] === '/s') {
                throw new Error('Acceso denegado en tzutil');
            }
            if (file === 'powershell.exe' && args.some((a) => a.includes("Set-TimeZone -Id 'Venezuela Standard Time'"))) {
                zonaActual = 'Venezuela Standard Time';
                return '';
            }
            throw new Error(`Comando inesperado: ${file}`);
        },
    });

    assert.equal(res.ok, true);
    assert.equal(res.cambiada, true);
    assert.equal(res.metodo, 'powershell');
    assert.equal(res.zonaAnterior, 'Pacific Standard Time');
    assert.equal(res.zonaActual, 'Venezuela Standard Time');
    assert.ok(llamadas.some((c) => c.file === 'powershell.exe' && c.args.join(' ').includes('Set-TimeZone')));
});

test('Sync reporta necesitaElevacion si ambos métodos silenciosos fallan; Async respeta permitirElevacion', async () => {
    const comandosSinUac = [];
    const syncFail = zonaHorariaVE.asegurarZonaHorariaCaracasSync({
        platform: 'win32',
        env: {},
        logger: { log: () => {}, warn: () => {} },
        execFileSync: (file, args) => {
            if (file === 'tzutil.exe' && args[0] === '/g') return 'UTC';
            throw new Error('Se requiere privilegio SeTimeZonePrivilege');
        },
    });

    assert.equal(syncFail.ok, false);
    assert.equal(syncFail.cambiada, false);
    assert.equal(syncFail.necesitaElevacion, true);
    assert.equal(syncFail.zonaAnterior, 'UTC');

    const asyncSinElevacion = await zonaHorariaVE.asegurarZonaHorariaCaracasAsync(
        { permitirElevacion: false },
        {
            platform: 'win32',
            env: {},
            logger: { log: () => {}, warn: () => {} },
            execFile: (file, args, _opts, cb) => {
                comandosSinUac.push({ file, args });
                if (file === 'tzutil.exe' && args[0] === '/g') {
                    cb(null, 'UTC', '');
                    return;
                }
                cb(new Error('Sin privilegios'), '', 'Sin privilegios');
            },
        }
    );

    assert.equal(asyncSinElevacion.ok, false);
    assert.equal(
        comandosSinUac.some((c) => c.args.join(' ').includes('-Verb RunAs')),
        false,
        'Con permitirElevacion: false no debe invocar Start-Process -Verb RunAs'
    );

    let zonaActual = 'UTC';
    const comandosConUac = [];
    const asyncConElevacion = await zonaHorariaVE.asegurarZonaHorariaCaracasAsync(
        { permitirElevacion: true },
        {
            platform: 'win32',
            env: {},
            logger: { log: () => {}, warn: () => {} },
            execFile: (file, args, _opts, cb) => {
                comandosConUac.push({ file, args });
                if (file === 'tzutil.exe' && args[0] === '/g') {
                    cb(null, zonaActual, '');
                    return;
                }
                if (file === 'powershell.exe' && args.join(' ').includes('-Verb RunAs')) {
                    zonaActual = 'Venezuela Standard Time';
                    cb(null, '', '');
                    return;
                }
                cb(new Error('Sin privilegios'), '', 'Sin privilegios');
            },
        }
    );

    assert.equal(asyncConElevacion.ok, true);
    assert.equal(asyncConElevacion.cambiada, true);
    assert.equal(asyncConElevacion.metodo, 'uac');
    assert.equal(asyncConElevacion.zonaActual, 'Venezuela Standard Time');
    assert.ok(comandosConUac.some((c) => c.args.join(' ').includes('-Verb RunAs')));
});

test('asegurarZonaHorariaCaracasSync en plataforma no-Windows fija TZ=America/Caracas sin invocar tzutil', () => {
    let llamado = false;
    const env = {};

    const res = zonaHorariaVE.asegurarZonaHorariaCaracasSync({
        platform: 'linux',
        env,
        logger: { log: () => {}, warn: () => {} },
        execFileSync: () => {
            llamado = true;
            return '';
        },
    });

    assert.equal(env.TZ, 'America/Caracas');
    assert.equal(res.ok, true);
    assert.equal(res.cambiada, false);
    assert.equal(res.motivo, 'no-windows');
    assert.equal(llamado, false);
});

test('iniciarMonitorZonaHorariaCaracas reacciona a resume/unlock-screen, evita solapamiento y limpia al detener', async () => {
    const pm = new EventEmitter();
    let ejecuciones = 0;
    let resolverPendiente = null;
    let intervalCleared = false;
    let timeoutCleared = false;

    const monitor = zonaHorariaVE.iniciarMonitorZonaHorariaCaracas(
        { powerMonitor: pm, intervaloMs: 60000 },
        {
            platform: 'win32',
            env: {},
            logger: { log: () => {}, warn: () => {} },
            setIntervalFn: () => ({ id: 1, unref: () => {} }),
            clearIntervalFn: () => {
                intervalCleared = true;
            },
            setTimeoutFn: (fn) => {
                fn();
                return { id: 2, unref: () => {} };
            },
            clearTimeoutFn: () => {
                timeoutCleared = true;
            },
            execFile: (file, args, _opts, cb) => {
                if (file === 'tzutil.exe' && args[0] === '/g') {
                    ejecuciones++;
                    if (ejecuciones === 1) {
                        resolverPendiente = () => cb(null, 'Venezuela Standard Time', '');
                        return;
                    }
                    cb(null, 'Venezuela Standard Time', '');
                }
            },
        }
    );

    // Disparar primera verificación y dejarla en curso para probar el candado anti-solapamiento
    const p1 = monitor.verificarAhora();
    const p2 = monitor.verificarAhora();
    assert.equal(ejecuciones, 1, 'No debe lanzar una segunda ejecución mientras la primera sigue en curso');
    assert.equal(await p2, null);

    resolverPendiente();
    await p1;

    pm.emit('unlock-screen');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ejecuciones, 2, 'unlock-screen debe disparar una nueva verificación');

    pm.emit('resume');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ejecuciones, 3, 'resume debe disparar verificación');
    assert.equal(timeoutCleared, false);

    monitor.detener();
    assert.equal(intervalCleared, true);
    assert.equal(pm.listenerCount('resume'), 0);
    assert.equal(pm.listenerCount('unlock-screen'), 0);

    // Tras detener(), no debe volver a ejecutar
    const postStop = await monitor.verificarAhora();
    assert.equal(postStop, null);
    assert.equal(ejecuciones, 3);
});

test('Regresión cierre de caja: ni main.js ni server.js cierran movimientos o ventas automáticamente tras medianoche', () => {
    const mainCode = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    const serverCode = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

    for (const handlerName of [
        'obtener-movimientos-caja',
        'obtener-ventas-pendientes-caja',
        'obtener-pagos-moviles-caja',
    ]) {
        const block = extraerBloqueHandler(mainCode, handlerName);
        assert.equal(
            /UPDATE\s+[\w_]+\s+SET\s+estado_cierre\s*=\s*1/i.test(block),
            false,
            `${handlerName} no debe actualizar estado_cierre = 1 automáticamente`
        );
        assert.equal(
            /date\([^)]*localtime[^)]*\)\s*<\s*date\(/i.test(block),
            false,
            `${handlerName} no debe filtrar o cerrar registros por corte de medianoche`
        );
    }

    // En server.js solo el endpoint manual POST /api/maestro/registrar-cierre puede marcar movimientos como cerrados
    const serverSinRegistrarCierre = serverCode.replace(
        /server\.post\('\/api\/maestro\/registrar-cierre'[\s\S]*?\n\}\);/,
        ''
    );
    assert.equal(
        /UPDATE\s+movimientos_caja_locales\s+SET\s+estado_cierre\s*=\s*1/i.test(serverSinRegistrarCierre),
        false,
        'server.js no debe cerrar movimientos_caja_locales automáticamente fuera de /api/maestro/registrar-cierre'
    );
});

test('SQLite :memory: movimientos de ingreso y salida anteriores a medianoche permanecen abiertos hasta cierre manual', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
        CREATE TABLE movimientos_caja_locales (
            id TEXT PRIMARY KEY,
            tipo TEXT,
            concepto TEXT,
            monto REAL DEFAULT 0,
            monto_usd REAL DEFAULT 0,
            metodo_pago TEXT,
            fecha DATETIME,
            cashier_id TEXT,
            company_id TEXT,
            branch_id TEXT,
            estado_cierre INTEGER DEFAULT 0
        )
    `);

    const insert = db.prepare(`
        INSERT INTO movimientos_caja_locales (
            id, tipo, concepto, monto, monto_usd, metodo_pago, fecha, cashier_id, company_id, branch_id, estado_cierre
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `);

    // Movimientos de ayer antes y justo antes de las 12 de la noche, y de hoy tras medianoche
    insert.run('INC-AYER', 'INGRESO', 'Base de caja turno nocturno', 500, 10, 'Efectivo', '2026-12-03 23:45:00', 'CAJ-1', 'EMP-1', 'SUC-1');
    insert.run('EXP-AYER', 'GASTO', 'Pago delivery nocturno', 200, 4, 'Efectivo', '2026-12-03 23:55:00', 'CAJ-1', 'EMP-1', 'SUC-1');
    insert.run('INC-HOY', 'INGRESO', 'Ingreso madrugada', 100, 2, 'Efectivo', '2026-12-04 00:15:00', 'CAJ-1', 'EMP-1', 'SUC-1');

    const consultarPendientes = (tipo) =>
        db
            .prepare(
                `SELECT * FROM movimientos_caja_locales
                 WHERE tipo = ? AND company_id = ? AND estado_cierre = 0
                   AND (cashier_id = ? OR cashier_id IS NULL OR cashier_id = '')
                   AND (branch_id = ? OR branch_id IS NULL OR branch_id = '')
                 ORDER BY fecha DESC`
            )
            .all(tipo, 'EMP-1', 'CAJ-1', 'SUC-1');

    const ingresosAntesCierre = consultarPendientes('INGRESO');
    const gastosAntesCierre = consultarPendientes('GASTO');

    assert.equal(ingresosAntesCierre.length, 2, 'Ambos ingresos (ayer 23:45 y hoy 00:15) deben seguir abiertos');
    assert.equal(gastosAntesCierre.length, 1, 'El gasto de ayer 23:55 debe seguir abierto tras pasar medianoche');
    assert.equal(gastosAntesCierre[0].id, 'EXP-AYER');

    // Simular cierre manual de caja (procesar-cierre-caja-local)
    db.prepare(
        `UPDATE movimientos_caja_locales SET estado_cierre = 1
         WHERE company_id = ?
           AND (cashier_id = ? OR cashier_id IS NULL OR cashier_id = '')
           AND (branch_id = ? OR branch_id IS NULL OR branch_id = '')
           AND estado_cierre = 0`
    ).run('EMP-1', 'CAJ-1', 'SUC-1');

    assert.equal(consultarPendientes('INGRESO').length, 0);
    assert.equal(consultarPendientes('GASTO').length, 0);
    db.close();
});
