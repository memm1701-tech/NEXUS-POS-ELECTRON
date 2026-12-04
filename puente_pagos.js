'use strict';

/**
 * ============================================================================
 * NEXUS POS - PUENTE DE PAGOS (Microservicio Aislado de Verificación)
 * ============================================================================
 * Proceso hijo independiente (forked desde main.js, igual que server.js).
 * Centraliza TODA la lógica delicada de verificación y conciliación de pagos
 * fuera de server.js y main.js, con su propia base SQLite dedicada:
 *
 *  1. Binance (Cuenta Personal - API Oficial Read-Only):
 *     - Binance Pay (/sapi/v1/pay/transactions)
 *     - Depósitos On-Chain USDT (/sapi/v1/capital/deposit/hisrec)
 *     - Caché compartido de 3s + protección contra rate-limit (180k UID/min)
 *     - Compensación automática de desfase de reloj (Server Time)
 *
 *  2. Banca Nacional Venezuela (BDV, Bancamiga, BBVA Provincial):
 *     - Doble escucha simultánea: Notificaciones Push + SMS (Webhook Android)
 *     - Deduplicación inteligente Push+SMS con enriquecimiento de metadatos
 *     - Filtro estricto Anti-Spoofing en SMS (solo códigos cortos oficiales)
 *     - Allowlist de paquetes Android en Push + filtro de dirección (solo créditos)
 *     - Soporte de lotes (cola offline del Android monitor)
 *     - Watchdog / Heartbeat del teléfono monitor (ONLINE / DEGRADADO / OFFLINE)
 *
 *  3. Motor Atómico de Conciliación + Anti-Fraude:
 *     - Verificación en tiempo real con tolerancia configurable
 *     - Consumo atómico (SQLite transaction, inmune a doble gasto entre cajas)
 *     - Candado Anti-Reutilización de referencias (incluso en Plan B Manual)
 *     - Stream SSE en vivo + eventos IPC hacia main.js / ventanas Electron
 * ============================================================================
 */

process.env.TZ = 'America/Caracas';

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
/** @type {import('axios').AxiosStatic} */
const axios = /** @type {any} */ (require('axios'));
const securityUtils = require('./services/security-utils');

function abrirBaseDatosSqlite(dbPath) {
    try {
        const Database = require('better-sqlite3');
        const db = new Database(dbPath, { timeout: 15000 });
        if (dbPath !== ':memory:') {
            try {
                db.pragma('journal_mode = WAL');
                db.pragma('busy_timeout = 10000');
            } catch (_) {}
        }
        return db;
    } catch (errBetter) {
        // Fallback automático a node:sqlite (Node 22+) si se ejecuta fuera del ABI de Electron
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(dbPath);
        if (dbPath !== ':memory:') {
            try {
                db.exec('PRAGMA journal_mode = WAL');
                db.exec('PRAGMA busy_timeout = 10000');
            } catch (_) {}
        }
        let txCounter = 0;
        db.transaction = function transaction(fn) {
            return function wrappedTx(...args) {
                txCounter++;
                const sp = `sp_pagos_${txCounter}`;
                db.exec(`SAVEPOINT ${sp}`);
                try {
                    const res = fn.apply(this, args);
                    db.exec(`RELEASE SAVEPOINT ${sp}`);
                    return res;
                } catch (err) {
                    try { db.exec(`ROLLBACK TO SAVEPOINT ${sp}`); } catch (_) {}
                    try { db.exec(`RELEASE SAVEPOINT ${sp}`); } catch (_) {}
                    throw err;
                }
            };
        };
        return db;
    }
}

// ============================================================================
// CONSTANTES Y TIEMPO CARACAS (UTC-4)
// ============================================================================

const DEFAULT_PORT = parseInt(process.env.NEXUS_PAGOS_PORT || '3005', 10) || 3005;
const HEARTBEAT_ONLINE_MS = 90 * 1000;      // < 90s = ONLINE
const HEARTBEAT_DEGRADED_MS = 180 * 1000;   // 90s - 180s = DEGRADADO, > 180s = OFFLINE
const BINANCE_BASE_URL = 'https://api.binance.com';
const BINANCE_CACHE_TTL_MS = 3000;          // Evita saturar weight 3000 cuando varias cajas consultan a la vez
const BINANCE_UID_WEIGHT_SOFT_CAP = 140000; // Límite oficial SAPI UID = 180,000/min

function getCaracasTime(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    const utcMillis = d.getTime() + (d.getTimezoneOffset() * 60000);
    const cDate = new Date(utcMillis - (4 * 60 * 60 * 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return `${cDate.getFullYear()}-${pad(cDate.getMonth() + 1)}-${pad(cDate.getDate())} ${pad(cDate.getHours())}:${pad(cDate.getMinutes())}:${pad(cDate.getSeconds())}`;
}

function getCaracasDateOnly(dateInput) {
    return getCaracasTime(dateInput).slice(0, 10);
}

function reportarErrorAlPadre(nivel, categoria, errOMsg, extra = null) {
    try {
        if (typeof process.send !== 'function') return;
        const isErr = errOMsg instanceof Error;
        process.send({
            tipo: 'nexus-error',
            payload: {
                nivel: nivel || 'ERROR',
                origen: 'pagos',
                categoria: categoria || 'PAGOS',
                mensaje: isErr ? errOMsg.message : String(errOMsg || 'Error en puente_pagos.js'),
                pila: isErr && errOMsg.stack ? errOMsg.stack : '',
                statusCode: extra && extra.statusCode ? extra.statusCode : null,
                rutaHttp: extra && extra.rutaHttp ? extra.rutaHttp : '',
                extra
            }
        });
    } catch (_) {}
}

function getLocalLanIps() {
    const nets = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(nets)) {
        for (const net of nets[name] || []) {
            if (net.family === 'IPv4' && !net.internal) {
                ips.push(net.address);
            }
        }
    }
    return ips;
}

// ============================================================================
// REGLAS BANCARIAS VENEZUELA (BDV, BANCAMIGA, BBVA PROVINCIAL)
// ============================================================================

const BANCOS_SOPORTADOS = {
    BDV: {
        codigo: '0102',
        nombre: 'Banco de Venezuela',
        smsRemitentes: ['2661', '2662', 'BDV', 'BANCODEVENEZUELA', 'CLAVEMOVIL', 'BDVAPP'],
        pushPaquetes: [
            'com.bdv.bdvapp',
            've.com.bancodevenezuela.bdvapp',
            'com.bancodevenezuela.bdvdigital',
            'com.bancodevenezuela.bdv'
        ],
        pushKeywordsPaquete: ['bdv', 'bancodevenezuela'],
        keywordsTexto: ['bdv', 'banco de venezuela', 'pagomovilbdv', 'clavemovil', 'pago movil bdv']
    },
    BANCAMIGA: {
        codigo: '0172',
        nombre: 'Bancamiga',
        smsRemitentes: ['2642', '26420', '2644', '264', 'BANCAMIGA'],
        pushPaquetes: [
            'com.bancamiga.suite',
            'com.bancamiga.bancamigasuite',
            've.com.bancamiga.suite',
            'com.bancamiga.app'
        ],
        pushKeywordsPaquete: ['bancamiga'],
        keywordsTexto: ['bancamiga', 'bancamiga suite']
    },
    PROVINCIAL: {
        codigo: '0108',
        nombre: 'BBVA Provincial',
        smsRemitentes: ['2282', '22820', '22822', 'BBVA', 'PROVINCIAL', 'BBVAPROV'],
        pushPaquetes: [
            'com.bbva.provincial',
            'com.bbva.dinerorapido',
            'com.bbva.nxt_ve',
            've.com.provincial.movil',
            'com.provincial.dinerorapido'
        ],
        pushKeywordsPaquete: ['provincial', 'dinerorapido', 'bbva'],
        keywordsTexto: ['provincial', 'bbva', 'dinero rapido', 'dinerorapido']
    }
};

// Palabras que indican un EGRESO / DÉBITO / OTP / SEGURIDAD (siempre descartar)
const PATRONES_EXCLUIR_NO_CREDITO = [
    /\b(clave\s+din[aá]mica|c[oó]digo\s+de\s+(seguridad|verificaci[oó]n|confirmaci[oó]n)|otp|token\s+digital)\b/i,
    /\b(realizaste|has\s+realizado|enviaste|has\s+enviado|transferiste|pagaste|debitado|d[eé]bito\s+por|retiro\s+por|compra\s+por|consumo\s+por)\b/i,
    /\b(pago\s+m[oó]vil\s+enviado|pago\s+enviado|transferencia\s+enviada|transferencia\s+realizada|operaci[oó]n\s+rechazada|fondos\s+insuficientes)\b/i,
    /\b(inicio\s+de\s+sesi[oó]n|nuevo\s+dispositivo|cambio\s+de\s+clave|bloqueo\s+de\s+tarjeta|premio|sorteo)\b/i
];

// Palabras que confirman un INGRESO / PAGO RECIBIDO
const PATRONES_CREDITO_RECIBIDO = [
    /\b(recibiste|has\s+recibido|recibi[oó]|se\s+ha\s+recibido|pago\s+m[oó]vil\s+recibido|pago\s+recibido)\b/i,
    /\b(te\s+envi[oó]|te\s+ha\s+enviado|le\s+han\s+pagado|te\s+han\s+pagado|te\s+pag[oó]|dinero\s+recibido)\b/i,
    /\b(abono\s+en\s+cuenta|abono\s+por|abonado|acreditado|cr[eé]dito\s+en\s+cuenta|cr[eé]dito\s+por|transferencia\s+recibida|ingreso\s+recibido)\b/i
];

// ============================================================================
// FUNCIONES PURAS DE PARSING, NORMALIZACIÓN Y ANTI-SPOOFING
// ============================================================================

function normalizarTexto(txt) {
    return String(txt || '')
        .replace(/\r\n/g, '\n')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizarSoloDigitos(val) {
    return String(val || '').replace(/\D+/g, '');
}

function normalizarReferencia(ref) {
    const clean = String(ref || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return clean;
}

function extraerUltimosDigitos(ref, n) {
    const digits = normalizarSoloDigitos(ref);
    const base = digits.length >= 4 ? digits : normalizarReferencia(ref);
    if (!base) return '';
    return base.length > n ? base.slice(-n) : base;
}

/**
 * Convierte montos en formato venezolano o internacional a Number.
 * Ejemplos válidos:
 *   "1.250,50" -> 1250.5
 *   "1250,50"  -> 1250.5
 *   "1,250.50" -> 1250.5
 *   "1250.50"  -> 1250.5
 *   "1.200.500,75" -> 1200500.75
 *   "45.000"   -> 45000
 *   "350"      -> 350
 */
function parsearMontoVenezolano(raw) {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : null;
    }
    if (!raw || typeof raw !== 'string') return null;

    let s = raw.trim().replace(/[^\d.,]/g, '');
    if (!s) return null;

    const tieneComa = s.includes(',');
    const tienePunto = s.includes('.');

    if (tieneComa && tienePunto) {
        const lastComma = s.lastIndexOf(',');
        const lastDot = s.lastIndexOf('.');
        if (lastComma > lastDot) {
            // Formato venezolano/europeo: 1.250,50
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            // Formato anglosajón: 1,250.50
            s = s.replace(/,/g, '');
        }
    } else if (tieneComa) {
        const partes = s.split(',');
        if (partes.length === 2 && partes[1].length <= 2) {
            // Decimal con coma: 1250,50 o 85,5
            s = `${partes[0]}.${partes[1]}`;
        } else {
            // Separador de miles: 1,250,000
            s = s.replace(/,/g, '');
        }
    } else if (tienePunto) {
        const partes = s.split('.');
        if (partes.length > 2) {
            // Múltiples puntos -> miles: 1.250.000
            s = s.replace(/\./g, '');
        } else if (partes.length === 2 && partes[1].length === 3 && partes[0].length >= 1) {
            // En Bs, "45.000" o "1.500" suele ser separador de miles
            s = `${partes[0]}${partes[1]}`;
        }
        // Si tiene 1 o 2 decimales (ej. "1250.50"), queda como decimal
    }

    const num = parseFloat(s);
    if (!Number.isFinite(num) || num <= 0) return null;
    return Math.round(num * 100) / 100;
}

/**
 * Valida que un remitente SMS sea un código corto oficial y NO un teléfono móvil personal.
 * Bloquea el ataque más común en Venezuela (SMS Spoofing desde líneas 0412/0414/0424/0416/0426).
 */
function validarRemitenteSms(remitenteRaw, customAllowlist = null) {
    const clean = String(remitenteRaw || '').trim().toUpperCase().replace(/[\s\-()]/g, '');
    if (!clean) {
        return { valido: false, banco: null, motivo: 'Remitente SMS vacío' };
    }

    // Bloqueo absoluto de números telefónicos venezolanos o internacionales largos
    const soloDigitos = clean.replace(/^\+/, '');
    if (/^(0?412|0?414|0?424|0?416|0?426|58412|58414|58424|58416|58426)\d{7}$/.test(soloDigitos)) {
        return { valido: false, banco: null, motivo: `Posible SMS spoofing desde línea móvil (${remitenteRaw})` };
    }
    if (/^\d{10,15}$/.test(soloDigitos)) {
        return { valido: false, banco: null, motivo: `Remitente numérico largo no autorizado (${remitenteRaw})` };
    }

    // Construir mapa efectivo (defaults + overrides por empresa)
    const mapa = {};
    for (const [bancoKey, def] of Object.entries(BANCOS_SOPORTADOS)) {
        const extra = (customAllowlist && Array.isArray(customAllowlist[bancoKey])) ? customAllowlist[bancoKey] : [];
        mapa[bancoKey] = new Set([...def.smsRemitentes, ...extra].map(x => String(x).trim().toUpperCase()));
    }

    for (const [bancoKey, permitidos] of Object.entries(mapa)) {
        if (permitidos.has(clean)) {
            return { valido: true, banco: bancoKey, motivo: 'OK' };
        }
    }

    return { valido: false, banco: null, motivo: `Remitente SMS no está en la lista oficial (${remitenteRaw})` };
}

/**
 * Valida que una notificación Push provenga del paquete Android oficial de un banco soportado.
 * Impide que un mensaje de WhatsApp/Telegram/SMS normal sea procesado como Push bancario.
 */
function validarPaquetePush(packageNameRaw) {
    const pkg = String(packageNameRaw || '').trim().toLowerCase();
    if (!pkg) {
        return { valido: false, banco: null, motivo: 'Nombre de paquete Android vacío' };
    }

    // Bloqueo explícito de apps de mensajería para evitar falsos positivos por mensajes de clientes
    const mensajeriaBloqueada = ['whatsapp', 'telegram', 'facebook', 'instagram', 'messenger', 'mms', 'messaging', 'sms'];
    if (mensajeriaBloqueada.some(m => pkg.includes(m))) {
        return { valido: false, banco: null, motivo: `Paquete de mensajería no permitido como Push bancario (${pkg})` };
    }

    for (const [bancoKey, def] of Object.entries(BANCOS_SOPORTADOS)) {
        if (def.pushPaquetes.includes(pkg)) {
            return { valido: true, banco: bancoKey, motivo: 'OK' };
        }
        if (def.pushKeywordsPaquete.some(kw => pkg.includes(kw))) {
            return { valido: true, banco: bancoKey, motivo: 'OK' };
        }
    }

    return { valido: false, banco: null, motivo: `Paquete Android no reconocido (${pkg})` };
}

/**
 * Extrae monto en Bolívares de textos bancarios venezolanos (BDV, Bancamiga, Provincial).
 */
function extraerMontoDeTexto(texto) {
    const t = normalizarTexto(texto);

    // 1. Patrón explícito con símbolo de moneda antes del monto: "Bs. 1.250,50", "Bs 450,00", "VES 120.50", "Bs.S 800,00", "BsD 300,00"
    const rePrefijo = /\b(?:Bs\.?\s?[SD]?|VES)\s*:?\s*([0-9]{1,3}(?:[.,][0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?)/i;
    const m1 = t.match(rePrefijo);
    if (m1 && m1[1]) {
        const val = parsearMontoVenezolano(m1[1]);
        if (val !== null) return val;
    }

    // 2. Patrón con símbolo de moneda después del monto: "1.250,50 Bs" o "850,00 VES"
    const reSufijo = /([0-9]{1,3}(?:[.,][0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?)\s*(?:Bs\.?\s?[SD]?|VES|bol[ií]vares)\b/i;
    const m2 = t.match(reSufijo);
    if (m2 && m2[1]) {
        const val = parsearMontoVenezolano(m2[1]);
        if (val !== null) return val;
    }

    // 3. Patrón etiquetado: "Monto: 1.250,50" o "por 1.250,50"
    const reEtiqueta = /\b(?:monto|importe|valor)\s*:?\s*([0-9]{1,3}(?:[.,][0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?)/i;
    const m3 = t.match(reEtiqueta);
    if (m3 && m3[1]) {
        const val = parsearMontoVenezolano(m3[1]);
        if (val !== null) return val;
    }

    return null;
}

/**
 * Extrae número de referencia de la transacción bancaria.
 */
function extraerReferenciaDeTexto(texto) {
    const t = normalizarTexto(texto);

    // 1. Etiquetas estándar en banca venezolana
    const patrones = [
        /\b(?:ref(?:erencia)?|nro\.?\s*ref(?:erencia)?|n[uú]mero\s+de\s+ref(?:erencia)?|operaci[oó]n|nro\.?\s*op(?:eraci[oó]n)?|comprobante|confirmaci[oó]n|secuencia)\s*(?:nro\.?|n[°º#])?\s*[:#.\-]?\s*([0-9]{4,20})\b/i,
        /\bref\s*([0-9]{4,20})\b/i,
        /#\s*([0-9]{4,20})\b/
    ];

    for (const re of patrones) {
        const m = t.match(re);
        if (m && m[1]) {
            return m[1];
        }
    }

    return null;
}

/**
 * Extrae metadatos opcionales del pagador: teléfono, cédula/RIF, código de banco emisor.
 */
function extraerMetadatosPagador(texto) {
    const t = normalizarTexto(texto);

    const telMatch = t.match(/\b(0?4(?:12|14|24|16|26)[\s\-]?\d{7})\b/);
    let telefono_emisor = '';
    if (telMatch) {
        const d = telMatch[1].replace(/\D+/g, '');
        telefono_emisor = d.startsWith('0') ? d : `0${d}`;
    }

    const cedMatch = t.match(/\b([VEJGP])[\-\s]?(\d{5,10})\b/i);
    const cedula_emisor = cedMatch ? `${cedMatch[1].toUpperCase()}-${cedMatch[2]}` : '';

    const bancoCodMatch = t.match(/\b(01(?:02|04|05|08|14|15|28|34|37|38|46|51|56|57|63|66|68|69|71|72|73|74|75|77|78|91))\b/);
    const banco_emisor = bancoCodMatch ? bancoCodMatch[1] : '';

    return { telefono_emisor, cedula_emisor, banco_emisor };
}

/**
 * Parser principal de notificaciones bancarias venezolanas (Push y SMS).
 * Soporta BDV, Bancamiga y BBVA Provincial.
 */
function parsearNotificacionBancaria(input, options = {}) {
    const canal = String(input.canal || 'PUSH').trim().toUpperCase();
    const remitente = String(input.remitente || input.packageName || input.sender || '').trim();
    const titulo = normalizarTexto(input.titulo || input.title || '');
    const cuerpo = normalizarTexto(input.cuerpo || input.texto || input.body || '');
    const textoCompleto = [titulo, cuerpo].filter(Boolean).join(' - ');

    if (!textoCompleto) {
        return { ok: false, codigo: 'TEXTO_VACIO', motivo: 'Notificación sin texto.' };
    }

    // 1. Validación estricta del origen (Anti-Spoofing)
    let banco = null;
    if (canal === 'SMS') {
        const vSms = validarRemitenteSms(remitente, options.codigosSmsPermitidos);
        if (!vSms.valido) {
            return { ok: false, codigo: 'RECHAZADO_SPOOFING', motivo: vSms.motivo };
        }
        banco = vSms.banco;
    } else if (canal === 'PUSH') {
        const vPush = validarPaquetePush(remitente);
        if (!vPush.valido) {
            return { ok: false, codigo: 'RECHAZADO_PAQUETE', motivo: vPush.motivo };
        }
        banco = vPush.banco;
    } else {
        return { ok: false, codigo: 'CANAL_INVALIDO', motivo: `Canal no soportado: ${canal}` };
    }

    // 2. Filtro de dirección: descartar egresos, claves OTP, inicios de sesión y rechazos
    for (const reExcluir of PATRONES_EXCLUIR_NO_CREDITO) {
        if (reExcluir.test(textoCompleto)) {
            return { ok: false, codigo: 'NO_ES_PAGO_RECIBIDO', motivo: 'Texto corresponde a débito, OTP o alerta informativa.' };
        }
    }

    // 3. Confirmar que efectivamente sea un abono / pago recibido
    const esCredito = PATRONES_CREDITO_RECIBIDO.some(re => re.test(textoCompleto));
    if (!esCredito) {
        return { ok: false, codigo: 'NO_ES_PAGO_RECIBIDO', motivo: 'No contiene indicador de pago o abono recibido.' };
    }

    // 4. Extraer monto y referencia
    const monto = extraerMontoDeTexto(textoCompleto);
    if (monto === null || monto <= 0) {
        return { ok: false, codigo: 'ERROR_PARSE_MONTO', motivo: 'No se pudo extraer un monto válido del texto.' };
    }

    const referencia = extraerReferenciaDeTexto(textoCompleto);
    if (!referencia || referencia.length < 4) {
        return { ok: false, codigo: 'ERROR_PARSE_REFERENCIA', motivo: 'No se pudo extraer un número de referencia válido.' };
    }

    const meta = extraerMetadatosPagador(textoCompleto);

    return {
        ok: true,
        codigo: 'ACEPTADO',
        pago: {
            proveedor: banco,
            canal,
            moneda: 'BS',
            monto,
            referencia,
            referencia_ultimos6: extraerUltimosDigitos(referencia, 6),
            referencia_ultimos4: extraerUltimosDigitos(referencia, 4),
            banco_emisor: meta.banco_emisor,
            telefono_emisor: meta.telefono_emisor,
            cedula_emisor: meta.cedula_emisor,
            pagador_nombre: '',
            remitente_origen: remitente,
            fecha_tx: input.fecha_tx ? getCaracasTime(input.fecha_tx) : getCaracasTime()
        }
    };
}

/**
 * Calcula hash determinístico de deduplicación para evitar duplicar un pago que
 * llega simultáneamente por Push y por SMS dentro de la misma ventana de tiempo.
 */
function calcularDedupHash({ proveedor, moneda, monto, referencia, fechaTx }) {
    const montoFmt = Number(monto || 0).toFixed(2);
    const prov = String(proveedor || '').toUpperCase();

    if (prov.startsWith('BINANCE')) {
        // En Binance, el orderId / transactionId / txId es globalmente único
        const refNorm = normalizarReferencia(referencia);
        return crypto.createHash('sha256').update(`${prov}|${moneda}|${refNorm}`).digest('hex');
    }

    // En banca nacional, Push y SMS a veces truncan a 4 o 6 dígitos -> usamos últimos 4 + monto exacto + bucket de 20 min
    const refKey = extraerUltimosDigitos(referencia, 4);
    const ts = fechaTx ? Date.parse(String(fechaTx).replace(' ', 'T') + '-04:00') : Date.now();
    const bucket20Min = Math.floor((Number.isFinite(ts) ? ts : Date.now()) / (20 * 60 * 1000));
    return crypto.createHash('sha256').update(`${prov}|${moneda}|${montoFmt}|${refKey}|${bucket20Min}`).digest('hex');
}

// ============================================================================
// CONECTOR BINANCE OFICIAL (READ-ONLY PARA CUENTAS PERSONALES)
// ============================================================================

function generarFirmaBinance(queryString, apiSecret) {
    return crypto
        .createHmac('sha256', String(apiSecret))
        .update(String(queryString))
        .digest('hex');
}

/**
 * Normaliza un registro de GET /sapi/v1/pay/transactions (Binance Pay).
 * Solo retorna pagos RECIBIDOS (monto > 0).
 */
function normalizarTransaccionBinancePay(tx) {
    if (!tx || typeof tx !== 'object') return null;

    const rawAmount = parseFloat(tx.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
        // En Binance Pay, pagos enviados salen con monto negativo (ej. "-10.00000000")
        return null;
    }

    const ref = String(tx.transactionId || tx.orderId || '').trim();
    if (!ref) return null;

    const currency = String(tx.currency || 'USDT').toUpperCase();
    const payerName = (tx.payerInfo && (tx.payerInfo.name || tx.payerInfo.binanceId || tx.payerInfo.accountId))
        ? String(tx.payerInfo.name || tx.payerInfo.binanceId || tx.payerInfo.accountId)
        : '';
    const txTime = tx.transactionTime ? Number(tx.transactionTime) : Date.now();

    return {
        proveedor: 'BINANCE_PAY',
        canal: 'BINANCE_API',
        moneda: currency,
        monto: Math.round(rawAmount * 10000) / 10000,
        referencia: ref,
        referencia_ultimos6: extraerUltimosDigitos(ref, 6),
        referencia_ultimos4: extraerUltimosDigitos(ref, 4),
        banco_emisor: 'BINANCE',
        telefono_emisor: '',
        cedula_emisor: tx.payerInfo && tx.payerInfo.binanceId ? String(tx.payerInfo.binanceId) : '',
        pagador_nombre: payerName,
        remitente_origen: 'api.binance.com/sapi/v1/pay/transactions',
        fecha_tx: getCaracasTime(txTime),
        raw_payload: JSON.stringify(tx)
    };
}

/**
 * Normaliza un depósito on-chain de GET /sapi/v1/capital/deposit/hisrec.
 * Solo acepta depósitos acreditados (status === 1).
 */
function normalizarDepositoBinance(dep) {
    if (!dep || typeof dep !== 'object') return null;
    if (Number(dep.status) !== 1) return null; // 1 = acreditado / éxito

    const rawAmount = parseFloat(dep.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) return null;

    const ref = String(dep.txId || dep.id || '').trim();
    if (!ref) return null;

    const coin = String(dep.coin || 'USDT').toUpperCase();
    const ts = dep.insertTime ? Number(dep.insertTime) : Date.now();

    return {
        proveedor: 'BINANCE_ONCHAIN',
        canal: 'BINANCE_API',
        moneda: coin,
        monto: Math.round(rawAmount * 10000) / 10000,
        referencia: ref,
        referencia_ultimos6: extraerUltimosDigitos(ref, 6),
        referencia_ultimos4: extraerUltimosDigitos(ref, 4),
        banco_emisor: String(dep.network || 'CRYPTO').toUpperCase(),
        telefono_emisor: '',
        cedula_emisor: '',
        pagador_nombre: String(dep.network || ''),
        remitente_origen: 'api.binance.com/sapi/v1/capital/deposit/hisrec',
        fecha_tx: getCaracasTime(ts),
        raw_payload: JSON.stringify(dep)
    };
}

// ============================================================================
// ESQUEMA SQLITE DEDICADO (nexus-pagos.db)
// ============================================================================

function inicializarEsquemaPagos(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS pagos_config (
            company_id TEXT PRIMARY KEY,
            webhook_token_hash TEXT NOT NULL,
            webhook_token_enc TEXT NOT NULL,
            binance_api_key_enc TEXT DEFAULT '',
            binance_api_secret_enc TEXT DEFAULT '',
            binance_habilitado INTEGER DEFAULT 0,
            tolerancia_monto_bs REAL DEFAULT 0.50,
            tolerancia_monto_usd REAL DEFAULT 0.05,
            ventana_minutos INTEGER DEFAULT 180,
            bancos_activos_json TEXT DEFAULT '["BDV","BANCAMIGA","PROVINCIAL"]',
            codigos_sms_permitidos_json TEXT DEFAULT '{}',
            actualizado_en DATETIME DEFAULT (datetime('now', '-4 hours'))
        );

        CREATE TABLE IF NOT EXISTS pagos_detectados (
            id TEXT PRIMARY KEY,
            company_id TEXT NOT NULL,
            branch_id TEXT DEFAULT 'SUC-01',
            proveedor TEXT NOT NULL,
            canal TEXT NOT NULL,
            moneda TEXT NOT NULL,
            monto REAL NOT NULL,
            referencia TEXT NOT NULL,
            referencia_ultimos6 TEXT NOT NULL,
            referencia_ultimos4 TEXT NOT NULL,
            banco_emisor TEXT DEFAULT '',
            telefono_emisor TEXT DEFAULT '',
            cedula_emisor TEXT DEFAULT '',
            pagador_nombre TEXT DEFAULT '',
            remitente_origen TEXT DEFAULT '',
            dedup_hash TEXT NOT NULL,
            estado TEXT NOT NULL DEFAULT 'DISPONIBLE',
            factura_id TEXT DEFAULT NULL,
            numero_factura TEXT DEFAULT NULL,
            venta_id TEXT DEFAULT NULL,
            consumido_por TEXT DEFAULT NULL,
            consumido_en DATETIME DEFAULT NULL,
            raw_payload TEXT DEFAULT '',
            fecha_tx DATETIME NOT NULL,
            creado_en DATETIME NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_pagos_dedup
            ON pagos_detectados(company_id, dedup_hash);

        CREATE INDEX IF NOT EXISTS idx_pagos_lookup
            ON pagos_detectados(company_id, estado, proveedor, referencia_ultimos4);

        CREATE INDEX IF NOT EXISTS idx_pagos_fecha
            ON pagos_detectados(company_id, fecha_tx DESC);

        CREATE TABLE IF NOT EXISTS pagos_referencias_usadas (
            id TEXT PRIMARY KEY,
            company_id TEXT NOT NULL,
            proveedor TEXT NOT NULL,
            referencia_norm TEXT NOT NULL,
            monto REAL NOT NULL,
            fecha_dia TEXT NOT NULL,
            pago_detectado_id TEXT DEFAULT NULL,
            venta_id TEXT DEFAULT NULL,
            numero_factura TEXT DEFAULT NULL,
            modo_validacion TEXT NOT NULL DEFAULT 'AUTOMATICO',
            usuario TEXT DEFAULT '',
            autorizado_por TEXT DEFAULT '',
            nota TEXT DEFAULT '',
            creado_en DATETIME NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_ref_antifraude
            ON pagos_referencias_usadas(company_id, proveedor, referencia_norm, fecha_dia);

        CREATE TABLE IF NOT EXISTS dispositivos_monitor (
            device_id TEXT PRIMARY KEY,
            company_id TEXT NOT NULL,
            branch_id TEXT DEFAULT 'SUC-01',
            nombre TEXT DEFAULT 'Android Monitor',
            app_version TEXT DEFAULT '',
            bateria_pct INTEGER DEFAULT -1,
            cargando INTEGER DEFAULT 0,
            red_tipo TEXT DEFAULT '',
            listener_push_activo INTEGER DEFAULT 1,
            listener_sms_activo INTEGER DEFAULT 1,
            ultimo_heartbeat INTEGER NOT NULL,
            ultimo_pago_recibido DATETIME DEFAULT NULL,
            ip_origen TEXT DEFAULT '',
            estado_actual TEXT DEFAULT 'ONLINE'
        );

        CREATE TABLE IF NOT EXISTS pagos_auditoria_raw (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id TEXT DEFAULT 'DEFAULT_COMPANY',
            canal TEXT DEFAULT '',
            remitente TEXT DEFAULT '',
            titulo TEXT DEFAULT '',
            cuerpo TEXT DEFAULT '',
            resultado TEXT NOT NULL,
            detalle TEXT DEFAULT '',
            creado_en DATETIME NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_auditoria_company_fecha
            ON pagos_auditoria_raw(company_id, id DESC);
    `);
}

// ============================================================================
// FÁBRICA PRINCIPAL DEL SERVICIO PUENTE DE PAGOS (TESTEABLE Y AISLADA)
// ============================================================================

function createPuentePagosApp(options = {}) {
    const appDataBase = process.env.APPDATA || os.tmpdir();
    const dbDir = options.dbDir || path.join(appDataBase, 'nexus-pos', 'data');
    if (options.dbPath !== ':memory:' && !fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
    }

    const dbPath = options.dbPath || process.env.NEXUS_PAGOS_DB_PATH || path.join(dbDir, 'nexus-pagos.db');
    const db = options.db || abrirBaseDatosSqlite(dbPath);
    inicializarEsquemaPagos(db);

    // Clave AES-256 para cifrar API Keys de Binance y tokens webhook en reposo
    const envPath = options.envPath || path.join(dbDir, '.env');
    let rawKey = options.encryptionKey || process.env.NEXUS_ENC_KEY;
    if (!rawKey && dbPath !== ':memory:') {
        rawKey = securityUtils.ensureRandomEnvSecret(envPath, 'NEXUS_ENC_KEY', 32, false);
    }
    const aesKey = securityUtils.deriveAesKey(rawKey || 'nexus-pagos-dev-fallback-key');
    const httpClient = options.httpClient || axios;
    const onEmitEvent = typeof options.onEmitEvent === 'function' ? options.onEmitEvent : null;

    // Estado en memoria por empresa (caché Binance, rate-limit tracker y clientes SSE)
    const binanceSyncCache = new Map();     // company_id -> { ts, uidWeight1m, result }
    const binanceTimeOffset = { offsetMs: 0, syncedAt: 0 };
    const sseClients = new Set();           // { res, company_id }

    function cifrar(valor) {
        if (!valor) return '';
        return securityUtils.encryptWithKey(String(valor), aesKey);
    }

    function descifrar(valorEnc) {
        if (!valorEnc) return '';
        const res = securityUtils.decryptWithKeys(String(valorEnc), [aesKey]);
        return res === 'ERROR_DESCIFRADO' ? '' : res;
    }

    function enmascararClave(raw) {
        if (!raw || raw.length < 8) return raw ? '****' : '';
        return `${raw.slice(0, 4)}••••••${raw.slice(-4)}`;
    }

    function emitirEventoTiempoReal(tipo, companyId, payload) {
        const evento = {
            tipo,
            company_id: companyId || 'DEFAULT_COMPANY',
            timestamp: Date.now(),
            payload
        };

        // 1. Notificar a proceso padre (main.js) si corre como proceso fork()
        if (typeof process.send === 'function') {
            try { process.send(evento); } catch (_) {}
        }
        if (onEmitEvent) {
            try { onEmitEvent(evento); } catch (_) {}
        }

        // 2. Broadcast SSE a todas las cajas (maestra e hijas en LAN) suscritas
        const dataStr = `event: ${tipo}\ndata: ${JSON.stringify(evento)}\n\n`;
        for (const client of sseClients) {
            if (!client.company_id || client.company_id === '*' || client.company_id === evento.company_id) {
                try {
                    client.res.write(dataStr);
                } catch (_) {
                    sseClients.delete(client);
                }
            }
        }
    }

    function registrarAuditoria({ company_id, canal, remitente, titulo, cuerpo, resultado, detalle }) {
        try {
            db.prepare(`
                INSERT INTO pagos_auditoria_raw (company_id, canal, remitente, titulo, cuerpo, resultado, detalle, creado_en)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                company_id || 'DEFAULT_COMPANY',
                String(canal || ''),
                String(remitente || '').slice(0, 120),
                String(titulo || '').slice(0, 200),
                String(cuerpo || '').slice(0, 800),
                String(resultado || 'INFO'),
                String(detalle || '').slice(0, 400),
                getCaracasTime()
            );
        } catch (_) {}
    }

    // ------------------------------------------------------------------------
    // GESTIÓN DE CONFIGURACIÓN POR EMPRESA (auto-inicializa token webhook)
    // ------------------------------------------------------------------------

    function asegurarConfigEmpresa(companyIdRaw) {
        const companyId = String(companyIdRaw || 'DEFAULT_COMPANY').trim() || 'DEFAULT_COMPANY';
        let row = db.prepare('SELECT * FROM pagos_config WHERE company_id = ?').get(companyId);
        if (!row) {
            const tokenPlano = crypto.randomBytes(24).toString('hex');
            const tokenHash = crypto.createHash('sha256').update(tokenPlano).digest('hex');
            const tokenEnc = cifrar(tokenPlano);
            db.prepare(`
                INSERT INTO pagos_config (
                    company_id, webhook_token_hash, webhook_token_enc,
                    binance_api_key_enc, binance_api_secret_enc, binance_habilitado,
                    tolerancia_monto_bs, tolerancia_monto_usd, ventana_minutos,
                    bancos_activos_json, codigos_sms_permitidos_json, actualizado_en
                ) VALUES (?, ?, ?, '', '', 0, 0.50, 0.05, 180, '["BDV","BANCAMIGA","PROVINCIAL"]', '{}', ?)
            `).run(companyId, tokenHash, tokenEnc, getCaracasTime());
            row = db.prepare('SELECT * FROM pagos_config WHERE company_id = ?').get(companyId);
        }
        return row;
    }

    function parseJsonSafe(str, fallback) {
        try { return JSON.parse(str); } catch (_) { return fallback; }
    }

    function obtenerConfigSegura(companyIdRaw) {
        const row = asegurarConfigEmpresa(companyIdRaw);
        const apiKey = descifrar(row.binance_api_key_enc);
        const apiSecret = descifrar(row.binance_api_secret_enc);
        const webhookToken = descifrar(row.webhook_token_enc);
        return {
            company_id: row.company_id,
            webhook_token: webhookToken,
            binance_habilitado: Boolean(row.binance_habilitado),
            binance_configurado: Boolean(apiKey && apiSecret),
            binance_api_key_masked: enmascararClave(apiKey),
            tolerancia_monto_bs: Number(row.tolerancia_monto_bs ?? 0.50),
            tolerancia_monto_usd: Number(row.tolerancia_monto_usd ?? 0.05),
            ventana_minutos: Number(row.ventana_minutos ?? 180),
            bancos_activos: parseJsonSafe(row.bancos_activos_json, ['BDV', 'BANCAMIGA', 'PROVINCIAL']),
            codigos_sms_permitidos: parseJsonSafe(row.codigos_sms_permitidos_json, {}),
            actualizado_en: row.actualizado_en
        };
    }

    function validarTokenWebhook(tokenRecibido, companyIdOpcional = null) {
        const clean = String(tokenRecibido || '').trim();
        if (!clean || clean.length < 16) return { ok: false, company_id: null };

        const hashRecibido = crypto.createHash('sha256').update(clean).digest('hex');

        if (companyIdOpcional) {
            const row = db.prepare('SELECT company_id, webhook_token_hash FROM pagos_config WHERE company_id = ?').get(companyIdOpcional);
            if (!row) return { ok: false, company_id: null };
            const ok = securityUtils.timingSafeEqualStr(hashRecibido, row.webhook_token_hash);
            return { ok, company_id: ok ? row.company_id : null };
        }

        const rows = db.prepare('SELECT company_id, webhook_token_hash FROM pagos_config').all();
        for (const r of rows) {
            if (securityUtils.timingSafeEqualStr(hashRecibido, r.webhook_token_hash)) {
                return { ok: true, company_id: r.company_id };
            }
        }
        return { ok: false, company_id: null };
    }

    // ------------------------------------------------------------------------
    // INSERCIÓN UNIFICADA + DEDUPLICACIÓN INTELIGENTE PUSH + SMS + BINANCE
    // ------------------------------------------------------------------------

    function registrarPagoDetectado(companyId, branchId, pago, rawPayload = '') {
        const cid = String(companyId || 'DEFAULT_COMPANY').trim();
        const bid = String(branchId || 'SUC-01').trim();
        const dedupHash = calcularDedupHash({
            proveedor: pago.proveedor,
            moneda: pago.moneda,
            monto: pago.monto,
            referencia: pago.referencia,
            fechaTx: pago.fecha_tx
        });

        // 1. Verificar duplicado exacto por dedup_hash o por coincidencia cercana (Push + SMS en 15 min)
        let existente = db.prepare('SELECT * FROM pagos_detectados WHERE company_id = ? AND dedup_hash = ?').get(cid, dedupHash);

        if (!existente && !String(pago.proveedor).startsWith('BINANCE')) {
            // Búsqueda cruzada para atrapar casos de borde en cambio de bloque de 20 min
            existente = db.prepare(`
                SELECT * FROM pagos_detectados
                WHERE company_id = ?
                  AND proveedor = ?
                  AND moneda = ?
                  AND ABS(monto - ?) <= 0.01
                  AND referencia_ultimos4 = ?
                  AND creado_en >= datetime('now', '-4 hours', '-15 minutes')
                ORDER BY creado_en DESC
                LIMIT 1
            `).get(cid, pago.proveedor, pago.moneda, pago.monto, pago.referencia_ultimos4);
        }

        if (existente) {
            // Enriquecer el registro existente si el segundo canal trajo más dígitos o datos del pagador
            const canalNuevo = existente.canal.includes(pago.canal) ? existente.canal : `${existente.canal}+${pago.canal}`;
            const refMejor = String(pago.referencia).length > String(existente.referencia).length ? pago.referencia : existente.referencia;
            const ref6Mejor = extraerUltimosDigitos(refMejor, 6);
            const telMejor = existente.telefono_emisor || pago.telefono_emisor || '';
            const cedMejor = existente.cedula_emisor || pago.cedula_emisor || '';
            const bancoEmisorMejor = existente.banco_emisor || pago.banco_emisor || '';

            db.prepare(`
                UPDATE pagos_detectados
                SET canal = ?, referencia = ?, referencia_ultimos6 = ?,
                    telefono_emisor = ?, cedula_emisor = ?, banco_emisor = ?
                WHERE id = ?
            `).run(canalNuevo, refMejor, ref6Mejor, telMejor, cedMejor, bancoEmisorMejor, existente.id);

            const actualizado = db.prepare('SELECT * FROM pagos_detectados WHERE id = ?').get(existente.id);
            return { insertado: false, duplicado: true, pago: actualizado };
        }

        const id = `PAG-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const ahora = getCaracasTime();

        db.prepare(`
            INSERT INTO pagos_detectados (
                id, company_id, branch_id, proveedor, canal, moneda, monto,
                referencia, referencia_ultimos6, referencia_ultimos4,
                banco_emisor, telefono_emisor, cedula_emisor, pagador_nombre,
                remitente_origen, dedup_hash, estado, raw_payload, fecha_tx, creado_en
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DISPONIBLE', ?, ?, ?)
        `).run(
            id, cid, bid, pago.proveedor, pago.canal, pago.moneda, pago.monto,
            pago.referencia, pago.referencia_ultimos6, pago.referencia_ultimos4,
            pago.banco_emisor || '', pago.telefono_emisor || '', pago.cedula_emisor || '',
            pago.pagador_nombre || '', pago.remitente_origen || '', dedupHash,
            typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload || {}),
            pago.fecha_tx || ahora, ahora
        );

        const nuevo = db.prepare('SELECT * FROM pagos_detectados WHERE id = ?').get(id);
        emitirEventoTiempoReal('pago-detectado', cid, nuevo);
        return { insertado: true, duplicado: false, pago: nuevo };
    }

    // ------------------------------------------------------------------------
    // CLIENTE BINANCE SAPI (CON CACHÉ DE 3S, TIME OFFSET Y RATE LIMIT GUARD)
    // ------------------------------------------------------------------------

    async function sincronizarRelojBinance() {
        const ahora = Date.now();
        if (binanceTimeOffset.syncedAt && (ahora - binanceTimeOffset.syncedAt) < 10 * 60 * 1000) {
            return binanceTimeOffset.offsetMs;
        }
        try {
            const resp = await httpClient.get(`${BINANCE_BASE_URL}/api/v3/time`, { timeout: 6000 });
            if (resp && resp.data && Number.isFinite(Number(resp.data.serverTime))) {
                binanceTimeOffset.offsetMs = Number(resp.data.serverTime) - Date.now();
                binanceTimeOffset.syncedAt = Date.now();
            }
        } catch (_) {}
        return binanceTimeOffset.offsetMs;
    }

    async function binanceSignedGet(endpointPath, paramsObj, apiKey, apiSecret, companyId) {
        await sincronizarRelojBinance();

        const ejecutar = async () => {
            const params = {
                ...paramsObj,
                recvWindow: 10000,
                timestamp: Date.now() + binanceTimeOffset.offsetMs
            };
            const qs = new URLSearchParams(
                Object.entries(params)
                    .filter(([, v]) => v !== undefined && v !== null && v !== '')
                    .map(([k, v]) => [k, String(v)])
            ).toString();
            const signature = generarFirmaBinance(qs, apiSecret);
            const url = `${BINANCE_BASE_URL}${endpointPath}?${qs}&signature=${signature}`;
            const resp = await httpClient.get(url, {
                timeout: 10000,
                headers: { 'X-MBX-APIKEY': apiKey }
            });

            const usedWeight = parseInt(resp.headers && (resp.headers['x-sapi-used-uid-weight-1m'] || resp.headers['X-SAPI-USED-UID-WEIGHT-1M']) || '0', 10) || 0;
            if (companyId) {
                const prev = binanceSyncCache.get(companyId) || {};
                binanceSyncCache.set(companyId, { ...prev, uidWeight1m: usedWeight });
            }
            return { data: resp.data, usedWeight };
        };

        try {
            return await ejecutar();
        } catch (err) {
            // Reintentar 1 vez si hubo desfase de reloj (-1021)
            const code = err && err.response && err.response.data && err.response.data.code;
            if (code === -1021) {
                binanceTimeOffset.syncedAt = 0;
                await sincronizarRelojBinance();
                return await ejecutar();
            }
            throw err;
        }
    }

    async function sincronizarBinanceEmpresa(companyIdRaw, opts = {}) {
        const cfgRow = asegurarConfigEmpresa(companyIdRaw);
        const cid = cfgRow.company_id;
        const apiKey = descifrar(cfgRow.binance_api_key_enc);
        const apiSecret = descifrar(cfgRow.binance_api_secret_enc);

        if (!apiKey || !apiSecret) {
            return { exito: false, configurado: false, error: 'Credenciales de Binance Read-Only no configuradas.' };
        }

        const cache = binanceSyncCache.get(cid);
        const ahora = Date.now();
        const forzar = Boolean(opts.forzar);

        // Protección anti-429: si el peso UID se acerca al techo de 180k/min, usar caché
        if (cache && cache.uidWeight1m >= BINANCE_UID_WEIGHT_SOFT_CAP && (ahora - cache.ts) < 15000) {
            return {
                exito: true,
                desde_cache: true,
                throttled: true,
                uid_weight_1m: cache.uidWeight1m,
                nuevos: 0,
                total_consultados: 0
            };
        }

        // Caché compartido de 3 segundos (múltiples cajas verificando al mismo tiempo)
        if (!forzar && cache && cache.result && (ahora - cache.ts) < BINANCE_CACHE_TTL_MS) {
            return { ...cache.result, desde_cache: true };
        }

        const ventanaMin = Number(opts.ventana_minutos || cfgRow.ventana_minutos || 180);
        const startTime = Date.now() - (ventanaMin * 60 * 1000);
        const incluirOnChain = Boolean(opts.incluirOnChain);
        const branchId = opts.branch_id || 'SUC-01';

        let nuevos = 0;
        let totalConsultados = 0;
        let uidWeight1m = 0;
        const erroresParciales = [];

        // 1. Binance Pay (pagos sin comisión por ID, correo, teléfono o QR)
        try {
            const payResp = await binanceSignedGet('/sapi/v1/pay/transactions', { startTime, limit: 50 }, apiKey, apiSecret, cid);
            uidWeight1m = Math.max(uidWeight1m, payResp.usedWeight || 0);
            const listaPay = (payResp.data && Array.isArray(payResp.data.data)) ? payResp.data.data : [];
            totalConsultados += listaPay.length;

            for (const tx of listaPay) {
                const norm = normalizarTransaccionBinancePay(tx);
                if (!norm) continue;
                const r = registrarPagoDetectado(cid, branchId, norm, norm.raw_payload);
                if (r.insertado) nuevos++;
            }
        } catch (errPay) {
            const msg = (errPay.response && errPay.response.data && errPay.response.data.msg) || errPay.message;
            erroresParciales.push(`BinancePay: ${msg}`);
        }

        // 2. Depósitos On-Chain (opcional: USDT TRC20 / BEP20)
        if (incluirOnChain) {
            try {
                const depResp = await binanceSignedGet('/sapi/v1/capital/deposit/hisrec', { startTime, status: 1, limit: 50 }, apiKey, apiSecret, cid);
                uidWeight1m = Math.max(uidWeight1m, depResp.usedWeight || 0);
                const listaDep = Array.isArray(depResp.data) ? depResp.data : [];
                totalConsultados += listaDep.length;

                for (const dep of listaDep) {
                    const norm = normalizarDepositoBinance(dep);
                    if (!norm) continue;
                    const r = registrarPagoDetectado(cid, branchId, norm, norm.raw_payload);
                    if (r.insertado) nuevos++;
                }
            } catch (errDep) {
                const msg = (errDep.response && errDep.response.data && errDep.response.data.msg) || errDep.message;
                erroresParciales.push(`BinanceOnChain: ${msg}`);
            }
        }

        const result = {
            exito: erroresParciales.length === 0 || totalConsultados > 0,
            desde_cache: false,
            nuevos,
            total_consultados: totalConsultados,
            uid_weight_1m: uidWeight1m,
            errores: erroresParciales
        };

        binanceSyncCache.set(cid, { ts: Date.now(), uidWeight1m, result });
        return result;
    }

    // ------------------------------------------------------------------------
    // MOTOR DE VERIFICACIÓN, CONSUMO ATÓMICO Y CANDADO ANTI-FRAUDE
    // ------------------------------------------------------------------------

    function obtenerEstadoMonitores(companyIdRaw) {
        const cid = String(companyIdRaw || 'DEFAULT_COMPANY').trim();
        const rows = db.prepare('SELECT * FROM dispositivos_monitor WHERE company_id = ? ORDER BY ultimo_heartbeat DESC').all(cid);
        const ahora = Date.now();

        const dispositivos = rows.map(d => {
            const edadMs = Math.max(0, ahora - Number(d.ultimo_heartbeat || 0));
            let estado = 'OFFLINE';
            if (edadMs <= HEARTBEAT_ONLINE_MS) estado = 'ONLINE';
            else if (edadMs <= HEARTBEAT_DEGRADED_MS) estado = 'DEGRADADO';
            return {
                ...d,
                cargando: Boolean(d.cargando),
                listener_push_activo: Boolean(d.listener_push_activo),
                listener_sms_activo: Boolean(d.listener_sms_activo),
                segundos_sin_latido: Math.round(edadMs / 1000),
                estado
            };
        });

        const hayOnline = dispositivos.some(d => d.estado === 'ONLINE');
        const hayDegradado = dispositivos.some(d => d.estado === 'DEGRADADO');
        const estadoGlobal = hayOnline ? 'ONLINE' : (hayDegradado ? 'DEGRADADO' : 'OFFLINE');

        return { estado: estadoGlobal, dispositivos };
    }

    function verificarReferenciaYaUsada(companyId, proveedor, referencia, fechaDia = null) {
        const cid = String(companyId || 'DEFAULT_COMPANY').trim();
        const dia = fechaDia || getCaracasDateOnly();
        const refNorm = normalizarReferencia(referencia);
        const ref6 = extraerUltimosDigitos(referencia, 6);
        const ref4 = extraerUltimosDigitos(referencia, 4);
        if (!refNorm || refNorm.length < 4) return null;

        const filtroProv = proveedor && proveedor !== 'CUALQUIERA_BS' && proveedor !== 'BINANCE'
            ? 'AND proveedor = ?'
            : '';
        const params = [cid, dia];
        if (filtroProv) params.push(proveedor);

        const usadas = db.prepare(`
            SELECT * FROM pagos_referencias_usadas
            WHERE company_id = ? AND fecha_dia = ? ${filtroProv}
        `).all(...params);

        for (const u of usadas) {
            const uNorm = normalizarReferencia(u.referencia_norm);
            const u6 = extraerUltimosDigitos(uNorm, 6);
            const u4 = extraerUltimosDigitos(uNorm, 4);
            if (uNorm === refNorm || (ref6.length >= 6 && u6 === ref6) || (refNorm.length === 4 && u4 === ref4)) {
                return u;
            }
        }
        return null;
    }

    async function verificarPago(params = {}) {
        const cfgRow = asegurarConfigEmpresa(params.company_id);
        const cid = cfgRow.company_id;
        const proveedorRaw = String(params.proveedor || 'CUALQUIERA_BS').trim().toUpperCase();
        const referenciaInput = String(params.referencia || '').trim();
        const montoEsperado = parsearMontoVenezolano(params.monto);
        const moneda = String(params.moneda || (proveedorRaw.startsWith('BINANCE') ? 'USDT' : 'BS')).trim().toUpperCase();

        // 1. Si es Binance, consultar API oficial bajo demanda antes de buscar en bandeja
        let syncBinanceInfo = null;
        if (proveedorRaw.startsWith('BINANCE')) {
            syncBinanceInfo = await sincronizarBinanceEmpresa(cid, {
                forzar: Boolean(params.forzarConsultaBinance),
                incluirOnChain: Boolean(params.incluirOnChain || proveedorRaw === 'BINANCE_ONCHAIN'),
                branch_id: params.branch_id
            });
        }

        // 2. Validar candado anti-reutilización (si el cajero dio una referencia)
        if (referenciaInput && referenciaInput.length >= 4) {
            const prevUsada = verificarReferenciaYaUsada(cid, proveedorRaw, referenciaInput);
            if (prevUsada) {
                return {
                    exito: true,
                    encontrado: false,
                    duplicado: true,
                    factura_previa: prevUsada.numero_factura || prevUsada.venta_id || 'N/A',
                    uso_previo: prevUsada,
                    mensaje: `ALERTA ANTI-FRAUDE: La referencia ${referenciaInput} ya fue utilizada hoy en factura ${prevUsada.numero_factura || prevUsada.venta_id || 'registrada'}.`,
                    estado_monitor: obtenerEstadoMonitores(cid)
                };
            }
        }

        const ventanaMin = Number(params.ventana_minutos || cfgRow.ventana_minutos || 180);
        const tolDefault = moneda === 'BS'
            ? Number(cfgRow.tolerancia_monto_bs ?? 0.50)
            : Number(cfgRow.tolerancia_monto_usd ?? 0.05);
        const tolerancia = params.tolerancia !== undefined ? Math.max(0, Number(params.tolerancia)) : tolDefault;

        // 3. Consultar pagos disponibles en ventana de tiempo
        let whereProv = '';
        const sqlParams = [cid, `-${ventanaMin} minutes`];

        if (proveedorRaw === 'BINANCE') {
            whereProv = `AND proveedor IN ('BINANCE_PAY', 'BINANCE_ONCHAIN')`;
        } else if (proveedorRaw === 'CUALQUIERA_BS') {
            whereProv = `AND moneda = 'BS'`;
        } else {
            whereProv = `AND proveedor = ?`;
            sqlParams.push(proveedorRaw);
        }

        const disponibles = db.prepare(`
            SELECT * FROM pagos_detectados
            WHERE company_id = ?
              AND estado = 'DISPONIBLE'
              AND creado_en >= datetime('now', '-4 hours', ?)
              ${whereProv}
            ORDER BY fecha_tx DESC, creado_en DESC
            LIMIT 100
        `).all(...sqlParams);

        const refNorm = normalizarReferencia(referenciaInput);
        const refDigitos = normalizarSoloDigitos(referenciaInput);
        const ref4 = extraerUltimosDigitos(referenciaInput, 4);

        const coincidencias = [];

        for (const p of disponibles) {
            let refMatchScore = 0;
            if (refNorm) {
                const pRefNorm = normalizarReferencia(p.referencia);
                if (pRefNorm === refNorm) {
                    refMatchScore = 100;
                } else if (refNorm.length >= 6 && (pRefNorm.endsWith(refNorm) || refNorm.endsWith(pRefNorm))) {
                    refMatchScore = 90;
                } else if (refDigitos.length >= 4 && (p.referencia_ultimos6.endsWith(refDigitos) || p.referencia_ultimos4 === ref4)) {
                    refMatchScore = 80;
                } else {
                    continue; // No coincide referencia
                }
            }

            let diffMonto = 0;
            if (montoEsperado !== null) {
                diffMonto = Math.round((Number(p.monto) - montoEsperado) * 10000) / 10000;
                if (Math.abs(diffMonto) > tolerancia) {
                    continue; // Monto fuera de tolerancia
                }
            }

            // En Binance Pay a veces la cajera busca solo por monto exacto reciente si aún no tiene el Order ID
            if (!refNorm && montoEsperado === null) continue;

            const exactMontoBonus = Math.abs(diffMonto) < 0.005 ? 20 : 0;
            coincidencias.push({
                ...p,
                diferencia_monto: diffMonto,
                monto_exacto: Math.abs(diffMonto) < 0.005,
                puntaje: refMatchScore + exactMontoBonus
            });
        }

        coincidencias.sort((a, b) => b.puntaje - a.puntaje);

        const monitor = obtenerEstadoMonitores(cid);
        if (coincidencias.length > 0) {
            return {
                exito: true,
                encontrado: true,
                duplicado: false,
                coincidencia: coincidencias[0],
                candidatos: coincidencias.slice(0, 5),
                sync_binance: syncBinanceInfo,
                estado_monitor: monitor
            };
        }

        return {
            exito: true,
            encontrado: false,
            duplicado: false,
            coincidencia: null,
            candidatos: [],
            sync_binance: syncBinanceInfo,
            estado_monitor: monitor,
            mensaje: proveedorRaw.startsWith('BINANCE')
                ? 'Pago aún no reflejado en Binance.'
                : (monitor.estado === 'OFFLINE'
                    ? 'No encontrado. Atención: el teléfono Monitor Android está DESCONECTADO.'
                    : 'Pago aún no recibido en el monitor bancario.')
        };
    }

    const consumirPagoTx = db.transaction((params) => {
        const cid = String(params.company_id || 'DEFAULT_COMPANY').trim();
        const pagoId = String(params.pago_id || '').trim();
        if (!pagoId) {
            throw new Error('pago_id es obligatorio para consumir un pago verificado.');
        }

        const pago = db.prepare('SELECT * FROM pagos_detectados WHERE id = ? AND company_id = ?').get(pagoId, cid);
        if (!pago) {
            return { exito: false, codigo: 'NO_ENCONTRADO', error: 'El pago indicado no existe en la bandeja.' };
        }
        if (pago.estado !== 'DISPONIBLE') {
            return {
                exito: false,
                codigo: 'YA_CONSUMIDO',
                error: `Este pago ya fue consumido (${pago.numero_factura || pago.venta_id || pago.estado}).`,
                pago
            };
        }

        const fechaDia = getCaracasDateOnly(pago.fecha_tx);
        const refNorm = normalizarReferencia(pago.referencia);
        const ahora = getCaracasTime();
        const ventaId = params.venta_id || null;
        const nroFactura = params.numero_factura || 'S/N';
        const usuario = params.usuario || 'CAJERA';

        // 1. Marcar como CONSUMIDO condicionalmente (atómico)
        const upd = db.prepare(`
            UPDATE pagos_detectados
            SET estado = 'CONSUMIDO',
                venta_id = ?,
                factura_id = ?,
                numero_factura = ?,
                consumido_por = ?,
                consumido_en = ?
            WHERE id = ? AND company_id = ? AND estado = 'DISPONIBLE'
        `).run(ventaId, params.factura_id || ventaId, nroFactura, usuario, ahora, pagoId, cid);

        if (upd.changes !== 1) {
            return { exito: false, codigo: 'CONCURRENCIA', error: 'El pago fue tomado simultáneamente por otra caja.' };
        }

        // 2. Insertar candado anti-reutilización
        const lockId = `LOCK-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        try {
            db.prepare(`
                INSERT INTO pagos_referencias_usadas (
                    id, company_id, proveedor, referencia_norm, monto, fecha_dia,
                    pago_detectado_id, venta_id, numero_factura, modo_validacion,
                    usuario, autorizado_por, nota, creado_en
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AUTOMATICO', ?, '', ?, ?)
            `).run(
                lockId, cid, pago.proveedor, refNorm, pago.monto, fechaDia,
                pagoId, ventaId, nroFactura, usuario, params.nota || '', ahora
            );
        } catch (errUnique) {
            throw new Error(`La referencia ${pago.referencia} ya posee un bloqueo activo hoy (${errUnique.message}).`);
        }

        const pagoActualizado = db.prepare('SELECT * FROM pagos_detectados WHERE id = ?').get(pagoId);
        return { exito: true, pago: pagoActualizado };
    });

    const aprobarManualTx = db.transaction((params) => {
        const cid = String(params.company_id || 'DEFAULT_COMPANY').trim();
        const proveedor = String(params.proveedor || '').trim().toUpperCase();
        const referencia = String(params.referencia || '').trim();
        const monto = parsearMontoVenezolano(params.monto);
        const autorizadoPor = String(params.autorizado_por || '').trim();

        if (!proveedor || !referencia || referencia.length < 4 || monto === null) {
            return { exito: false, codigo: 'DATOS_INCOMPLETOS', error: 'Proveedor, referencia (mín. 4 dígitos) y monto son obligatorios.' };
        }
        if (!autorizadoPor) {
            return { exito: false, codigo: 'REQUIERE_SUPERVISOR', error: 'La aprobación manual (Plan B) requiere identificación del supervisor que autoriza.' };
        }

        const fechaDia = getCaracasDateOnly();
        const yaUsada = verificarReferenciaYaUsada(cid, proveedor, referencia, fechaDia);
        if (yaUsada) {
            return {
                exito: false,
                codigo: 'REFERENCIA_DUPLICADA',
                error: `BLOQUEO ANTI-FRAUDE: La referencia ${referencia} ya fue usada hoy en ${yaUsada.numero_factura || yaUsada.venta_id}.`,
                uso_previo: yaUsada
            };
        }

        const ahora = getCaracasTime();
        const lockId = `MAN-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const refNorm = normalizarReferencia(referencia);

        db.prepare(`
            INSERT INTO pagos_referencias_usadas (
                id, company_id, proveedor, referencia_norm, monto, fecha_dia,
                pago_detectado_id, venta_id, numero_factura, modo_validacion,
                usuario, autorizado_por, nota, creado_en
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 'MANUAL_SUPERVISOR', ?, ?, ?, ?)
        `).run(
            lockId, cid, proveedor, refNorm, monto, fechaDia,
            params.venta_id || null, params.numero_factura || 'S/N',
            params.usuario || 'CAJERA', autorizadoPor,
            params.nota || 'Aprobado manualmente por falla temporal de notificación (Plan B)',
            ahora
        );

        registrarAuditoria({
            company_id: cid,
            canal: 'MANUAL',
            remitente: autorizadoPor,
            titulo: `Aprobación manual ${proveedor}`,
            cuerpo: `Ref: ${referencia} | Monto: ${monto} | Factura: ${params.numero_factura || 'S/N'}`,
            resultado: 'APROBADO_MANUAL_SUPERVISOR',
            detalle: params.nota || ''
        });

        const registro = db.prepare('SELECT * FROM pagos_referencias_usadas WHERE id = ?').get(lockId);
        return { exito: true, estado_conciliacion: 'PENDIENTE_CONCILIACION', registro };
    });

    const liberarPagoTx = db.transaction((params) => {
        const cid = String(params.company_id || 'DEFAULT_COMPANY').trim();
        const pagoId = String(params.pago_id || '').trim();
        const motivo = String(params.motivo || 'Liberación de factura anulada/cancelada');

        if (!pagoId) {
            return { exito: false, error: 'pago_id es obligatorio.' };
        }

        const pago = db.prepare('SELECT * FROM pagos_detectados WHERE id = ? AND company_id = ?').get(pagoId, cid);
        if (!pago) {
            return { exito: false, error: 'Pago no encontrado.' };
        }

        db.prepare(`
            UPDATE pagos_detectados
            SET estado = 'DISPONIBLE', venta_id = NULL, factura_id = NULL,
                numero_factura = NULL, consumido_por = NULL, consumido_en = NULL
            WHERE id = ? AND company_id = ?
        `).run(pagoId, cid);

        db.prepare('DELETE FROM pagos_referencias_usadas WHERE pago_detectado_id = ? AND company_id = ?').run(pagoId, cid);

        registrarAuditoria({
            company_id: cid,
            canal: pago.canal,
            remitente: params.usuario || 'SISTEMA',
            titulo: `Pago liberado ${pago.proveedor}`,
            cuerpo: `ID: ${pagoId} | Ref: ${pago.referencia} | Monto: ${pago.monto}`,
            resultado: 'LIBERADO',
            detalle: motivo
        });

        return { exito: true, pago: db.prepare('SELECT * FROM pagos_detectados WHERE id = ?').get(pagoId) };
    });

    // ------------------------------------------------------------------------
    // PROCESADOR DE WEBHOOKS ENTRANTES (SINGLE O LOTE OFFLINE)
    // ------------------------------------------------------------------------

    function procesarNotificacionEntrante(companyId, branchId, item, cfgRow) {
        const customSms = parseJsonSafe(cfgRow.codigos_sms_permitidos_json, {});
        const parsed = parsearNotificacionBancaria(item, { codigosSmsPermitidos: customSms });

        if (!parsed.ok) {
            registrarAuditoria({
                company_id: companyId,
                canal: item.canal || 'PUSH',
                remitente: item.remitente || item.packageName || item.sender || '',
                titulo: item.titulo || item.title || '',
                cuerpo: item.cuerpo || item.texto || item.body || '',
                resultado: parsed.codigo,
                detalle: parsed.motivo
            });
            return { procesado: false, resultado: parsed.codigo, motivo: parsed.motivo };
        }

        // Verificar si el banco está habilitado para esta empresa
        const bancosActivos = parseJsonSafe(cfgRow.bancos_activos_json, ['BDV', 'BANCAMIGA', 'PROVINCIAL']);
        if (Array.isArray(bancosActivos) && bancosActivos.length > 0 && !bancosActivos.includes(parsed.pago.proveedor)) {
            registrarAuditoria({
                company_id: companyId,
                canal: parsed.pago.canal,
                remitente: parsed.pago.remitente_origen,
                titulo: item.titulo || item.title || '',
                cuerpo: item.cuerpo || item.texto || item.body || '',
                resultado: 'BANCO_INACTIVO',
                detalle: `Banco ${parsed.pago.proveedor} desactivado en configuración.`
            });
            return { procesado: false, resultado: 'BANCO_INACTIVO', motivo: `Banco ${parsed.pago.proveedor} no activo.` };
        }

        const reg = registrarPagoDetectado(companyId, branchId || item.branch_id || 'SUC-01', parsed.pago, item);

        // Actualizar timestamp de último pago recibido en el dispositivo monitor si vino device_id
        if (item.device_id) {
            try {
                db.prepare('UPDATE dispositivos_monitor SET ultimo_pago_recibido = ? WHERE device_id = ?')
                    .run(getCaracasTime(), String(item.device_id));
            } catch (_) {}
        }

        registrarAuditoria({
            company_id: companyId,
            canal: parsed.pago.canal,
            remitente: parsed.pago.remitente_origen,
            titulo: item.titulo || item.title || '',
            cuerpo: item.cuerpo || item.texto || item.body || '',
            resultado: reg.duplicado ? 'DUPLICADO_ENRIQUECIDO' : 'ACEPTADO',
            detalle: `${parsed.pago.proveedor} | Bs ${parsed.pago.monto} | Ref ${parsed.pago.referencia}`
        });

        return {
            procesado: true,
            resultado: reg.duplicado ? 'DUPLICADO_ENRIQUECIDO' : 'ACEPTADO',
            duplicado: reg.duplicado,
            pago: reg.pago
        };
    }

    // ========================================================================
    // SERVIDOR EXPRESS DEDICADO DEL PUENTE DE PAGOS
    // ========================================================================

    const app = express();
    app.use(cors());
    app.use(express.json({ limit: '1mb' }));
    app.use((req, res, next) => {
        const inicioMs = Date.now();
        res.on('finish', () => {
            const st = res.statusCode || 200;
            if (st >= 500 || (st === 404 && String(req.originalUrl || '').startsWith('/api/'))) {
                const dur = Date.now() - inicioMs;
                const rutaHttp = `${req.method} ${req.originalUrl}`;
                reportarErrorAlPadre('ERROR', 'HTTP', `HTTP ${st} ${rutaHttp} (${dur} ms)`, {
                    statusCode: st,
                    rutaHttp,
                    duracionMs: dur
                });
            }
        });
        next();
    });

    // 1. Health check y diagnóstico
    app.get('/api/pagos/health', (req, res) => {
        const companyId = req.query.company_id || 'DEFAULT_COMPANY';
        res.json({
            exito: true,
            servicio: 'NEXUS-PUENTE-PAGOS',
            version: '1.0.0',
            hora_caracas: getCaracasTime(),
            ips_lan: getLocalLanIps(),
            puerto: options.port || DEFAULT_PORT,
            bancos_soportados: Object.keys(BANCOS_SOPORTADOS),
            monitor: obtenerEstadoMonitores(companyId)
        });
    });

    // 2. Configuración por empresa
    app.get('/api/pagos/config', (req, res) => {
        try {
            const cfg = obtenerConfigSegura(req.query.company_id);
            res.json({ exito: true, config: cfg, ips_lan: getLocalLanIps(), puerto: options.port || DEFAULT_PORT });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.post('/api/pagos/config', (req, res) => {
        try {
            const body = req.body || {};
            const row = asegurarConfigEmpresa(body.company_id);
            const cid = row.company_id;

            let apiKeyEnc = row.binance_api_key_enc;
            let apiSecretEnc = row.binance_api_secret_enc;
            if (typeof body.binance_api_key === 'string' && body.binance_api_key.trim()) {
                apiKeyEnc = cifrar(body.binance_api_key.trim());
            }
            if (typeof body.binance_api_secret === 'string' && body.binance_api_secret.trim()) {
                apiSecretEnc = cifrar(body.binance_api_secret.trim());
            }
            if (body.limpiar_binance === true) {
                apiKeyEnc = '';
                apiSecretEnc = '';
            }

            const binanceHab = body.binance_habilitado !== undefined
                ? (body.binance_habilitado ? 1 : 0)
                : (apiKeyEnc && apiSecretEnc ? 1 : row.binance_habilitado);
            const tolBs = body.tolerancia_monto_bs !== undefined ? Math.max(0, Number(body.tolerancia_monto_bs)) : row.tolerancia_monto_bs;
            const tolUsd = body.tolerancia_monto_usd !== undefined ? Math.max(0, Number(body.tolerancia_monto_usd)) : row.tolerancia_monto_usd;
            const ventana = body.ventana_minutos !== undefined ? Math.max(5, Math.min(1440, Number(body.ventana_minutos))) : row.ventana_minutos;
            const bancosJson = Array.isArray(body.bancos_activos)
                ? JSON.stringify(body.bancos_activos.map(b => String(b).toUpperCase()))
                : row.bancos_activos_json;
            const smsJson = (body.codigos_sms_permitidos && typeof body.codigos_sms_permitidos === 'object')
                ? JSON.stringify(body.codigos_sms_permitidos)
                : row.codigos_sms_permitidos_json;

            db.prepare(`
                UPDATE pagos_config
                SET binance_api_key_enc = ?, binance_api_secret_enc = ?, binance_habilitado = ?,
                    tolerancia_monto_bs = ?, tolerancia_monto_usd = ?, ventana_minutos = ?,
                    bancos_activos_json = ?, codigos_sms_permitidos_json = ?, actualizado_en = ?
                WHERE company_id = ?
            `).run(apiKeyEnc, apiSecretEnc, binanceHab, tolBs, tolUsd, ventana, bancosJson, smsJson, getCaracasTime(), cid);

            binanceSyncCache.delete(cid);
            res.json({ exito: true, config: obtenerConfigSegura(cid) });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.post('/api/pagos/config/rotar-token', (req, res) => {
        try {
            const cid = asegurarConfigEmpresa(req.body && req.body.company_id).company_id;
            const nuevoToken = crypto.randomBytes(24).toString('hex');
            const nuevoHash = crypto.createHash('sha256').update(nuevoToken).digest('hex');
            const nuevoEnc = cifrar(nuevoToken);

            db.prepare('UPDATE pagos_config SET webhook_token_hash = ?, webhook_token_enc = ?, actualizado_en = ? WHERE company_id = ?')
                .run(nuevoHash, nuevoEnc, getCaracasTime(), cid);

            res.json({ exito: true, company_id: cid, webhook_token: nuevoToken });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    // 3. Binance: Probar credenciales y Sincronizar bajo demanda
    app.post('/api/pagos/binance/probar', async (req, res) => {
        try {
            const body = req.body || {};
            const row = asegurarConfigEmpresa(body.company_id);
            const apiKey = (body.binance_api_key && body.binance_api_key.trim()) || descifrar(row.binance_api_key_enc);
            const apiSecret = (body.binance_api_secret && body.binance_api_secret.trim()) || descifrar(row.binance_api_secret_enc);

            if (!apiKey || !apiSecret) {
                return res.status(400).json({ exito: false, error: 'Ingresa API Key y API Secret de Binance (Solo Lectura).' });
            }

            const resp = await binanceSignedGet('/sapi/v1/pay/transactions', { limit: 5 }, apiKey, apiSecret, row.company_id);
            const lista = (resp.data && Array.isArray(resp.data.data)) ? resp.data.data : [];
            res.json({
                exito: true,
                mensaje: 'Conexión exitosa con Binance Pay (Read-Only).',
                transacciones_recientes: lista.length,
                uid_weight_1m: resp.usedWeight || 0
            });
        } catch (err) {
            const msg = (err.response && err.response.data && err.response.data.msg) || err.message;
            res.status(400).json({ exito: false, error: `Error conectando con Binance: ${msg}` });
        }
    });

    app.post('/api/pagos/binance/sincronizar', async (req, res) => {
        try {
            const body = req.body || {};
            const r = await sincronizarBinanceEmpresa(body.company_id, {
                forzar: Boolean(body.forzar),
                incluirOnChain: Boolean(body.incluirOnChain),
                ventana_minutos: body.ventana_minutos,
                branch_id: body.branch_id
            });
            res.json(r);
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    // 4. Webhooks autenticados para la APK Android Monitor / MacroDroid
    app.post('/api/pagos/webhook/notificacion', (req, res) => {
        try {
            const token = req.headers['x-nexus-pagos-token'] || (req.body && req.body.token);
            const companyHint = req.headers['x-nexus-company-id'] || (req.body && req.body.company_id) || null;
            const auth = validarTokenWebhook(token, companyHint);
            if (!auth.ok) {
                registrarAuditoria({
                    company_id: companyHint || 'UNKNOWN',
                    canal: (req.body && req.body.canal) || 'WEBHOOK',
                    remitente: req.ip || '',
                    titulo: 'Webhook no autorizado',
                    cuerpo: '',
                    resultado: 'RECHAZADO_AUTH',
                    detalle: 'Token X-Nexus-Pagos-Token inválido o ausente'
                });
                return res.status(401).json({ exito: false, error: 'Token de webhook inválido.' });
            }

            const cfgRow = asegurarConfigEmpresa(auth.company_id);
            const branchId = (req.body && req.body.branch_id) || 'SUC-01';

            // Soporta 1 notificación o un lote (array `eventos`) para vaciar la cola offline del Android
            const eventos = Array.isArray(req.body && req.body.eventos)
                ? req.body.eventos
                : [req.body || {}];

            const resultados = eventos.map(ev => procesarNotificacionEntrante(auth.company_id, branchId, ev, cfgRow));
            const aceptados = resultados.filter(r => r.procesado).length;

            res.json({
                exito: true,
                total_recibidos: eventos.length,
                aceptados,
                resultados
            });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.post('/api/pagos/webhook/heartbeat', (req, res) => {
        try {
            const token = req.headers['x-nexus-pagos-token'] || (req.body && req.body.token);
            const companyHint = req.headers['x-nexus-company-id'] || (req.body && req.body.company_id) || null;
            const auth = validarTokenWebhook(token, companyHint);
            if (!auth.ok) {
                return res.status(401).json({ exito: false, error: 'Token de webhook inválido.' });
            }

            const body = req.body || {};
            const deviceId = String(body.device_id || `ANDROID-${auth.company_id}`).trim();
            const ahoraMs = Date.now();

            db.prepare(`
                INSERT INTO dispositivos_monitor (
                    device_id, company_id, branch_id, nombre, app_version,
                    bateria_pct, cargando, red_tipo, listener_push_activo, listener_sms_activo,
                    ultimo_heartbeat, ip_origen, estado_actual
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE')
                ON CONFLICT(device_id) DO UPDATE SET
                    company_id = excluded.company_id,
                    branch_id = excluded.branch_id,
                    nombre = excluded.nombre,
                    app_version = excluded.app_version,
                    bateria_pct = excluded.bateria_pct,
                    cargando = excluded.cargando,
                    red_tipo = excluded.red_tipo,
                    listener_push_activo = excluded.listener_push_activo,
                    listener_sms_activo = excluded.listener_sms_activo,
                    ultimo_heartbeat = excluded.ultimo_heartbeat,
                    ip_origen = excluded.ip_origen,
                    estado_actual = 'ONLINE'
            `).run(
                deviceId,
                auth.company_id,
                String(body.branch_id || 'SUC-01'),
                String(body.nombre || 'Android Monitor'),
                String(body.app_version || ''),
                Number.isFinite(Number(body.bateria_pct)) ? Number(body.bateria_pct) : -1,
                body.cargando ? 1 : 0,
                String(body.red_tipo || 'WIFI'),
                body.listener_push_activo === false ? 0 : 1,
                body.listener_sms_activo === false ? 0 : 1,
                ahoraMs,
                String(req.ip || '')
            );

            const monitor = obtenerEstadoMonitores(auth.company_id);
            emitirEventoTiempoReal('monitor-estado', auth.company_id, monitor);
            res.json({ exito: true, hora_servidor: getCaracasTime(), monitor });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    // Endpoint interno (solo para pruebas locales desde NEXUS POS antes de conectar APK)
    app.post('/api/pagos/simular', (req, res) => {
        try {
            const body = req.body || {};
            const cfgRow = asegurarConfigEmpresa(body.company_id);
            const resultado = procesarNotificacionEntrante(cfgRow.company_id, body.branch_id || 'SUC-01', body, cfgRow);
            res.json({ exito: true, ...resultado });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    // 5. Consultas de Caja: Verificar, Consumir, Plan B Manual, Liberar y Bandeja
    app.post('/api/pagos/verificar', async (req, res) => {
        try {
            const r = await verificarPago(req.body || {});
            res.json(r);
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.post('/api/pagos/consumir', (req, res) => {
        try {
            const r = consumirPagoTx(req.body || {});
            if (r.exito && r.pago) {
                emitirEventoTiempoReal('pago-consumido', r.pago.company_id, r.pago);
            }
            res.status(r.exito ? 200 : 409).json(r);
        } catch (err) {
            res.status(409).json({ exito: false, error: err.message });
        }
    });

    app.post('/api/pagos/aprobar-manual', (req, res) => {
        try {
            const r = aprobarManualTx(req.body || {});
            if (r.exito && r.registro) {
                emitirEventoTiempoReal('pago-manual', r.registro.company_id, r.registro);
            }
            res.status(r.exito ? 200 : 409).json(r);
        } catch (err) {
            res.status(409).json({ exito: false, error: err.message });
        }
    });

    app.post('/api/pagos/liberar', (req, res) => {
        try {
            const r = liberarPagoTx(req.body || {});
            if (r.exito && r.pago) {
                emitirEventoTiempoReal('pago-liberado', r.pago.company_id, r.pago);
            }
            res.status(r.exito ? 200 : 400).json(r);
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.get('/api/pagos/bandeja', (req, res) => {
        try {
            const cid = String(req.query.company_id || 'DEFAULT_COMPANY').trim();
            const estado = req.query.estado ? String(req.query.estado).toUpperCase() : null;
            const proveedor = req.query.proveedor ? String(req.query.proveedor).toUpperCase() : null;
            const limit = Math.max(1, Math.min(200, parseInt(String(req.query.limit || '50'), 10) || 50));

            const clauses = ['company_id = ?'];
            const sqlParams = [cid];
            if (estado && estado !== 'TODOS') {
                clauses.push('estado = ?');
                sqlParams.push(estado);
            }
            if (proveedor && proveedor !== 'TODOS') {
                clauses.push('proveedor = ?');
                sqlParams.push(proveedor);
            }
            sqlParams.push(limit);

            const pagos = db.prepare(`
                SELECT * FROM pagos_detectados
                WHERE ${clauses.join(' AND ')}
                ORDER BY fecha_tx DESC, creado_en DESC
                LIMIT ?
            `).all(...sqlParams);

            res.json({
                exito: true,
                pagos,
                monitor: obtenerEstadoMonitores(cid)
            });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.get('/api/pagos/monitor/estado', (req, res) => {
        try {
            const cid = String(req.query.company_id || 'DEFAULT_COMPANY').trim();
            res.json({ exito: true, ...obtenerEstadoMonitores(cid) });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    app.get('/api/pagos/auditoria', (req, res) => {
        try {
            const cid = String(req.query.company_id || 'DEFAULT_COMPANY').trim();
            const limit = Math.max(1, Math.min(200, parseInt(String(req.query.limit || '50'), 10) || 50));
            const logs = db.prepare(`
                SELECT * FROM pagos_auditoria_raw
                WHERE company_id = ?
                ORDER BY id DESC
                LIMIT ?
            `).all(cid, limit);
            res.json({ exito: true, logs });
        } catch (err) {
            res.status(500).json({ exito: false, error: err.message });
        }
    });

    // 6. Stream SSE en vivo para cajas en LAN (0 polling)
    app.get('/api/pagos/stream', (req, res) => {
        const companyId = String(req.query.company_id || '*').trim();
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders && res.flushHeaders();

        const client = { res, company_id: companyId };
        sseClients.add(client);
        res.write(`event: conectado\ndata: ${JSON.stringify({ ok: true, hora: getCaracasTime() })}\n\n`);

        const hb = setInterval(() => {
            try { res.write(':heartbeat\n\n'); } catch (_) {}
        }, 20000);

        req.on('close', () => {
            clearInterval(hb);
            sseClients.delete(client);
        });
    });

    app.use((err, req, res, next) => {
        const rutaHttp = `${req.method} ${req.originalUrl}`;
        reportarErrorAlPadre('ERROR', 'PAGOS', err || new Error(`Error Express en ${rutaHttp}`), {
            statusCode: 500,
            rutaHttp
        });
        if (res.headersSent) return next(err);
        res.status(500).json({ exito: false, error: err && err.message ? err.message : 'Error interno en Puente de Pagos' });
    });

    // Watchdog periódico: avisa si un Android Monitor pasó de ONLINE a OFFLINE
    let watchdogTimer = null;
    if (options.iniciarWatchdog !== false) {
        watchdogTimer = setInterval(() => {
            try {
                const ahora = Date.now();
                const vencidos = db.prepare(`
                    SELECT device_id, company_id FROM dispositivos_monitor
                    WHERE estado_actual != 'OFFLINE' AND (? - ultimo_heartbeat) > ?
                `).all(ahora, HEARTBEAT_DEGRADED_MS);

                for (const d of vencidos) {
                    db.prepare(`UPDATE dispositivos_monitor SET estado_actual = 'OFFLINE' WHERE device_id = ?`).run(d.device_id);
                    emitirEventoTiempoReal('monitor-estado', d.company_id, obtenerEstadoMonitores(d.company_id));
                }
            } catch (_) {}
        }, 30000);
        if (watchdogTimer.unref) watchdogTimer.unref();
    }

    function cerrar() {
        if (watchdogTimer) {
            clearInterval(watchdogTimer);
            watchdogTimer = null;
        }
        for (const c of sseClients) {
            try { c.res.end(); } catch (_) {}
        }
        sseClients.clear();
        try { db.close(); } catch (_) {}
    }

    return {
        app,
        db,
        cerrar,
        asegurarConfigEmpresa,
        obtenerConfigSegura,
        validarTokenWebhook,
        registrarPagoDetectado,
        sincronizarBinanceEmpresa,
        verificarPago,
        consumirPago: consumirPagoTx,
        aprobarManual: aprobarManualTx,
        liberarPago: liberarPagoTx,
        obtenerEstadoMonitores
    };
}

// ============================================================================
// ARRANQUE AUTÓNOMO (CUANDO ES FORKED DESDE main.js O EJECUTADO DIRECTAMENTE)
// ============================================================================

if (require.main === module) {
    const _origPagosConsoleError = console.error;
    console.error = function (...args) {
        _origPagosConsoleError.apply(console, args);
        try {
            const errObj = args.find(a => a instanceof Error) || null;
            const msg = args.map(a => (a instanceof Error ? (a.stack || a.message) : (typeof a === 'object' ? JSON.stringify(a) : String(a)))).join(' ');
            reportarErrorAlPadre('ERROR', 'PAGOS', errObj || msg);
        } catch (_) {}
    };
    process.on('uncaughtException', (err) => {
        reportarErrorAlPadre('FATAL', 'PAGOS', err);
        _origPagosConsoleError('❌ [FATAL PUENTE-PAGOS uncaughtException]', err);
    });
    process.on('unhandledRejection', (reason) => {
        const errObj = reason instanceof Error ? reason : new Error(String(reason));
        reportarErrorAlPadre('ERROR', 'PAGOS', errObj);
        _origPagosConsoleError('❌ [PUENTE-PAGOS unhandledRejection]', errObj);
    });

    const port = DEFAULT_PORT;
    const instancia = createPuentePagosApp({ port });

    const httpServer = instancia.app.listen(port, '0.0.0.0', () => {
        console.log(`💳 [PUENTE-PAGOS] Motor de verificación escuchando en http://0.0.0.0:${port}`);
        console.log(`💳 [PUENTE-PAGOS] IPs LAN disponibles: ${getLocalLanIps().join(', ') || '127.0.0.1'}`);
        if (typeof process.send === 'function') {
            try { process.send({ tipo: 'puente-pagos-listo', port }); } catch (_) {}
        }
    });

    httpServer.on('error', (err) => {
        console.error(`❌ [PUENTE-PAGOS] Error en servidor HTTP (puerto ${port}):`, err.message);
    });

    const shutdown = () => {
        console.log('🛑 [PUENTE-PAGOS] Cerrando motor de verificación...');
        try { httpServer.close(); } catch (_) {}
        instancia.cerrar();
        process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

module.exports = {
    DEFAULT_PORT,
    BANCOS_SOPORTADOS,
    createPuentePagosApp,
    getCaracasTime,
    getCaracasDateOnly,
    parsearMontoVenezolano,
    validarRemitenteSms,
    validarPaquetePush,
    extraerMontoDeTexto,
    extraerReferenciaDeTexto,
    extraerMetadatosPagador,
    parsearNotificacionBancaria,
    calcularDedupHash,
    generarFirmaBinance,
    normalizarTransaccionBinancePay,
    normalizarDepositoBinance
};
