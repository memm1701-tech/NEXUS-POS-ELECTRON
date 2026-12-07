'use strict';

const MAX_MONTO_NUMERIC_14_2 = 999999999999.99;

function esErrorHttpPermanente(statusCode) {
    const code = Number(statusCode);
    if (!Number.isFinite(code) || code <= 0) return false;
    return code >= 400 && code < 500 && code !== 408 && code !== 429;
}

function extraerStatusHttpDeError(errorMsg, statusExplicito = null) {
    const exp = Number(statusExplicito);
    if (Number.isInteger(exp) && exp >= 100 && exp <= 599) {
        return exp;
    }
    if (!errorMsg) return null;
    const texto = String(errorMsg);
    const match = texto.match(/\bHTTP\s+(\d{3})\b/i) || texto.match(/^\s*(\d{3})\s*:/);
    if (match) {
        const parsed = Number(match[1]);
        if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 599) {
            return parsed;
        }
    }
    return null;
}

function calcularSiguienteReintentoSync({
    intentosActuales = 0,
    statusCode = null,
    errorMsg = '',
    ahoraMs = Date.now(),
    maxIntentos4xx = 3,
    maxIntentosTransitorio = 10
} = {}) {
    const intentos = (Number(intentosActuales) || 0) + 1;
    const status = extraerStatusHttpDeError(errorMsg, statusCode);

    if (esErrorHttpPermanente(status)) {
        if (intentos >= maxIntentos4xx) {
            return {
                intentos,
                status,
                estado: 'CUARENTENA',
                cuarentena: true,
                proximoIntentoIso: null,
                esperaSegundos: 0
            };
        }
        const esperaSegundos = intentos === 1 ? 30 : 120;
        return {
            intentos,
            status,
            estado: 'PENDIENTE',
            cuarentena: false,
            proximoIntentoIso: new Date(ahoraMs + esperaSegundos * 1000).toISOString(),
            esperaSegundos
        };
    }

    if (intentos >= maxIntentosTransitorio) {
        return {
            intentos,
            status,
            estado: 'FALLIDO',
            cuarentena: false,
            proximoIntentoIso: null,
            esperaSegundos: 0
        };
    }

    const esperaSegundos = Math.min(30 * Math.pow(2, intentos - 1), 3600);
    return {
        intentos,
        status,
        estado: 'PENDIENTE',
        cuarentena: false,
        proximoIntentoIso: new Date(ahoraMs + esperaSegundos * 1000).toISOString(),
        esperaSegundos
    };
}

const CAMPOS_MONTO_CIERRE = [
    'total_ventas_bs',
    'total_ventas_usd',
    'total_gastos_bs',
    'total_gastos_usd',
    'total_ingresos_bs',
    'total_diferencia_bs',
    'total_diferencia_usd',
    'totalSalesBs',
    'totalSalesDollars',
    'totalExpensesBs',
    'totalExpensesDollars',
    'totalIncomes',
    'totalDifferenceBs',
    'totalDifferenceDollars'
];

function validarMontosCierre(reporte) {
    const anomalias = [];
    if (!reporte || typeof reporte !== 'object') {
        return { valido: false, anomalias: [{ campo: 'reporte', valor: reporte, motivo: 'Payload inválido' }] };
    }

    for (const campo of CAMPOS_MONTO_CIERRE) {
        if (!Object.prototype.hasOwnProperty.call(reporte, campo)) continue;
        const raw = reporte[campo];
        if (raw === null || raw === undefined || raw === '') continue;
        const val = typeof raw === 'number' ? raw : Number(raw);
        if (!Number.isFinite(val)) {
            anomalias.push({ campo, valor: raw, motivo: 'Valor no finito (NaN/Infinity)' });
        } else if (Math.abs(val) >= 1e12) {
            anomalias.push({ campo, valor: val, motivo: `Excede límite NUMERIC(14,2) (>= 1e12)` });
        }
    }

    return {
        valido: anomalias.length === 0,
        anomalias
    };
}

function sanitizarDatosJsonSinImagenDuplicada(datosJsonRaw, imagenColumna) {
    if (datosJsonRaw === null || datosJsonRaw === undefined) return datosJsonRaw;
    const tieneColumnaImagen = typeof imagenColumna === 'string' && imagenColumna.trim().length > 0;

    let obj = null;
    if (typeof datosJsonRaw === 'string') {
        const trimmed = datosJsonRaw.trim();
        if (!trimmed) return datosJsonRaw;
        try {
            obj = JSON.parse(trimmed);
        } catch (_) {
            return datosJsonRaw;
        }
    } else if (typeof datosJsonRaw === 'object') {
        obj = { ...datosJsonRaw };
    } else {
        return datosJsonRaw;
    }

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return typeof datosJsonRaw === 'string' ? datosJsonRaw : JSON.stringify(datosJsonRaw);
    }

    if (tieneColumnaImagen) {
        if (typeof obj.imagen === 'string' && obj.imagen.startsWith('data:image/')) {
            delete obj.imagen;
        }
        if (typeof obj.image === 'string' && obj.image.startsWith('data:image/')) {
            delete obj.image;
        }
    }

    return JSON.stringify(obj);
}

module.exports = {
    MAX_MONTO_NUMERIC_14_2,
    esErrorHttpPermanente,
    extraerStatusHttpDeError,
    calcularSiguienteReintentoSync,
    validarMontosCierre,
    sanitizarDatosJsonSinImagenDuplicada
};
