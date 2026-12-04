'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const MAX_LIVE_LOG_BYTES = 5 * 1024 * 1024;
const MAX_HISTORIAL_LINEAS = 500;

function defaultGetCaracasTime() {
    const d = new Date();
    const utcMillis = d.getTime() + d.getTimezoneOffset() * 60000;
    const cDate = new Date(utcMillis - 4 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${cDate.getFullYear()}-${pad(cDate.getMonth() + 1)}-${pad(cDate.getDate())} ${pad(cDate.getHours())}:${pad(cDate.getMinutes())}:${pad(cDate.getSeconds())}`;
}

/**
 * Crea el gestor unificado de consolas persistentes (CMD + Chrome DevTools).
 * Ambas consolas pertenecen a la aplicación y sobreviven entre cambios de ventana.
 * @param {object} [opciones]
 */
function crearGestorConsolas(opciones = {}) {
    const baseDataDir = opciones.baseDataDir || path.join(process.cwd(), 'data');
    const logsDir = path.join(baseDataDir, 'logs');
    const liveLogPath = path.join(logsDir, 'consola-en-vivo.log');
    const rotatedLogPath = path.join(logsDir, 'consola-en-vivo.1.log');

    const fsImpl = opciones.fs || fs;
    const spawnImpl = opciones.spawn || spawn;
    const execFileSyncImpl = opciones.execFileSync || execFileSync;
    const platform = opciones.platform !== undefined ? opciones.platform : process.platform;
    const isTTY = opciones.isTTY !== undefined ? Boolean(opciones.isTTY) : Boolean(process.stdout && process.stdout.isTTY);
    const getCaracasTime = opciones.getCaracasTime || defaultGetCaracasTime;
    const maxLogBytes = Number(opciones.maxLogBytes) > 0 ? Number(opciones.maxLogBytes) : MAX_LIVE_LOG_BYTES;
    const maxHistorial = Number(opciones.maxHistorial) > 0 ? Number(opciones.maxHistorial) : MAX_HISTORIAL_LINEAS;

    const getBrowserWindowClass = () => {
        if (opciones.BrowserWindow) return opciones.BrowserWindow;
        try { return require('electron').BrowserWindow; } catch (_) { return null; }
    };
    const getWebContentsViewClass = () => {
        if (opciones.WebContentsView !== undefined) return opciones.WebContentsView;
        try { return require('electron').WebContentsView || null; } catch (_) { return null; }
    };

    let habilitada = false;
    let hostWin = null;
    let vistaActual = null;
    let ventanaObjetivoActual = null;
    let cmdProcess = null;
    let cmdPid = null;
    let cmdCerradaManual = false;
    let devToolsCerradaManual = false;
    let cerrandoApp = false;
    let dirAsegurado = false;
    let historial = [];
    const ventanasSuscritas = new WeakSet();

    function asegurarArchivoVivo() {
        try {
            if (!dirAsegurado) {
                fsImpl.mkdirSync(logsDir, { recursive: true });
                dirAsegurado = true;
            }
            if (!fsImpl.existsSync(liveLogPath)) {
                fsImpl.writeFileSync(liveLogPath, '', 'utf8');
            }
        } catch (_) {}
    }

    function rotarLogSiNecesario() {
        try {
            if (!fsImpl.existsSync(liveLogPath)) return false;
            const st = fsImpl.statSync(liveLogPath);
            if (!st || st.size < maxLogBytes) return false;
            try {
                if (fsImpl.existsSync(rotatedLogPath)) {
                    fsImpl.unlinkSync(rotatedLogPath);
                }
            } catch (_) {}
            fsImpl.renameSync(liveLogPath, rotatedLogPath);
            fsImpl.writeFileSync(liveLogPath, `[${getCaracasTime()}] [SISTEMA] [INFO] Rotación automática de consola-en-vivo.log (> ${Math.round(maxLogBytes / 1048576)} MB)\n`, 'utf8');
            return true;
        } catch (_) {
            return false;
        }
    }

    function agregarAHistorial(entrada) {
        historial.push(entrada);
        if (historial.length > maxHistorial) {
            historial.splice(0, historial.length - maxHistorial);
        }
    }

    function formatoConsolaRenderer(entrada) {
        const prefix = entrada.origen === 'MAIN' ? '[MAIN]' : `[${entrada.origen}]`;
        return `${prefix} ${entrada.texto}`;
    }

    function metodoConsolaPorNivel(nivel) {
        const up = String(nivel || 'LOG').toUpperCase();
        if (up === 'ERROR' || up === 'FATAL') return 'error';
        if (up === 'WARN') return 'warn';
        return 'log';
    }

    function reenviarAObjetivo(entrada) {
        try {
            if (!ventanaObjetivoActual || (typeof ventanaObjetivoActual.isDestroyed === 'function' && ventanaObjetivoActual.isDestroyed())) {
                return;
            }
            const wc = ventanaObjetivoActual.webContents;
            if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
            const method = metodoConsolaPorNivel(entrada.nivel);
            const msg = formatoConsolaRenderer(entrada);
            wc.executeJavaScript(`console.${method}(${JSON.stringify(msg)})`).catch(() => {});
        } catch (_) {}
    }

    function reinyectarHistorialEnObjetivo(targetWin) {
        try {
            if (!targetWin || (typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())) return;
            const wc = targetWin.webContents;
            if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
            if (!historial.length) return;
            const snapshot = historial.slice(-Math.min(historial.length, 250));
            const lineas = snapshot.map((item) => {
                const method = metodoConsolaPorNivel(item.nivel);
                const text = `[HISTORIAL] [${item.ts}] [${item.origen}] ${item.texto}`;
                return `console.${method}(${JSON.stringify(text)});`;
            }).join('\n');
            const script = `try { console.groupCollapsed(${JSON.stringify(`[NEXUS] Historial previo (${snapshot.length} líneas)`)});\n${lineas}\nconsole.groupEnd(); } catch(_) {}`;
            wc.executeJavaScript(script).catch(() => {});
        } catch (_) {}
    }

    /**
     * Registra una línea en el archivo vivo UTF-8, en el búfer circular y en la consola activa.
     * @param {{ origen?: string, nivel?: string, texto?: string }} datos
     */
    function escribirLog(datos = {}) {
        const origen = String(datos.origen || 'MAIN').toUpperCase();
        const nivel = String(datos.nivel || 'LOG').toUpperCase();
        const texto = String(datos.texto !== undefined ? datos.texto : '').replace(/\r\n/g, '\n').trimEnd();
        if (!texto) return;

        const ts = getCaracasTime();
        const entrada = { ts, origen, nivel, texto };
        agregarAHistorial(entrada);

        try {
            asegurarArchivoVivo();
            const roto = rotarLogSiNecesario();
            fsImpl.appendFileSync(liveLogPath, `[${ts}] [${origen}] [${nivel}] ${texto}\n`, 'utf8');
            if (roto && cmdPid) {
                cerrarCmd();
                if (habilitada && !cmdCerradaManual) {
                    abrirCmd({ forzar: false });
                }
            }
        } catch (_) {}

        if (origen !== 'RENDERER') {
            reenviarAObjetivo(entrada);
        }
    }

    function abrirCmd(opts = {}) {
        const forzar = Boolean(opts && opts.forzar === true);
        if (platform !== 'win32') {
            return { abierta: false, motivo: 'no-windows' };
        }
        if (!forzar && isTTY) {
            return { abierta: false, motivo: 'modo-desarrollo-tty' };
        }
        if (cmdProcess && cmdPid && !cmdProcess.killed) {
            return { abierta: true, pid: cmdPid, yaAbierta: true };
        }

        asegurarArchivoVivo();

        try {
            const psCommand = [
                "$Host.UI.RawUI.WindowTitle = 'NEXUS POS - Consola del Sistema';",
                '[Console]::InputEncoding = [System.Text.Encoding]::UTF8;',
                '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
                'chcp 65001 > $null;',
                'Write-Host "=== NEXUS POS - CONSOLA DEL SISTEMA (UTF-8) ===" -ForegroundColor Cyan;',
                'Get-Content -LiteralPath $env:NEXUS_LIVE_LOG_PATH -Wait -Tail 300 -Encoding UTF8'
            ].join(' ');

            const child = spawnImpl(
                'powershell.exe',
                ['-NoLogo', '-NoExit', '-NoProfile', '-Command', psCommand],
                {
                    detached: true,
                    stdio: 'ignore',
                    windowsHide: false,
                    env: {
                        ...process.env,
                        ...(opciones.env || {}),
                        NEXUS_LIVE_LOG_PATH: liveLogPath,
                    },
                }
            );

            if (child && typeof child.unref === 'function') {
                child.unref();
            }

            cmdProcess = child;
            cmdPid = (child && child.pid) ? child.pid : null;
            cmdCerradaManual = false;

            if (child && typeof child.on === 'function') {
                child.on('exit', () => {
                    if (cmdProcess === child) {
                        cmdProcess = null;
                        cmdPid = null;
                        if (!cerrandoApp && habilitada) {
                            cmdCerradaManual = true;
                        }
                    }
                });
                child.on('error', () => {
                    if (cmdProcess === child) {
                        cmdProcess = null;
                        cmdPid = null;
                    }
                });
            }

            return { abierta: true, pid: cmdPid };
        } catch (err) {
            return { abierta: false, error: err.message };
        }
    }

    function cerrarCmd() {
        const pid = cmdPid;
        cmdProcess = null;
        cmdPid = null;
        if (!pid) return false;
        if (platform === 'win32') {
            try {
                execFileSyncImpl('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
                    windowsHide: true,
                    stdio: 'ignore',
                    timeout: 4000,
                });
                return true;
            } catch (_) {
                return false;
            }
        }
        try {
            process.kill(pid, 'SIGTERM');
            return true;
        } catch (_) {
            return false;
        }
    }

    function ajustarBoundsVista() {
        try {
            if (!hostWin || (typeof hostWin.isDestroyed === 'function' && hostWin.isDestroyed())) return;
            if (!vistaActual || typeof vistaActual.setBounds !== 'function') return;
            const bounds = typeof hostWin.getContentBounds === 'function'
                ? hostWin.getContentBounds()
                : { width: 1120, height: 720 };
            vistaActual.setBounds({
                x: 0,
                y: 0,
                width: Math.max(100, bounds.width || 1120),
                height: Math.max(100, bounds.height || 720),
            });
        } catch (_) {}
    }

    function asegurarVentanaDevTools() {
        if (hostWin && !(typeof hostWin.isDestroyed === 'function' && hostWin.isDestroyed())) {
            return hostWin;
        }
        const BrowserWindowClass = getBrowserWindowClass();
        const WebContentsViewClass = getWebContentsViewClass();
        if (!BrowserWindowClass || !WebContentsViewClass) {
            return null;
        }

        try {
            hostWin = new BrowserWindowClass({
                width: 1120,
                height: 720,
                minWidth: 640,
                minHeight: 420,
                title: 'NEXUS POS - Consola DevTools',
                autoHideMenuBar: true,
                show: true,
                webPreferences: {
                    nodeIntegration: false,
                    contextIsolation: true,
                    sandbox: true,
                },
            });

            if (typeof hostWin.on === 'function') {
                hostWin.on('resize', ajustarBoundsVista);
                hostWin.on('closed', () => {
                    vistaActual = null;
                    hostWin = null;
                    if (!cerrandoApp && habilitada) {
                        devToolsCerradaManual = true;
                    }
                });
            }
            devToolsCerradaManual = false;
            return hostWin;
        } catch (_) {
            hostWin = null;
            return null;
        }
    }

    function suscribirEventosReinyectar(targetWin) {
        if (!targetWin || !targetWin.webContents || typeof targetWin.webContents.on !== 'function') return;
        if (ventanasSuscritas.has(targetWin)) return;
        ventanasSuscritas.add(targetWin);

        targetWin.webContents.on('did-finish-load', () => {
            if (ventanaObjetivoActual === targetWin && habilitada) {
                reinyectarHistorialEnObjetivo(targetWin);
            }
        });
    }

    /**
     * Acopla una ventana principal a la consola DevTools persistente sin destruir la ventana anfitriona.
     * @param {object} targetWin
     */
    function acoplarVentana(targetWin) {
        if (!targetWin || (typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())) {
            return { acoplada: false, motivo: 'ventana-invalida' };
        }
        if (hostWin && targetWin === hostWin) {
            return { acoplada: false, motivo: 'es-anfitriona' };
        }

        ventanaObjetivoActual = targetWin;
        suscribirEventosReinyectar(targetWin);

        if (!habilitada) {
            return { acoplada: false, motivo: 'deshabilitada' };
        }

        if (!cmdCerradaManual) {
            abrirCmd({ forzar: false });
        }

        const wc = targetWin.webContents;
        if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) {
            return { acoplada: false, motivo: 'sin-webContents' };
        }

        const WebContentsViewClass = getWebContentsViewClass();
        const anfitriona = !devToolsCerradaManual ? asegurarVentanaDevTools() : hostWin;

        if (anfitriona && WebContentsViewClass && typeof wc.setDevToolsWebContents === 'function' && anfitriona.contentView) {
            try {
                const vistaAnterior = vistaActual;
                const nuevaVista = new WebContentsViewClass({
                    webPreferences: {
                        nodeIntegration: false,
                        contextIsolation: true,
                        sandbox: true,
                    },
                });

                anfitriona.contentView.addChildView(nuevaVista);
                vistaActual = nuevaVista;
                ajustarBoundsVista();

                wc.setDevToolsWebContents(nuevaVista.webContents);
                if (typeof wc.openDevTools === 'function') {
                    wc.openDevTools();
                }

                if (vistaAnterior && vistaAnterior !== nuevaVista) {
                    try {
                        anfitriona.contentView.removeChildView(vistaAnterior);
                    } catch (_) {}
                    try {
                        if (vistaAnterior.webContents && typeof vistaAnterior.webContents.close === 'function') {
                            vistaAnterior.webContents.close();
                        }
                    } catch (_) {}
                }

                reinyectarHistorialEnObjetivo(targetWin);
                return { acoplada: true, modo: 'persistente' };
            } catch (_) {
                // Fallback seguro si setDevToolsWebContents falla en esta versión/entorno
            }
        }

        if (!devToolsCerradaManual && typeof wc.openDevTools === 'function') {
            try {
                wc.openDevTools({ mode: 'detach' });
                reinyectarHistorialEnObjetivo(targetWin);
                return { acoplada: true, modo: 'fallback-detach' };
            } catch (err) {
                return { acoplada: false, error: err.message };
            }
        }

        return { acoplada: false, motivo: 'cerrada-manualmente' };
    }

    function cerrarVentanaDevTools() {
        const winToClose = hostWin;
        const viewToClose = vistaActual;
        vistaActual = null;
        hostWin = null;

        try {
            if (ventanaObjetivoActual && ventanaObjetivoActual.webContents && !ventanaObjetivoActual.webContents.isDestroyed()) {
                if (typeof ventanaObjetivoActual.webContents.closeDevTools === 'function') {
                    ventanaObjetivoActual.webContents.closeDevTools();
                }
            }
        } catch (_) {}

        try {
            if (viewToClose && viewToClose.webContents && typeof viewToClose.webContents.close === 'function') {
                viewToClose.webContents.close();
            }
        } catch (_) {}

        try {
            if (winToClose && !(typeof winToClose.isDestroyed === 'function' && winToClose.isDestroyed())) {
                if (typeof winToClose.removeAllListeners === 'function') {
                    winToClose.removeAllListeners('closed');
                }
                winToClose.close();
            }
        } catch (_) {}
    }

    /**
     * Activa o desactiva ambas consolas en caliente sin reiniciar la app.
     */
    function aplicarPreferencia(activa, ventanaActual) {
        habilitada = Boolean(activa);
        if (ventanaActual && !(typeof ventanaActual.isDestroyed === 'function' && ventanaActual.isDestroyed())) {
            ventanaObjetivoActual = ventanaActual;
        }

        if (habilitada) {
            cmdCerradaManual = false;
            devToolsCerradaManual = false;
            abrirCmd({ forzar: false });
            if (ventanaObjetivoActual) {
                return acoplarVentana(ventanaObjetivoActual);
            }
            asegurarVentanaDevTools();
            return { acoplada: true, modo: 'esperando-ventana' };
        }

        cerrarVentanaDevTools();
        cerrarCmd();
        return { acoplada: false, modo: 'desactivadas' };
    }

    /**
     * Fuerza la reapertura de ambas consolas (útil si el usuario las cerró manualmente).
     */
    function reabrirConsolas(ventanaActual, opts = {}) {
        habilitada = true;
        cmdCerradaManual = false;
        devToolsCerradaManual = false;
        if (ventanaActual && !(typeof ventanaActual.isDestroyed === 'function' && ventanaActual.isDestroyed())) {
            ventanaObjetivoActual = ventanaActual;
        }

        const cmdRes = abrirCmd({ forzar: Boolean(opts.forzarCmd) });
        let devRes = { acoplada: false };
        if (ventanaObjetivoActual) {
            devRes = acoplarVentana(ventanaObjetivoActual);
        } else {
            asegurarVentanaDevTools();
        }
        enfocarDevTools();
        return {
            exito: true,
            cmd: cmdRes,
            devTools: devRes,
            estado: obtenerEstado(),
        };
    }

    function enfocarDevTools() {
        if (!hostWin || (typeof hostWin.isDestroyed === 'function' && hostWin.isDestroyed())) {
            return false;
        }
        try {
            if (typeof hostWin.isMinimized === 'function' && hostWin.isMinimized()) {
                hostWin.restore();
            }
            if (typeof hostWin.show === 'function') hostWin.show();
            if (typeof hostWin.focus === 'function') hostWin.focus();
            return true;
        } catch (_) {
            return false;
        }
    }

    function cerrarTodo() {
        cerrandoApp = true;
        cerrarVentanaDevTools();
        cerrarCmd();
    }

    function esVentanaConsola(w) {
        return Boolean(w && hostWin && w === hostWin);
    }

    function obtenerEstado() {
        const devToolsAbierto = Boolean(hostWin && !(typeof hostWin.isDestroyed === 'function' && hostWin.isDestroyed()));
        const cmdAbierta = Boolean(cmdProcess && cmdPid && !cmdProcess.killed);
        return {
            habilitada,
            cmdAbierta,
            cmdPid,
            devToolsAbierto,
            liveLogPath,
            historialCount: historial.length,
            isTTY,
        };
    }

    return {
        liveLogPath,
        escribirLog,
        abrirCmd,
        cerrarCmd,
        acoplarVentana,
        aplicarPreferencia,
        reabrirConsolas,
        enfocarDevTools,
        cerrarTodo,
        esVentanaConsola,
        obtenerEstado,
    };
}

module.exports = {
    MAX_LIVE_LOG_BYTES,
    MAX_HISTORIAL_LINEAS,
    crearGestorConsolas,
};
