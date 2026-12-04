'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');

const RUTA_SUBIDA_VPS = '/api/maestro/errores-nexus/subir';
const PERIODO_ENVIO_MS = 48 * 60 * 60 * 1000;
const INTERVALO_REVISION_MS = 60 * 60 * 1000;
const VENTANA_DEDUP_MS = 10 * 60 * 1000;
const MAX_EVENTOS_POR_MINUTO = 200;
const MAX_BYTES_ACTIVO = 5 * 1024 * 1024;
const MAX_BYTES_COMPRIMIDO = 2 * 1024 * 1024;
const RETENCION_ENVIADOS_DIAS = 30;
const MAX_MIGAS = 15;
const MAX_MENSAJE_CHARS = 4096;
const MAX_PILA_LINEAS = 30;

const ESQUEMA_REGISTRO_ERRORES = {
    huella: 'TEXT PRIMARY KEY',
    nivel: 'TEXT',
    categoria: 'TEXT',
    mensaje: 'TEXT',
    primera_vez: 'TEXT',
    ultima_vez: 'TEXT',
    ocurrencias: 'INTEGER DEFAULT 1',
    periodo_id: 'TEXT',
    estado: "TEXT DEFAULT 'ACTIVO'",
};

const CLAVES_SECRETAS_JSON = new Set([
    'password',
    'pass',
    'pwd',
    'clave',
    'clave_aud_fis',
    'clave_aud_fis_hash',
    'clave_consola',
    'token',
    'secret',
    'apikey',
    'api_key',
    'pin',
    'encryptedcode',
    'code_hash',
    'authorization',
    'nexus_enc_key',
    'nexus_lan_token',
    'nexus_errores_hmac_key',
    'gemini_api_key',
    'geminiapikey',
    'github_token',
    'binance_api_key',
    'binance_api_secret',
]);

function defaultGetCaracasTime(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    const utcMillis = d.getTime() + d.getTimezoneOffset() * 60000;
    const cDate = new Date(utcMillis - 4 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${cDate.getFullYear()}-${pad(cDate.getMonth() + 1)}-${pad(cDate.getDate())} ${pad(cDate.getHours())}:${pad(cDate.getMinutes())}:${pad(cDate.getSeconds())}`;
}

function sanitizarNombreArchivo(valor) {
    return String(valor || 'EQUIPO')
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'EQUIPO';
}

function formatearFechaArchivo(fechaStr) {
    return String(fechaStr || defaultGetCaracasTime())
        .trim()
        .replace(/\s+/g, '_')
        .replace(/:/g, '-')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 19);
}

/**
 * Sanea secretos (tokens, contraseñas, llaves .env y base64) preservando RIF/cédulas, rutas API y códigos HTTP.
 * @param {string} texto
 * @returns {string}
 */
function sanearTexto(texto) {
    if (texto === null || texto === undefined) return '';
    let out = String(texto);

    // Enmascarar Authorization / Bearer
    out = out.replace(/(Bearer\s+)[A-Za-z0-9\-._~+/=]{6,}/gi, '$1[OCULTO]');
    out = out.replace(/(Authorization["']?\s*[:=]\s*["']?)(?!\[OCULTO\])[^"'\r\n,;}{]+/gi, '$1[OCULTO]');

    // Enmascarar variables de entorno y claves sensibles en texto plano
    out = out.replace(
        /\b(clave_aud_fis|clave_aud_fis_hash|clave_consola|NEXUS_ENC_KEY|NEXUS_LAN_TOKEN|NEXUS_ERRORES_HMAC_KEY|GEMINI_API_KEY|GITHUB_TOKEN|BINANCE_API_KEY|BINANCE_API_SECRET|password|api_key|apiKey|secret|encryptedCode|code_hash)\b(\s*[:=]\s*["']?)([^"'\s,;}{\r\n]+)/gi,
        '$1$2[OCULTO]'
    );

    // Enmascarar parámetros query sensibles
    out = out.replace(/([?&](?:token|password|clave|secret|api_key|apikey|pin)=)([^&\s]+)/gi, '$1[OCULTO]');

    // Truncar imágenes/archivos en Base64 para no inflar el documento
    out = out.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{32,}/gi, 'data:image/[BASE64_OMITIDO]');

    if (out.length > MAX_MENSAJE_CHARS) {
        out = `${out.slice(0, MAX_MENSAJE_CHARS)}... [truncado ${out.length - MAX_MENSAJE_CHARS} chars]`;
    }
    return out;
}

/**
 * Sanea objetos o arreglos (por ejemplo argumentos de handlers IPC) antes de serializarlos.
 * @param {*} valor
 * @param {number} [profundidad]
 */
function sanearValor(valor, profundidad = 0) {
    if (valor === null || valor === undefined) return valor;
    if (typeof valor === 'string') {
        if (valor.length > 600) {
            return sanearTexto(`${valor.slice(0, 400)}... [omitido ${valor.length - 400} chars]`);
        }
        return sanearTexto(valor);
    }
    if (typeof valor === 'number' || typeof valor === 'boolean') return valor;
    if (valor instanceof Error) {
        return { name: valor.name, message: sanearTexto(valor.message) };
    }
    if (profundidad >= 3) return '[Objeto]';
    if (Array.isArray(valor)) {
        return valor.slice(0, 12).map((item) => sanearValor(item, profundidad + 1));
    }
    if (typeof valor === 'object') {
        const res = {};
        const keys = Object.keys(valor).slice(0, 20);
        for (const k of keys) {
            const kLow = k.toLowerCase();
            if (CLAVES_SECRETAS_JSON.has(kLow) || kLow.includes('password') || kLow.includes('secret') || kLow.includes('token')) {
                res[k] = '[OCULTO]';
            } else if (kLow === 'datos_json' && typeof valor[k] === 'string' && valor[k].length > 200) {
                res[k] = `[datos_json ${valor[k].length} chars]`;
            } else {
                res[k] = sanearValor(valor[k], profundidad + 1);
            }
        }
        return res;
    }
    return sanearTexto(String(valor));
}

function limitarPila(pilaRaw) {
    if (!pilaRaw) return '';
    const lineas = sanearTexto(String(pilaRaw))
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean);
    if (lineas.length <= MAX_PILA_LINEAS) return lineas.join('\n');
    return `${lineas.slice(0, MAX_PILA_LINEAS).join('\n')}\n... (${lineas.length - MAX_PILA_LINEAS} líneas adicionales omitidas)`;
}

function detectarCategoria(origen, mensaje, categoriaExplicita, codigo) {
    if (categoriaExplicita) return String(categoriaExplicita).toUpperCase();
    const msg = String(mensaje || '');
    const orig = String(origen || '').toUpperCase();

    if (/^PAGINA:/i.test(orig)) return orig;
    if (/^IPC:/i.test(orig)) return orig;
    if (/SQLITE_|database is locked|no such table|no such column|SQLITE/i.test(msg) || /SQLITE/i.test(String(codigo || ''))) {
        return 'SQLITE';
    }
    if (/\[FISCAL|HKA|TFHKA|STS2|MÁQUINA FISCAL|MAQUINA FISCAL/i.test(msg)) return 'FISCAL_HKA';
    if (/\[IMPRESORA|RAW a impresora|printWin|imprimir/i.test(msg)) return 'IMPRESORA';
    if (/\[BASCULA|báscula|bascula|SerialPort/i.test(msg)) return 'BASCULA';
    if (/\[SYNC|RECONCILIACION|VPS|sincroniz/i.test(msg)) return 'SYNC_VPS';
    if (/\[NEXUS UPDATES\]|actualizaci[óo]n|GitHub/i.test(msg)) return 'ACTUALIZACION';
    if (orig === 'HTTP' || /\bHTTP\s+[45]\d{2}\b|ERR_CONNECTION|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i.test(msg)) return 'HTTP';
    if (orig === 'MAESTRO' || /\[NEXUS MASTER\]|\[API MAESTRO\]/i.test(msg)) return 'MAESTRO';
    if (orig === 'PAGOS' || /\[PUENTE-PAGOS\]/i.test(msg)) return 'PAGOS';
    if (orig === 'ELECTRON') return 'ELECTRON';
    if (orig.startsWith('RENDERER')) return 'PAGINA:renderer';
    return 'MAIN';
}

function esErrorDeRedApiOSistema(mensaje, statusCode) {
    if (Number(statusCode) >= 400) return true;
    return /\bHTTP\s+[45]\d{2}\b|\bstatus\s*(?:code)?\s*[45]\d{2}\b|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|EHOSTUNREACH|SQLITE_|ERR_CONNECTION|devolvi[óo]\s+HTTP\s+[45]\d{2}|Failed to fetch|NetworkError|net::ERR_/i.test(
        String(mensaje || '')
    );
}

/**
 * Determina si un evento debe detallarse en el .md o solo contarse.
 */
function debeDetallarEvento({ nivel, mensaje, statusCode }) {
    const up = String(nivel || 'ERROR').toUpperCase();
    if (up === 'FATAL' || up === 'ERROR') {
        return { detallar: true, nivelEfectivo: up };
    }
    if (up === 'WARN') {
        if (esErrorDeRedApiOSistema(mensaje, statusCode)) {
            return { detallar: true, nivelEfectivo: 'ERROR' };
        }
        return { detallar: false, nivelEfectivo: 'WARN' };
    }
    return { detallar: false, nivelEfectivo: up };
}

/**
 * Calcula una huella estable agrupando variaciones (IDs, fechas, montos) pero preservando rutas API y códigos HTTP.
 */
function calcularHuella({ categoria, mensaje, pila }) {
    let msgNorm = String(mensaje || '');

    // Preservar rutas /api/... normalizando solo IDs numéricos o UUID dentro de la ruta
    msgNorm = msgNorm.replace(/(\/api\/[^\s?"']+)/gi, (ruta) =>
        ruta
            .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
            .replace(/\/\d{4,}(?=\/|$)/g, '/<ID>')
    );

    // Normalizar fechas, horas, UUIDs, rutas de usuario, montos y folios largos fuera de códigos HTTP
    msgNorm = msgNorm
        .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)?\b/g, '<FECHA>')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
        .replace(/([A-Za-z]:\\Users\\)[^\\/\r\n]+/gi, '$1<USER>')
        .replace(/\b\d+\.\d+\b/g, '<NUM>')
        .replace(/(?<!HTTP\s)(?<!status\s)(?<!code\s)\b\d{4,}\b/gi, '<NUM>');

    const primeraLineaPila = String(pila || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith('at ')) || '';

    const base = `${categoria}|${msgNorm.slice(0, 300)}|${primeraLineaPila.slice(0, 140)}`;
    return crypto.createHash('sha1').update(base, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Crea la instancia del servicio de registro integral de errores.
 * @param {object} [opciones]
 */
function crearRegistroErrores(opciones = {}) {
    const baseDataDir = opciones.baseDataDir || path.join(process.cwd(), 'data');
    const logsDir = path.join(baseDataDir, 'logs', 'errores');
    const activoPath = path.join(logsDir, 'errores-activo.md');
    const pendientesDir = path.join(logsDir, 'pendientes');
    const enviadosDir = path.join(logsDir, 'enviados');
    const internoLogPath = path.join(logsDir, 'registro-errores-interno.log');

    const fsImpl = opciones.fs || fs;
    const zlibImpl = opciones.zlib || zlib;
    const nowFn = opciones.nowFn || (() => Date.now());
    const getCaracasTime = opciones.getCaracasTime || ((ts) => defaultGetCaracasTime(ts));
    const getContexto = typeof opciones.getContexto === 'function' ? opciones.getContexto : () => ({});
    const getVpsBaseUrl = typeof opciones.getVpsBaseUrl === 'function' ? opciones.getVpsBaseUrl : () => '';
    const getHmacSecret = typeof opciones.getHmacSecret === 'function' ? opciones.getHmacSecret : () => '';
    const getInstalacionId = typeof opciones.getInstalacionId === 'function' ? opciones.getInstalacionId : () => os.hostname();
    const axiosClient = opciones.axiosClient || null;
    const setIntervalFn = opciones.setIntervalFn || setInterval;
    const clearIntervalFn = opciones.clearIntervalFn || clearInterval;
    const setTimeoutFn = opciones.setTimeoutFn || setTimeout;
    const clearTimeoutFn = opciones.clearTimeoutFn || clearTimeout;

    const periodoEnvioMs = Number(opciones.periodoEnvioMs) > 0 ? Number(opciones.periodoEnvioMs) : PERIODO_ENVIO_MS;
    const intervaloRevisionMs = Number(opciones.intervaloRevisionMs) > 0 ? Number(opciones.intervaloRevisionMs) : INTERVALO_REVISION_MS;
    const ventanaDedupMs = Number(opciones.ventanaDedupMs) > 0 ? Number(opciones.ventanaDedupMs) : VENTANA_DEDUP_MS;
    const maxEventosPorMinuto = Number(opciones.maxEventosPorMinuto) > 0 ? Number(opciones.maxEventosPorMinuto) : MAX_EVENTOS_POR_MINUTO;
    const maxBytesActivo = Number(opciones.maxBytesActivo) > 0 ? Number(opciones.maxBytesActivo) : MAX_BYTES_ACTIVO;
    const maxBytesComprimido = Number(opciones.maxBytesComprimido) > 0 ? Number(opciones.maxBytesComprimido) : MAX_BYTES_COMPRIMIDO;
    const retencionDias = Number(opciones.retencionDias) > 0 ? Number(opciones.retencionDias) : RETENCION_ENVIADOS_DIAS;

    let dirsAsegurados = false;
    let dbConn = null;
    let migas = [];
    let colaPendiente = [];
    let flushTimer = null;
    let planificadorTimer = null;
    let backoffTimer = null;
    let flusheando = false;
    let subiendo = false;
    let sellando = false;
    let falloInternoReportado = false;
    let avisado404 = false;
    let enTormenta = false;
    let suprimidosTormenta = 0;
    let ventanaMinutoInicio = nowFn();
    let eventosEnMinuto = 0;
    let backoffActualMs = 0;

    let periodoInicioMs = nowFn();
    let periodoInicioStr = getCaracasTime(periodoInicioMs);
    let periodoId = `PER-${formatearFechaArchivo(periodoInicioStr)}`;
    let ultimoEnvioMs = 0;
    let ultimoEnvioStr = '';
    let envioHabilitado = true;
    let capturarWarnDetalle = false;
    let totalEventosPeriodo = 0;
    let totalWarnsContados = 0;
    let resumenEnMemoria = new Map(); // huella -> entry
    let dedupTimestamps = new Map(); // huella -> ms último bloque completo
    let recientes = [];

    function asegurarDirectorios() {
        if (dirsAsegurados) return;
        fsImpl.mkdirSync(logsDir, { recursive: true });
        fsImpl.mkdirSync(pendientesDir, { recursive: true });
        fsImpl.mkdirSync(enviadosDir, { recursive: true });
        dirsAsegurados = true;
    }

    function registrarFalloInternoUnaVez(err) {
        if (falloInternoReportado) return;
        falloInternoReportado = true;
        try {
            asegurarDirectorios();
            fsImpl.appendFileSync(
                internoLogPath,
                `[${getCaracasTime(nowFn())}] Error interno en registro-errores: ${err && err.message ? err.message : String(err)}\n`,
                'utf8'
            );
        } catch (_) {}
    }

    function leerConfigDb(clave) {
        if (!dbConn) return null;
        try {
            const row = dbConn.prepare('SELECT valor FROM configuracion WHERE clave = ?').get(clave);
            return row ? row.valor : null;
        } catch (_) {
            return null;
        }
    }

    function guardarConfigDb(clave, valor) {
        if (!dbConn) return;
        try {
            dbConn
                .prepare('INSERT OR REPLACE INTO configuracion (clave, valor, fecha_actualizacion) VALUES (?, ?, ?)')
                .run(clave, String(valor), getCaracasTime(nowFn()));
        } catch (_) {}
    }

    function registrarMiga(texto) {
        const limpio = sanearTexto(texto);
        if (!limpio) return;
        migas.push(`[${getCaracasTime(nowFn())}] ${limpio}`);
        if (migas.length > MAX_MIGAS) {
            migas.splice(0, migas.length - MAX_MIGAS);
        }
    }

    function construirBloqueMarkdown(ev) {
        const ctx = ev.contexto || {};
        const icono = ev.nivel === 'FATAL' ? '💀' : ev.nivel === 'WARN' ? '⚠️' : '❌';
        const cabecera = `### ${icono} ${ev.nivel} · ${ev.categoria} · ${ev.fecha}`;
        const linea1 = `- **Huella:** \`${ev.huella}\` · **Proceso:** ${ev.origen} · **Página:** ${ctx.pagina || 'N/A'}`;
        const linea2 = `- **Usuario:** ${ctx.rolUsuario || 'N/A'} · **Sucursal:** ${ctx.branchId || 'N/A'} · **Versión:** ${ctx.versionApp || 'N/A'}`;
        const lineaMsg = `- **Mensaje:** ${ev.mensaje}`;
        const detallesPartes = [];
        if (ev.rutaHttp) {
            detallesPartes.push(`Ruta HTTP: ${ev.rutaHttp} (Status: ${ev.statusCode || 'N/A'})`);
        }
        if (ev.pila) {
            detallesPartes.push(`Pila:\n${ev.pila}`);
        }
        if (ev.extra) {
            detallesPartes.push(`Detalles extra: ${JSON.stringify(ev.extra)}`);
        }
        detallesPartes.push(
            `Contexto: equipo=${ctx.equipo || os.hostname()} | rolNodo=${ctx.rolNodo || 'N/A'} | companyId=${ctx.companyId || 'N/A'} | pid=${process.pid} | memMB=${ctx.memoriaMb ?? Math.round(process.memoryUsage().rss / 1048576)} | uptimeMin=${ctx.uptimeMin ?? Math.round(process.uptime() / 60)}`
        );
        if (ev.migas && ev.migas.length) {
            detallesPartes.push(`Últimas migas:\n${ev.migas.join('\n')}`);
        }

        return `${cabecera}\n${linea1}\n${linea2}\n${lineaMsg}\n<details><summary>Pila y contexto</summary>\n\n\`\`\`text\n${detallesPartes.join('\n\n')}\n\`\`\`\n\n</details>\n\n`;
    }

    function persistirEventoEnDb(entry) {
        if (!dbConn) return;
        try {
            dbConn
                .prepare(
                    `INSERT INTO registro_errores (huella, nivel, categoria, mensaje, primera_vez, ultima_vez, ocurrencias, periodo_id, estado)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO')
                     ON CONFLICT(huella) DO UPDATE SET
                        nivel = CASE WHEN registro_errores.nivel = 'FATAL' OR excluded.nivel = 'FATAL' THEN 'FATAL' ELSE excluded.nivel END,
                        categoria = excluded.categoria,
                        mensaje = excluded.mensaje,
                        ultima_vez = excluded.ultima_vez,
                        ocurrencias = CASE WHEN registro_errores.estado = 'ACTIVO' AND registro_errores.periodo_id = excluded.periodo_id
                            THEN registro_errores.ocurrencias + 1
                            ELSE excluded.ocurrencias END,
                        primera_vez = CASE WHEN registro_errores.estado = 'ACTIVO' AND registro_errores.periodo_id = excluded.periodo_id
                            THEN registro_errores.primera_vez
                            ELSE excluded.primera_vez END,
                        periodo_id = excluded.periodo_id,
                        estado = 'ACTIVO'`
                )
                .run(
                    entry.huella,
                    entry.nivel,
                    entry.categoria,
                    entry.mensaje.slice(0, 500),
                    entry.primeraVez,
                    entry.ultimaVez,
                    entry.ocurrencias,
                    periodoId
                );
        } catch (_) {}
    }

    function prepararEvento(input = {}) {
        const rawMsg =
            input.mensaje ||
            (input.error && input.error.message) ||
            (typeof input.error === 'string' ? input.error : '') ||
            'Error sin mensaje';

        if (rawMsg.includes('[REGISTRO-ERRORES]') || rawMsg.includes(RUTA_SUBIDA_VPS)) {
            return null;
        }

        const ahoraMs = nowFn();
        const fecha = getCaracasTime(ahoraMs);
        const nivelRaw = String(input.nivel || 'ERROR').toUpperCase();
        const origen = String(input.origen || 'main').toLowerCase();
        const mensaje = sanearTexto(rawMsg);
        const pila = limitarPila(input.pila || (input.error && input.error.stack) || '');
        const statusCode = input.statusCode || null;
        const rutaHttp = input.rutaHttp ? sanearTexto(input.rutaHttp) : '';

        const evalNivel = capturarWarnDetalle && nivelRaw === 'WARN'
            ? { detallar: true, nivelEfectivo: 'WARN' }
            : debeDetallarEvento({ nivel: nivelRaw, mensaje, statusCode });

        if (!evalNivel.detallar) {
            totalWarnsContados++;
            return { soloConteo: true };
        }

        const nivel = evalNivel.nivelEfectivo;
        const categoria = detectarCategoria(origen, mensaje, input.categoria, input.codigo);
        const huella = calcularHuella({ categoria, mensaje, pila });

        // Control de tormenta (> 200 eventos/minuto)
        if (ahoraMs - ventanaMinutoInicio >= 60000) {
            if (enTormenta && suprimidosTormenta > 0) {
                colaPendiente.push(`> ⚠️ **Tormenta de errores finalizada:** ${suprimidosTormenta} eventos suprimidos en el minuto anterior.\n\n`);
            }
            ventanaMinutoInicio = ahoraMs;
            eventosEnMinuto = 0;
            enTormenta = false;
            suprimidosTormenta = 0;
        }
        eventosEnMinuto++;
        if (eventosEnMinuto > maxEventosPorMinuto) {
            enTormenta = true;
            suprimidosTormenta++;
            totalEventosPeriodo++;
            const existente = resumenEnMemoria.get(huella);
            if (existente) {
                existente.ocurrencias++;
                existente.ultimaVez = fecha;
            }
            return { soloConteo: true };
        }

        totalEventosPeriodo++;

        let entry = resumenEnMemoria.get(huella);
        if (!entry) {
            entry = {
                huella,
                nivel,
                categoria,
                mensaje,
                primeraVez: fecha,
                ultimaVez: fecha,
                ocurrencias: 1,
            };
            resumenEnMemoria.set(huella, entry);
        } else {
            entry.ocurrencias++;
            entry.ultimaVez = fecha;
            if (nivel === 'FATAL') entry.nivel = 'FATAL';
        }

        persistirEventoEnDb(entry);

        recientes.unshift({
            huella,
            nivel,
            categoria,
            mensaje: mensaje.slice(0, 240),
            fecha,
            ocurrencias: entry.ocurrencias,
        });
        if (recientes.length > 20) recientes.length = 20;

        const ultimoBloqueMs = dedupTimestamps.get(huella) || 0;
        if (ultimoBloqueMs > 0 && ahoraMs - ultimoBloqueMs < ventanaDedupMs && nivel !== 'FATAL') {
            return { soloConteo: false, deduplicado: true, entry };
        }
        dedupTimestamps.set(huella, ahoraMs);

        const ctxBase = getContexto() || {};
        const contexto = {
            equipo: ctxBase.equipo || os.hostname(),
            companyId: ctxBase.companyId || 'N/A',
            branchId: ctxBase.branchId || 'N/A',
            rolNodo: ctxBase.rolNodo || 'N/A',
            rolUsuario: ctxBase.rolUsuario || 'N/A',
            pagina: input.pagina || ctxBase.pagina || 'N/A',
            versionApp: ctxBase.versionApp || 'N/A',
            versionElectron: process.versions.electron || 'N/A',
            memoriaMb: Math.round(process.memoryUsage().rss / 1048576),
            uptimeMin: Math.round(process.uptime() / 60),
        };

        const bloque = construirBloqueMarkdown({
            id: crypto.randomUUID ? crypto.randomUUID() : `${ahoraMs}-${Math.random().toString(16).slice(2)}`,
            fecha,
            nivel,
            categoria,
            origen,
            mensaje,
            pila,
            huella,
            rutaHttp,
            statusCode,
            extra: input.extra ? sanearValor(input.extra) : null,
            contexto,
            migas: migas.slice(-MAX_MIGAS),
        });

        return { soloConteo: false, deduplicado: false, entry, bloque, nivel };
    }

    async function volcarColaAsync() {
        if (flusheando || colaPendiente.length === 0) return;
        flusheando = true;
        if (flushTimer) {
            clearTimeoutFn(flushTimer);
            flushTimer = null;
        }
        const chunk = colaPendiente.splice(0, colaPendiente.length).join('');
        try {
            asegurarDirectorios();
            await fsImpl.promises.appendFile(activoPath, chunk, 'utf8');
            const st = await fsImpl.promises.stat(activoPath);
            if (st && st.size >= maxBytesActivo && !sellando) {
                await sellarPeriodo({ motivo: 'TAMANO_MAXIMO' });
            }
        } catch (err) {
            registrarFalloInternoUnaVez(err);
        } finally {
            flusheando = false;
            if (colaPendiente.length > 0 && !flushTimer) {
                programarFlush();
            }
        }
    }

    function volcarSync() {
        if (flushTimer) {
            clearTimeoutFn(flushTimer);
            flushTimer = null;
        }
        if (colaPendiente.length === 0) return;
        const chunk = colaPendiente.splice(0, colaPendiente.length).join('');
        try {
            asegurarDirectorios();
            fsImpl.appendFileSync(activoPath, chunk, 'utf8');
        } catch (err) {
            registrarFalloInternoUnaVez(err);
        }
    }

    function programarFlush() {
        if (flushTimer) return;
        flushTimer = setTimeoutFn(() => {
            flushTimer = null;
            volcarColaAsync().catch(() => {});
        }, 1000);
        if (flushTimer && typeof flushTimer.unref === 'function') {
            flushTimer.unref();
        }
    }

    function registrarError(input = {}) {
        try {
            const prep = prepararEvento(input);
            if (!prep || prep.soloConteo || prep.deduplicado || !prep.bloque) return prep;

            if (prep.nivel === 'FATAL') {
                colaPendiente.push(prep.bloque);
                volcarSync();
                return prep;
            }

            colaPendiente.push(prep.bloque);
            if (colaPendiente.length >= 50) {
                volcarColaAsync().catch(() => {});
            } else {
                programarFlush();
            }
            return prep;
        } catch (err) {
            registrarFalloInternoUnaVez(err);
            return null;
        }
    }

    function registrarErrorSync(input = {}) {
        try {
            const prep = prepararEvento({ ...input, nivel: input.nivel || 'FATAL' });
            if (!prep || prep.soloConteo || prep.deduplicado || !prep.bloque) return prep;
            colaPendiente.push(prep.bloque);
            volcarSync();
            return prep;
        } catch (err) {
            registrarFalloInternoUnaVez(err);
            return null;
        }
    }

    function vincularBaseDatos(db) {
        dbConn = db;
        if (!dbConn) return;
        try {
            const uEnvio = leerConfigDb('errores_ultimo_envio');
            if (uEnvio) {
                const parsed = Number(uEnvio);
                if (Number.isFinite(parsed) && parsed > 0) {
                    ultimoEnvioMs = parsed;
                    ultimoEnvioStr = getCaracasTime(parsed);
                }
            } else {
                ultimoEnvioMs = nowFn();
                ultimoEnvioStr = getCaracasTime(ultimoEnvioMs);
                guardarConfigDb('errores_ultimo_envio', String(ultimoEnvioMs));
            }

            const pIni = leerConfigDb('errores_periodo_actual_inicio');
            if (pIni) {
                const parsedIni = Number(pIni);
                if (Number.isFinite(parsedIni) && parsedIni > 0) {
                    periodoInicioMs = parsedIni;
                    periodoInicioStr = getCaracasTime(parsedIni);
                    periodoId = `PER-${formatearFechaArchivo(periodoInicioStr)}`;
                }
            } else {
                guardarConfigDb('errores_periodo_actual_inicio', String(periodoInicioMs));
            }

            const capWarn = leerConfigDb('errores_capturar_warn');
            if (capWarn !== null) capturarWarnDetalle = capWarn === 'true';

            const hab = leerConfigDb('errores_envio_habilitado');
            if (hab !== null) envioHabilitado = hab !== 'false';

            // Volcar eventos que ocurrieron durante el arranque antes de abrir SQLite
            for (const entry of resumenEnMemoria.values()) {
                persistirEventoEnDb(entry);
            }
        } catch (err) {
            registrarFalloInternoUnaVez(err);
        }
    }

    function generarDocumentoSellado({ motivo = 'PERIODO_48H' } = {}) {
        const hastaMs = nowFn();
        const hastaStr = getCaracasTime(hastaMs);
        const ctx = getContexto() || {};
        const equipo = sanitizarNombreArchivo(ctx.equipo || os.hostname());

        let cuerpoActivo = '';
        try {
            if (fsImpl.existsSync(activoPath)) {
                cuerpoActivo = fsImpl.readFileSync(activoPath, 'utf8').trim();
            }
        } catch (_) {}

        const filasResumen = Array.from(resumenEnMemoria.values()).sort((a, b) => b.ocurrencias - a.ocurrencias);
        if (dbConn) {
            try {
                const rowsDb = dbConn
                    .prepare("SELECT huella, nivel, categoria, mensaje, primera_vez, ultima_vez, ocurrencias FROM registro_errores WHERE estado = 'ACTIVO' ORDER BY ocurrencias DESC")
                    .all();
                const seen = new Set(filasResumen.map((r) => r.huella));
                for (const r of rowsDb) {
                    if (!seen.has(r.huella)) {
                        filasResumen.push({
                            huella: r.huella,
                            nivel: r.nivel,
                            categoria: r.categoria,
                            mensaje: r.mensaje,
                            primeraVez: r.primera_vez,
                            ultimaVez: r.ultima_vez,
                            ocurrencias: r.ocurrencias,
                        });
                    }
                }
                filasResumen.sort((a, b) => b.ocurrencias - a.ocurrencias);
            } catch (_) {}
        }

        const fatales = filasResumen.filter((r) => r.nivel === 'FATAL').reduce((acc, r) => acc + r.ocurrencias, 0);
        const erroresUnicos = filasResumen.length;
        const totalEventos = filasResumen.reduce((acc, r) => acc + r.ocurrencias, 0) || totalEventosPeriodo;

        const categoriasMap = {};
        for (const r of filasResumen) {
            categoriasMap[r.categoria] = (categoriasMap[r.categoria] || 0) + r.ocurrencias;
        }

        const tablaResumen = filasResumen.length
            ? [
                '| # | Nivel | Categoría | Mensaje | Veces | Primera | Última |',
                '|---|---|---|---|---|---|---|',
                ...filasResumen.slice(0, 100).map((r, idx) => {
                    const msgTabla = String(r.mensaje || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 160);
                    return `| ${idx + 1} | ${r.nivel} | ${r.categoria} | ${msgTabla} | ${r.ocurrencias} | ${r.primeraVez} | ${r.ultimaVez} |`;
                }),
            ].join('\n')
            : '_Sin errores registrados en este periodo (latido de salud)._';

        const seccionCategorias = Object.keys(categoriasMap).length
            ? Object.entries(categoriasMap)
                .sort((a, b) => b[1] - a[1])
                .map(([cat, cnt]) => `- **${cat}**: ${cnt}`)
                .join('\n')
            : '- Sin incidencias.';

        const cuerpoDetalle = cuerpoActivo || '_Sin errores registrados en este periodo (latido de salud)._';

        const cuerpoSinSha = [
            `# Reporte de errores NEXUS POS — ${equipo}`,
            '',
            '## Resumen',
            tablaResumen,
            '',
            '## Por categoría',
            seccionCategorias,
            '',
            '## Detalle cronológico',
            cuerpoDetalle,
            '',
        ].join('\n');

        const sha256Pre = crypto.createHash('sha256').update(cuerpoSinSha, 'utf8').digest('hex');

        const frontmatter = [
            '---',
            `equipo: ${equipo}`,
            `empresa: ${ctx.companyId || 'N/A'}`,
            `sucursal: ${ctx.branchId || 'N/A'}`,
            `rol: ${ctx.rolNodo || 'N/A'}`,
            `version: ${ctx.versionApp || 'N/A'}`,
            `periodo: ${periodoInicioStr} -> ${hastaStr}`,
            `motivo_cierre: ${motivo}`,
            `total_eventos: ${totalEventos}`,
            `errores_unicos: ${erroresUnicos}`,
            `fatales: ${fatales}`,
            `warns_contados: ${totalWarnsContados}`,
            `sha256: ${sha256Pre}`,
            '---',
            '',
        ].join('\n');

        const contenidoFinal = `${frontmatter}${cuerpoSinSha}`;
        const sha256Final = crypto.createHash('sha256').update(contenidoFinal, 'utf8').digest('hex');
        const nombreBase = `errores_${equipo}_${formatearFechaArchivo(periodoInicioStr)}_a_${formatearFechaArchivo(hastaStr)}`;
        let nombreArchivo = `${nombreBase}.md`;
        let sufijo = 2;
        while (
            fsImpl.existsSync(path.join(pendientesDir, nombreArchivo)) ||
            fsImpl.existsSync(path.join(enviadosDir, nombreArchivo))
        ) {
            nombreArchivo = `${nombreBase}_${sufijo}.md`;
            sufijo++;
        }

        const meta = {
            instalacion_id: getInstalacionId(),
            equipo,
            company_id: ctx.companyId || 'N/A',
            branch_id: ctx.branchId || 'N/A',
            rol_nodo: ctx.rolNodo || 'N/A',
            version_app: ctx.versionApp || 'N/A',
            version_electron: process.versions.electron || 'N/A',
            sistema_operativo: `${os.platform()} ${os.release()}`,
            periodo_id: periodoId,
            periodo_desde: periodoInicioStr,
            periodo_hasta: hastaStr,
            nombre_archivo: nombreArchivo,
            sha256: sha256Final,
            tamano_bytes: Buffer.byteLength(contenidoFinal, 'utf8'),
            total_eventos: totalEventos,
            errores_unicos: erroresUnicos,
            fatales,
            total_warns_contados: totalWarnsContados,
            resumen_categorias: categoriasMap,
        };

        return { nombreArchivo, contenidoFinal, meta };
    }

    async function sellarPeriodo({ motivo = 'PERIODO_48H' } = {}) {
        if (sellando) return null;
        sellando = true;
        try {
            asegurarDirectorios();
            volcarSync();

            const { nombreArchivo, contenidoFinal, meta } = generarDocumentoSellado({ motivo });
            const destinoMd = path.join(pendientesDir, nombreArchivo);
            const destinoMeta = path.join(pendientesDir, `${nombreArchivo}.meta.json`);

            fsImpl.writeFileSync(destinoMd, contenidoFinal, 'utf8');
            fsImpl.writeFileSync(destinoMeta, JSON.stringify(meta, null, 2), 'utf8');

            // Reiniciar periodo actual
            try { fsImpl.writeFileSync(activoPath, '', 'utf8'); } catch (_) {}

            if (dbConn) {
                try {
                    dbConn.prepare("UPDATE registro_errores SET estado = 'SELLADO' WHERE estado = 'ACTIVO'").run();
                } catch (_) {}
            }

            const nuevoIniMs = nowFn();
            periodoInicioMs = nuevoIniMs;
            periodoInicioStr = getCaracasTime(nuevoIniMs);
            periodoId = `PER-${formatearFechaArchivo(periodoInicioStr)}`;
            totalEventosPeriodo = 0;
            totalWarnsContados = 0;
            resumenEnMemoria.clear();
            dedupTimestamps.clear();
            recientes = [];
            guardarConfigDb('errores_periodo_actual_inicio', String(nuevoIniMs));

            return { nombreArchivo, ruta: destinoMd, meta };
        } catch (err) {
            registrarFalloInternoUnaVez(err);
            return null;
        } finally {
            sellando = false;
        }
    }

    function partirContenidoSiSuperaLimite(contenidoStr) {
        const bufGzip = zlibImpl.gzipSync(Buffer.from(contenidoStr, 'utf8'));
        if (bufGzip.length <= maxBytesComprimido) {
            return [{ contenido: contenidoStr, gzip: bufGzip, parteNumero: 1, parteTotal: 1 }];
        }

        // Dividir por líneas garantizando que cada parte comprimida quepa bajo maxBytesComprimido
        const lineas = contenidoStr.split('\n');
        const partesTexto = [];
        let bloqueActual = [];
        let tamEstimado = 0;
        const maxTextoPorParte = Math.max(1024, maxBytesComprimido * 2);

        for (const ln of lineas) {
            bloqueActual.push(ln);
            tamEstimado += ln.length + 1;
            if (tamEstimado >= maxTextoPorParte) {
                partesTexto.push(bloqueActual.join('\n'));
                bloqueActual = [];
                tamEstimado = 0;
            }
        }
        if (bloqueActual.length > 0) partesTexto.push(bloqueActual.join('\n'));

        const total = partesTexto.length;
        return partesTexto.map((txt, idx) => ({
            contenido: txt,
            gzip: zlibImpl.gzipSync(Buffer.from(txt, 'utf8')),
            parteNumero: idx + 1,
            parteTotal: total,
        }));
    }

    function purgarEnviadosAntiguos() {
        try {
            if (!fsImpl.existsSync(enviadosDir)) return 0;
            const limiteMs = nowFn() - retencionDias * 24 * 60 * 60 * 1000;
            let borrados = 0;
            for (const nombre of fsImpl.readdirSync(enviadosDir)) {
                const full = path.join(enviadosDir, nombre);
                try {
                    const st = fsImpl.statSync(full);
                    if (st && st.mtimeMs < limiteMs) {
                        fsImpl.unlinkSync(full);
                        borrados++;
                    }
                } catch (_) {}
            }
            return borrados;
        } catch (_) {
            return 0;
        }
    }

    function listarPendientes() {
        try {
            asegurarDirectorios();
            return fsImpl
                .readdirSync(pendientesDir)
                .filter((n) => n.endsWith('.md'))
                .sort();
        } catch (_) {
            return [];
        }
    }

    async function subirPendientes() {
        if (subiendo || !axiosClient) return { exito: false, motivo: !axiosClient ? 'sin-cliente-http' : 'en-curso' };
        subiendo = true;
        let subidos = 0;
        let pendientesRestantes = 0;

        try {
            const archivos = listarPendientes();
            pendientesRestantes = archivos.length;
            const baseUrl = String(getVpsBaseUrl() || '').replace(/\/$/, '');
            if (!baseUrl || archivos.length === 0) {
                return { exito: true, subidos: 0, pendientes: archivos.length };
            }

            const endpoint = `${baseUrl}${RUTA_SUBIDA_VPS}`;
            const hmacSecret = String(getHmacSecret() || '');
            const instId = String(getInstalacionId() || os.hostname());

            for (const nombre of archivos) {
                const mdPath = path.join(pendientesDir, nombre);
                const metaPath = path.join(pendientesDir, `${nombre}.meta.json`);
                let contenido = '';
                let meta = {};

                try {
                    contenido = fsImpl.readFileSync(mdPath, 'utf8');
                } catch (_) {
                    continue;
                }

                try {
                    if (fsImpl.existsSync(metaPath)) {
                        meta = JSON.parse(fsImpl.readFileSync(metaPath, 'utf8'));
                    }
                } catch (_) {}

                const partes = partirContenidoSiSuperaLimite(contenido);
                let falloEsteArchivo = false;
                let es404 = false;

                for (const parte of partes) {
                    const timestamp = String(nowFn());
                    const shaParte = crypto.createHash('sha256').update(parte.contenido, 'utf8').digest('hex');
                    const payload = {
                        instalacion_id: meta.instalacion_id || instId,
                        equipo: meta.equipo || sanitizarNombreArchivo(os.hostname()),
                        company_id: meta.company_id || 'N/A',
                        branch_id: meta.branch_id || 'N/A',
                        rol_nodo: meta.rol_nodo || 'N/A',
                        version_app: meta.version_app || 'N/A',
                        version_electron: meta.version_electron || process.versions.electron || 'N/A',
                        sistema_operativo: meta.sistema_operativo || `${os.platform()} ${os.release()}`,
                        periodo_id: meta.periodo_id || periodoId,
                        periodo_desde: meta.periodo_desde || periodoInicioStr,
                        periodo_hasta: meta.periodo_hasta || getCaracasTime(nowFn()),
                        nombre_archivo: nombre,
                        parte_numero: parte.parteNumero,
                        parte_total: parte.parteTotal,
                        sha256: parte.parteTotal === 1 ? (meta.sha256 || shaParte) : shaParte,
                        tamano_bytes: Buffer.byteLength(parte.contenido, 'utf8'),
                        total_eventos: meta.total_eventos || 0,
                        errores_unicos: meta.errores_unicos || 0,
                        fatales: meta.fatales || 0,
                        total_warns_contados: meta.total_warns_contados || 0,
                        resumen_categorias: meta.resumen_categorias || {},
                        contenido_md_gzip_base64: parte.gzip.toString('base64'),
                    };

                    const rawBody = JSON.stringify(payload);
                    const firma = hmacSecret
                        ? `sha256=${crypto.createHmac('sha256', hmacSecret).update(`${timestamp}.${rawBody}`).digest('hex')}`
                        : '';

                    try {
                        const resp = await axiosClient.post(endpoint, rawBody, {
                            timeout: 15000,
                            headers: {
                                'Content-Type': 'application/json',
                                'x-nexus-firma': firma,
                                'x-nexus-timestamp': timestamp,
                                'x-nexus-instalacion': instId,
                            },
                        });
                        const st = resp && resp.status ? resp.status : 200;
                        if (st >= 200 && st < 300) continue;
                    } catch (err) {
                        const status = err && err.response && err.response.status ? err.response.status : 0;
                        if (status === 409) {
                            // Idempotente: el VPS ya tiene este SHA-256
                            continue;
                        }
                        if (status === 404) {
                            es404 = true;
                            falloEsteArchivo = true;
                            if (!avisado404) {
                                avisado404 = true;
                                console.log(`[REGISTRO-ERRORES] Ruta ${RUTA_SUBIDA_VPS} aún no disponible en VPS (404). Reporte conservado en pendientes.`);
                            }
                            break;
                        }
                        falloEsteArchivo = true;
                        break;
                    }
                }

                if (falloEsteArchivo) {
                    if (!es404) {
                        programarBackoff();
                    }
                    break;
                }

                // Movido exitoso a enviados/
                const destEnviado = path.join(enviadosDir, nombre);
                try {
                    fsImpl.renameSync(mdPath, destEnviado);
                } catch (_) {
                    try {
                        fsImpl.copyFileSync(mdPath, destEnviado);
                        fsImpl.unlinkSync(mdPath);
                    } catch (_) {}
                }
                try {
                    if (fsImpl.existsSync(metaPath)) fsImpl.unlinkSync(metaPath);
                } catch (_) {}

                subidos++;
                backoffActualMs = 0;
                ultimoEnvioMs = nowFn();
                ultimoEnvioStr = getCaracasTime(ultimoEnvioMs);
                guardarConfigDb('errores_ultimo_envio', String(ultimoEnvioMs));
                if (dbConn && meta.periodo_id) {
                    try {
                        dbConn.prepare("UPDATE registro_errores SET estado = 'ENVIADO' WHERE periodo_id = ?").run(meta.periodo_id);
                    } catch (_) {}
                }
            }

            purgarEnviadosAntiguos();
            pendientesRestantes = listarPendientes().length;
            return {
                exito: true,
                subidos,
                pendientes: pendientesRestantes,
                ultimoEnvio: ultimoEnvioStr,
            };
        } finally {
            subiendo = false;
        }
    }

    function programarBackoff() {
        if (backoffTimer) return;
        backoffActualMs = backoffActualMs ? Math.min(backoffActualMs * 2, 12 * 60 * 60 * 1000) : 60 * 60 * 1000;
        backoffTimer = setTimeoutFn(() => {
            backoffTimer = null;
            subirPendientes().catch(() => {});
        }, backoffActualMs);
        if (backoffTimer && typeof backoffTimer.unref === 'function') {
            backoffTimer.unref();
        }
    }

    async function revisarCiclo48h() {
        if (!envioHabilitado) return { ejecutado: false, motivo: 'deshabilitado' };
        const ahora = nowFn();
        if (ultimoEnvioMs > 0 && ahora - ultimoEnvioMs >= periodoEnvioMs) {
            await sellarPeriodo({ motivo: 'PERIODO_48H' });
        }
        const pendientes = listarPendientes();
        if (pendientes.length > 0) {
            return await subirPendientes();
        }
        return { ejecutado: true, subidos: 0, pendientes: 0 };
    }

    async function enviarAhora() {
        await sellarPeriodo({ motivo: 'ENVIO_MANUAL' });
        return await subirPendientes();
    }

    function iniciarPlanificador() {
        if (planificadorTimer) return;
        revisarCiclo48h().catch(() => {});
        planificadorTimer = setIntervalFn(() => {
            revisarCiclo48h().catch(() => {});
        }, intervaloRevisionMs);
        if (planificadorTimer && typeof planificadorTimer.unref === 'function') {
            planificadorTimer.unref();
        }
    }

    function detener() {
        if (planificadorTimer) {
            clearIntervalFn(planificadorTimer);
            planificadorTimer = null;
        }
        if (backoffTimer) {
            clearTimeoutFn(backoffTimer);
            backoffTimer = null;
        }
        volcarSync();
    }

    function obtenerResumen() {
        const pendientes = listarPendientes();
        const proximoMs = ultimoEnvioMs ? ultimoEnvioMs + periodoEnvioMs : periodoInicioMs + periodoEnvioMs;
        let fatalesPeriodo = 0;
        for (const r of resumenEnMemoria.values()) {
            if (r.nivel === 'FATAL') fatalesPeriodo += r.ocurrencias;
        }

        return {
            periodoId,
            periodoInicio: periodoInicioStr,
            ultimoEnvio: ultimoEnvioStr || 'Nunca',
            proximoEnvio: getCaracasTime(proximoMs),
            pendientesCount: pendientes.length,
            pendientesArchivos: pendientes,
            totalEventosPeriodo,
            erroresUnicosPeriodo: resumenEnMemoria.size,
            fatalesPeriodo,
            warnsContados: totalWarnsContados,
            rutaCarpeta: logsDir,
            rutaActivo: activoPath,
            rutaVps: RUTA_SUBIDA_VPS,
            recientes: recientes.slice(0, 10),
        };
    }

    return {
        logsDir,
        activoPath,
        pendientesDir,
        enviadosDir,
        vincularBaseDatos,
        registrarMiga,
        registrarError,
        registrarErrorSync,
        volcarColaAsync,
        volcarSync,
        sellarPeriodo,
        subirPendientes,
        revisarCiclo48h,
        enviarAhora,
        iniciarPlanificador,
        detener,
        obtenerResumen,
        purgarEnviadosAntiguos,
        listarPendientes,
    };
}

module.exports = {
    RUTA_SUBIDA_VPS,
    PERIODO_ENVIO_MS,
    INTERVALO_REVISION_MS,
    VENTANA_DEDUP_MS,
    MAX_EVENTOS_POR_MINUTO,
    MAX_BYTES_ACTIVO,
    MAX_BYTES_COMPRIMIDO,
    RETENCION_ENVIADOS_DIAS,
    ESQUEMA_REGISTRO_ERRORES,
    sanearTexto,
    sanearValor,
    detectarCategoria,
    debeDetallarEvento,
    calcularHuella,
    crearRegistroErrores,
};
