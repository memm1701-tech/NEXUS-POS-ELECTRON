'use strict';

const { execFileSync: nodeExecFileSync, execFile: nodeExecFile } = require('child_process');

const WINDOWS_TZ_CARACAS = 'Venezuela Standard Time';
const IANA_TZ_CARACAS = 'America/Caracas';
const CARACAS_UTC_OFFSET_MINUTES = 240;
const INTERVALO_MONITOR_MS = 15 * 60 * 1000;

/**
 * Normaliza dependencias inyectables para permitir pruebas unitarias sin tocar el reloj/zona del sistema.
 * @param {object} [deps]
 */
function resolverDeps(deps = {}) {
    return {
        platform: deps.platform !== undefined ? deps.platform : process.platform,
        execFileSync: deps.execFileSync || nodeExecFileSync,
        execFile: deps.execFile || nodeExecFile,
        logger: deps.logger || console,
        env: deps.env || process.env,
        setIntervalFn: deps.setIntervalFn || setInterval,
        clearIntervalFn: deps.clearIntervalFn || clearInterval,
        setTimeoutFn: deps.setTimeoutFn || setTimeout,
        clearTimeoutFn: deps.clearTimeoutFn || clearTimeout,
    };
}

/**
 * Ejecuta execFile devolviendo una promesa con stdout/stderr recortados.
 */
function execFilePromise(execFileFn, file, args, options) {
    return new Promise((resolve, reject) => {
        execFileFn(file, args, options, (error, stdout, stderr) => {
            if (error) {
                error.stdout = stdout;
                error.stderr = stderr;
                reject(error);
                return;
            }
            resolve({
                stdout: String(stdout || '').trim(),
                stderr: String(stderr || '').trim(),
            });
        });
    });
}

/**
 * Verifica si el ID de zona horaria de Windows corresponde a Caracas (UTC-4).
 * @param {string} tzId
 * @returns {boolean}
 */
function esZonaHorariaCaracasWindows(tzId) {
    const normalizada = String(tzId || '').trim().toLowerCase();
    return normalizada === 'venezuela standard time' || normalizada === 'venezuela standard time_dstoff';
}

/**
 * Lee de forma síncrona la zona horaria activa en Windows usando tzutil.exe con fallback a PowerShell.
 * @param {object} [deps]
 */
function leerZonaHorariaWindowsSync(deps = {}) {
    const { execFileSync } = resolverDeps(deps);
    try {
        const out = String(
            execFileSync('tzutil.exe', ['/g'], {
                encoding: 'utf8',
                timeout: 3000,
                windowsHide: true,
            }) || ''
        ).trim();
        if (out) return { ok: true, tzId: out };
    } catch (errTz) {
        try {
            const outPs = String(
                execFileSync(
                    'powershell.exe',
                    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', '(Get-TimeZone).Id'],
                    { encoding: 'utf8', timeout: 4000, windowsHide: true }
                ) || ''
            ).trim();
            if (outPs) return { ok: true, tzId: outPs };
            return { ok: false, tzId: null, error: errTz.message || 'Zona horaria vacía' };
        } catch (errPs) {
            return {
                ok: false,
                tzId: null,
                error: errPs.message || errTz.message || 'No se pudo consultar la zona horaria de Windows',
            };
        }
    }

    try {
        const outPs = String(
            execFileSync(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', '(Get-TimeZone).Id'],
                { encoding: 'utf8', timeout: 4000, windowsHide: true }
            ) || ''
        ).trim();
        if (outPs) return { ok: true, tzId: outPs };
    } catch (errPs) {
        return { ok: false, tzId: null, error: errPs.message || 'Zona horaria vacía' };
    }

    return { ok: false, tzId: null, error: 'Zona horaria vacía' };
}

/**
 * Lee de forma asíncrona la zona horaria activa en Windows usando tzutil.exe con fallback a PowerShell.
 * @param {object} [deps]
 */
async function leerZonaHorariaWindowsAsync(deps = {}) {
    const { execFile } = resolverDeps(deps);
    let primerError = null;

    try {
        const { stdout } = await execFilePromise(execFile, 'tzutil.exe', ['/g'], {
            encoding: 'utf8',
            timeout: 3000,
            windowsHide: true,
        });
        if (stdout) return { ok: true, tzId: stdout };
    } catch (errTz) {
        primerError = errTz;
    }

    try {
        const { stdout } = await execFilePromise(
            execFile,
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', '(Get-TimeZone).Id'],
            { encoding: 'utf8', timeout: 4000, windowsHide: true }
        );
        if (stdout) return { ok: true, tzId: stdout };
    } catch (errPs) {
        return {
            ok: false,
            tzId: null,
            error: errPs.message || (primerError && primerError.message) || 'No se pudo consultar la zona horaria de Windows',
        };
    }

    return {
        ok: false,
        tzId: null,
        error: (primerError && primerError.message) || 'Zona horaria vacía',
    };
}

/**
 * Aplica de forma síncrona la zona horaria de Caracas en Windows y verifica que haya surtido efecto.
 * @param {object} [deps]
 */
function aplicarZonaHorariaCaracasWindowsSync(deps = {}) {
    const { execFileSync } = resolverDeps(deps);
    let metodo = null;
    let ultimoError = null;

    try {
        execFileSync('tzutil.exe', ['/s', WINDOWS_TZ_CARACAS], {
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
        });
        metodo = 'tzutil';
    } catch (errTz) {
        ultimoError = errTz;
        try {
            execFileSync(
                'powershell.exe',
                [
                    '-NoProfile',
                    '-NonInteractive',
                    '-WindowStyle',
                    'Hidden',
                    '-Command',
                    `Set-TimeZone -Id '${WINDOWS_TZ_CARACAS}'`,
                ],
                { encoding: 'utf8', timeout: 6000, windowsHide: true }
            );
            metodo = 'powershell';
            ultimoError = null;
        } catch (errPs) {
            ultimoError = errPs;
        }
    }

    const verificacion = leerZonaHorariaWindowsSync(deps);
    if (verificacion.ok && esZonaHorariaCaracasWindows(verificacion.tzId)) {
        return {
            ok: true,
            metodo: metodo || 'tzutil',
            tzDespues: verificacion.tzId,
        };
    }

    return {
        ok: false,
        metodo: null,
        tzDespues: verificacion.tzId || null,
        error:
            (ultimoError && ultimoError.message) ||
            verificacion.error ||
            'No se pudo cambiar la zona horaria a Venezuela Standard Time',
    };
}

/**
 * Aplica de forma asíncrona la zona horaria de Caracas en Windows, con elevación UAC opcional como último recurso.
 * @param {object} [options]
 * @param {object} [deps]
 */
async function aplicarZonaHorariaCaracasWindowsAsync(options = {}, deps = {}) {
    const { execFile } = resolverDeps(deps);
    const permitirElevacion = Boolean(options && options.permitirElevacion === true);
    let metodo = null;
    let ultimoError = null;

    try {
        await execFilePromise(execFile, 'tzutil.exe', ['/s', WINDOWS_TZ_CARACAS], {
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
        });
        metodo = 'tzutil';
    } catch (errTz) {
        ultimoError = errTz;
        try {
            await execFilePromise(
                execFile,
                'powershell.exe',
                [
                    '-NoProfile',
                    '-NonInteractive',
                    '-WindowStyle',
                    'Hidden',
                    '-Command',
                    `Set-TimeZone -Id '${WINDOWS_TZ_CARACAS}'`,
                ],
                { encoding: 'utf8', timeout: 6000, windowsHide: true }
            );
            metodo = 'powershell';
            ultimoError = null;
        } catch (errPs) {
            ultimoError = errPs;
            if (permitirElevacion) {
                try {
                    await execFilePromise(
                        execFile,
                        'powershell.exe',
                        [
                            '-NoProfile',
                            '-NonInteractive',
                            '-WindowStyle',
                            'Hidden',
                            '-Command',
                            `Start-Process -FilePath 'tzutil.exe' -ArgumentList '/s "${WINDOWS_TZ_CARACAS}"' -Verb RunAs -WindowStyle Hidden -Wait`,
                        ],
                        { encoding: 'utf8', timeout: 30000, windowsHide: true }
                    );
                    metodo = 'uac';
                    ultimoError = null;
                } catch (errUac) {
                    ultimoError = errUac;
                }
            }
        }
    }

    const verificacion = await leerZonaHorariaWindowsAsync(deps);
    if (verificacion.ok && esZonaHorariaCaracasWindows(verificacion.tzId)) {
        return {
            ok: true,
            metodo: metodo || 'tzutil',
            tzDespues: verificacion.tzId,
        };
    }

    return {
        ok: false,
        metodo: null,
        tzDespues: verificacion.tzId || null,
        error:
            (ultimoError && ultimoError.message) ||
            verificacion.error ||
            'No se pudo cambiar la zona horaria a Venezuela Standard Time',
    };
}

/**
 * Valida la zona horaria del equipo al arranque y la corrige síncronamente a Caracas (GMT-4) si difiere.
 * @param {object} [deps]
 */
function asegurarZonaHorariaCaracasSync(deps = {}) {
    const { platform, logger, env } = resolverDeps(deps);
    env.TZ = IANA_TZ_CARACAS;

    if (platform !== 'win32') {
        return {
            ok: true,
            plataforma: platform,
            cambiada: false,
            zonaAnterior: IANA_TZ_CARACAS,
            zonaActual: IANA_TZ_CARACAS,
            motivo: 'no-windows',
        };
    }

    const lectura = leerZonaHorariaWindowsSync(deps);
    const zonaAnterior = lectura.tzId || null;

    if (lectura.ok && esZonaHorariaCaracasWindows(lectura.tzId)) {
        logger.log(`🕒 [ZONA HORARIA] Windows ya está en hora Caracas (GMT-4): ${lectura.tzId}`);
        return {
            ok: true,
            plataforma: 'win32',
            cambiada: false,
            zonaAnterior: lectura.tzId,
            zonaActual: lectura.tzId,
        };
    }

    logger.warn(
        `⚠️ [ZONA HORARIA] Zona horaria detectada (${zonaAnterior || 'desconocida'}) distinta de Caracas (GMT-4). Aplicando '${WINDOWS_TZ_CARACAS}'...`
    );

    const aplicacion = aplicarZonaHorariaCaracasWindowsSync(deps);
    if (aplicacion.ok) {
        logger.log(
            `✅ [ZONA HORARIA] Zona horaria de Windows ajustada a '${aplicacion.tzDespues}' (GMT-4) vía ${aplicacion.metodo}.`
        );
        return {
            ok: true,
            plataforma: 'win32',
            cambiada: true,
            metodo: aplicacion.metodo,
            zonaAnterior,
            zonaActual: aplicacion.tzDespues,
        };
    }

    logger.warn(
        `⚠️ [ZONA HORARIA] No se pudo cambiar la zona horaria de Windows automáticamente (${aplicacion.error}). Se requiere elevación o cambio manual.`
    );
    return {
        ok: false,
        plataforma: 'win32',
        cambiada: false,
        necesitaElevacion: true,
        zonaAnterior,
        zonaActual: aplicacion.tzDespues || zonaAnterior,
        error: aplicacion.error,
    };
}

/**
 * Valida y corrige de forma asíncrona la zona horaria del equipo a Caracas (GMT-4).
 * @param {object} [options]
 * @param {object} [deps]
 */
async function asegurarZonaHorariaCaracasAsync(options = {}, deps = {}) {
    const { platform, logger, env } = resolverDeps(deps);
    env.TZ = IANA_TZ_CARACAS;

    if (platform !== 'win32') {
        return {
            ok: true,
            plataforma: platform,
            cambiada: false,
            zonaAnterior: IANA_TZ_CARACAS,
            zonaActual: IANA_TZ_CARACAS,
            motivo: 'no-windows',
        };
    }

    const lectura = await leerZonaHorariaWindowsAsync(deps);
    const zonaAnterior = lectura.tzId || null;

    if (lectura.ok && esZonaHorariaCaracasWindows(lectura.tzId)) {
        return {
            ok: true,
            plataforma: 'win32',
            cambiada: false,
            zonaAnterior: lectura.tzId,
            zonaActual: lectura.tzId,
        };
    }

    logger.warn(
        `⚠️ [ZONA HORARIA] Zona horaria detectada (${zonaAnterior || 'desconocida'}) distinta de Caracas (GMT-4). Ajustando a '${WINDOWS_TZ_CARACAS}'...`
    );

    const aplicacion = await aplicarZonaHorariaCaracasWindowsAsync(options, deps);
    if (aplicacion.ok) {
        logger.log(
            `✅ [ZONA HORARIA] Zona horaria de Windows ajustada a '${aplicacion.tzDespues}' (GMT-4) vía ${aplicacion.metodo}.`
        );
        return {
            ok: true,
            plataforma: 'win32',
            cambiada: true,
            metodo: aplicacion.metodo,
            zonaAnterior,
            zonaActual: aplicacion.tzDespues,
        };
    }

    logger.warn(`⚠️ [ZONA HORARIA] No se pudo ajustar la zona horaria de Windows (${aplicacion.error}).`);
    return {
        ok: false,
        plataforma: 'win32',
        cambiada: false,
        necesitaElevacion: !options.permitirElevacion,
        zonaAnterior,
        zonaActual: aplicacion.tzDespues || zonaAnterior,
        error: aplicacion.error,
    };
}

/**
 * Inicia un monitor periódico y por eventos de energía para mantener Windows en hora Caracas (GMT-4).
 * @param {object} [options]
 * @param {object} [deps]
 */
function iniciarMonitorZonaHorariaCaracas(options = {}, deps = {}) {
    const resolved = resolverDeps(deps);
    const intervaloMs = Number(options.intervaloMs) > 0 ? Number(options.intervaloMs) : INTERVALO_MONITOR_MS;
    const powerMonitor = options.powerMonitor || null;
    let enCurso = false;
    let detenido = false;
    let timerResume = null;

    const verificarAhora = async () => {
        if (detenido || enCurso) return null;
        enCurso = true;
        try {
            return await asegurarZonaHorariaCaracasAsync({ permitirElevacion: false }, resolved);
        } catch (err) {
            try {
                resolved.logger.warn('⚠️ [ZONA HORARIA] Error en verificación periódica:', err.message);
            } catch (_) {}
            return null;
        } finally {
            enCurso = false;
        }
    };

    const intervalHandle = resolved.setIntervalFn(() => {
        verificarAhora().catch(() => {});
    }, intervaloMs);

    if (intervalHandle && typeof intervalHandle.unref === 'function') {
        intervalHandle.unref();
    }

    const onResume = () => {
        if (detenido) return;
        if (timerResume) {
            resolved.clearTimeoutFn(timerResume);
            timerResume = null;
        }
        timerResume = resolved.setTimeoutFn(() => {
            timerResume = null;
            verificarAhora().catch(() => {});
        }, 2000);
        if (timerResume && typeof timerResume.unref === 'function') {
            timerResume.unref();
        }
    };

    const onUnlock = () => {
        if (detenido) return;
        verificarAhora().catch(() => {});
    };

    if (powerMonitor && typeof powerMonitor.on === 'function') {
        powerMonitor.on('resume', onResume);
        powerMonitor.on('unlock-screen', onUnlock);
    }

    const detener = () => {
        if (detenido) return;
        detenido = true;
        if (intervalHandle) {
            resolved.clearIntervalFn(intervalHandle);
        }
        if (timerResume) {
            resolved.clearTimeoutFn(timerResume);
            timerResume = null;
        }
        if (powerMonitor) {
            if (typeof powerMonitor.removeListener === 'function') {
                powerMonitor.removeListener('resume', onResume);
                powerMonitor.removeListener('unlock-screen', onUnlock);
            } else if (typeof powerMonitor.off === 'function') {
                powerMonitor.off('resume', onResume);
                powerMonitor.off('unlock-screen', onUnlock);
            }
        }
    };

    return {
        detener,
        verificarAhora,
    };
}

module.exports = {
    WINDOWS_TZ_CARACAS,
    IANA_TZ_CARACAS,
    CARACAS_UTC_OFFSET_MINUTES,
    INTERVALO_MONITOR_MS,
    esZonaHorariaCaracasWindows,
    leerZonaHorariaWindowsSync,
    leerZonaHorariaWindowsAsync,
    aplicarZonaHorariaCaracasWindowsSync,
    aplicarZonaHorariaCaracasWindowsAsync,
    asegurarZonaHorariaCaracasSync,
    asegurarZonaHorariaCaracasAsync,
    iniciarMonitorZonaHorariaCaracas,
};
