'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const puente = require('../puente_pagos');

function httpRequest(port, method, reqPath, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: reqPath,
            method,
            headers: {
                ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
                ...headers
            }
        }, (res) => {
            let raw = '';
            res.on('data', chunk => { raw += chunk; });
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, data: JSON.parse(raw) });
                } catch (_) {
                    resolve({ status: res.statusCode, data: raw });
                }
            });
        });
        req.on('error', reject);
        if (data) req.write(data);
        req.end();
    });
}

// ============================================================================
// 1. PARSING DE MONTOS VENEZOLANOS
// ============================================================================
test('parsearMontoVenezolano maneja formatos en Bs y USD correctamente', () => {
    assert.equal(puente.parsearMontoVenezolano('1.250,50'), 1250.5);
    assert.equal(puente.parsearMontoVenezolano('1250,50'), 1250.5);
    assert.equal(puente.parsearMontoVenezolano('1,250.50'), 1250.5);
    assert.equal(puente.parsearMontoVenezolano('1250.50'), 1250.5);
    assert.equal(puente.parsearMontoVenezolano('1.200.500,75'), 1200500.75);
    assert.equal(puente.parsearMontoVenezolano('45.000'), 45000);
    assert.equal(puente.parsearMontoVenezolano('350,00'), 350);
    assert.equal(puente.parsearMontoVenezolano('Bs. 89,90'), 89.9);
    assert.equal(puente.parsearMontoVenezolano('0'), null);
    assert.equal(puente.parsearMontoVenezolano('abc'), null);
});

// ============================================================================
// 2. ANTI-SPOOFING SMS Y ALLOWLIST PUSH
// ============================================================================
test('validarRemitenteSms bloquea lineas moviles personales (anti-spoofing) y acepta codigos cortos oficiales', () => {
    assert.equal(puente.validarRemitenteSms('2661').banco, 'BDV');
    assert.equal(puente.validarRemitenteSms('2662').banco, 'BDV');
    assert.equal(puente.validarRemitenteSms('2642').banco, 'BANCAMIGA');
    assert.equal(puente.validarRemitenteSms('2282').banco, 'PROVINCIAL');

    // Estafador enviando SMS desde teléfono normal
    assert.equal(puente.validarRemitenteSms('04121234567').valido, false);
    assert.equal(puente.validarRemitenteSms('+584141234567').valido, false);
    assert.equal(puente.validarRemitenteSms('04249876543').valido, false);
    assert.equal(puente.validarRemitenteSms('9999').valido, false);
});

test('validarPaquetePush acepta apps oficiales de BDV, Bancamiga y Provincial y bloquea WhatsApp/Telegram', () => {
    assert.equal(puente.validarPaquetePush('com.bdv.bdvapp').banco, 'BDV');
    assert.equal(puente.validarPaquetePush('com.bancamiga.suite').banco, 'BANCAMIGA');
    assert.equal(puente.validarPaquetePush('com.bbva.provincial').banco, 'PROVINCIAL');
    assert.equal(puente.validarPaquetePush('com.bbva.dinerorapido').banco, 'PROVINCIAL');

    assert.equal(puente.validarPaquetePush('com.whatsapp').valido, false);
    assert.equal(puente.validarPaquetePush('org.telegram.messenger').valido, false);
    assert.equal(puente.validarPaquetePush('com.android.mms').valido, false);
});

// ============================================================================
// 3. PARSER DE NOTIFICACIONES BDV, BANCAMIGA Y PROVINCIAL
// ============================================================================
test('parsearNotificacionBancaria extrae correctamente pagos recibidos en BDV, Bancamiga y Provincial y rechaza egresos/OTP', () => {
    // BDV SMS
    const bdvSms = puente.parsearNotificacionBancaria({
        canal: 'SMS',
        remitente: '2661',
        cuerpo: 'Recibiste un PagomovilBDV por Bs. 1.450,75 del 04141234567 V19888777 banco 0134 Ref: 000012345678'
    });
    assert.equal(bdvSms.ok, true);
    assert.equal(bdvSms.pago.proveedor, 'BDV');
    assert.equal(bdvSms.pago.monto, 1450.75);
    assert.equal(bdvSms.pago.referencia, '000012345678');
    assert.equal(bdvSms.pago.referencia_ultimos6, '345678');
    assert.equal(bdvSms.pago.referencia_ultimos4, '5678');
    assert.equal(bdvSms.pago.telefono_emisor, '04141234567');
    assert.equal(bdvSms.pago.cedula_emisor, 'V-19888777');
    assert.equal(bdvSms.pago.banco_emisor, '0134');

    // Bancamiga Push
    const bancamigaPush = puente.parsearNotificacionBancaria({
        canal: 'PUSH',
        remitente: 'com.bancamiga.suite',
        titulo: 'Pago Móvil Recibido',
        cuerpo: 'Has recibido un pago móvil de Bs 850,00. Referencia: 987654'
    });
    assert.equal(bancamigaPush.ok, true);
    assert.equal(bancamigaPush.pago.proveedor, 'BANCAMIGA');
    assert.equal(bancamigaPush.pago.monto, 850);
    assert.equal(bancamigaPush.pago.referencia, '987654');

    // BBVA Provincial Push
    const provPush = puente.parsearNotificacionBancaria({
        canal: 'PUSH',
        remitente: 'com.bbva.dinerorapido',
        titulo: 'Dinero Rápido',
        cuerpo: 'Te han pagado 2.300,00 Bs. Nro. Operación 44556677 desde 04245556677'
    });
    assert.equal(provPush.ok, true);
    assert.equal(provPush.pago.proveedor, 'PROVINCIAL');
    assert.equal(provPush.pago.monto, 2300);
    assert.equal(provPush.pago.referencia, '44556677');

    // Egreso / Débito -> DEBE RECHAZARSE
    const egreso = puente.parsearNotificacionBancaria({
        canal: 'SMS',
        remitente: '2661',
        cuerpo: 'Realizaste un Pago Movil por Bs. 500,00 Ref: 112233'
    });
    assert.equal(egreso.ok, false);
    assert.equal(egreso.codigo, 'NO_ES_PAGO_RECIBIDO');

    // OTP / Clave dinámica -> DEBE RECHAZARSE
    const otp = puente.parsearNotificacionBancaria({
        canal: 'SMS',
        remitente: '2642',
        cuerpo: 'Bancamiga: Tu clave dinamica de seguridad es 482910. No la compartas.'
    });
    assert.equal(otp.ok, false);
    assert.equal(otp.codigo, 'NO_ES_PAGO_RECIBIDO');
});

// ============================================================================
// 4. DEDUPLICACIÓN PUSH + SMS + ENRIQUECIMIENTO + CONSUMO ATÓMICO + PLAN B
// ============================================================================
test('Flujo completo HTTP: auth webhook, deduplicación Push+SMS, verificación, consumo atómico, anti-fraude y Plan B', async () => {
    const eventosEmitidos = [];
    const svc = puente.createPuentePagosApp({
        dbPath: ':memory:',
        encryptionKey: 'test-key-nexus-pagos-2026',
        iniciarWatchdog: false,
        onEmitEvent: (ev) => eventosEmitidos.push(ev)
    });

    const server = await new Promise((resolve) => {
        const s = svc.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();

    try {
        // 1. Obtener config y token webhook de empresa EMP-A
        const cfgResp = await httpRequest(port, 'GET', '/api/pagos/config?company_id=EMP-A');
        assert.equal(cfgResp.status, 200);
        assert.equal(cfgResp.data.exito, true);
        const tokenA = cfgResp.data.config.webhook_token;
        assert.ok(tokenA && tokenA.length >= 32);

        // 2. Webhook sin token debe retornar 401
        const unauth = await httpRequest(port, 'POST', '/api/pagos/webhook/notificacion', {
            canal: 'SMS', remitente: '2661', cuerpo: 'Recibiste Bs 100,00 Ref 123456'
        });
        assert.equal(unauth.status, 401);

        // 3. Enviar Heartbeat del teléfono Android Monitor
        const hb = await httpRequest(port, 'POST', '/api/pagos/webhook/heartbeat', {
            device_id: 'MOTO-CAJA-01',
            nombre: 'Motorola Caja Principal',
            bateria_pct: 92,
            cargando: true,
            red_tipo: 'WIFI',
            listener_push_activo: true,
            listener_sms_activo: true
        }, { 'X-Nexus-Pagos-Token': tokenA });
        assert.equal(hb.status, 200);
        assert.equal(hb.data.monitor.estado, 'ONLINE');

        // 4. Llega Push de BDV (referencia corta 6 dígitos) y 2 seg después llega SMS del MISMO pago (referencia 12 dígitos + teléfono)
        const pushResp = await httpRequest(port, 'POST', '/api/pagos/webhook/notificacion', {
            canal: 'PUSH',
            remitente: 'com.bdv.bdvapp',
            titulo: 'Pago Móvil Recibido',
            cuerpo: 'Recibiste Bs. 1.250,50 Ref: 345678',
            device_id: 'MOTO-CAJA-01'
        }, { 'X-Nexus-Pagos-Token': tokenA });
        assert.equal(pushResp.status, 200);
        assert.equal(pushResp.data.aceptados, 1);

        const smsDupResp = await httpRequest(port, 'POST', '/api/pagos/webhook/notificacion', {
            canal: 'SMS',
            remitente: '2661',
            cuerpo: 'Recibiste un PagomovilBDV por Bs. 1.250,50 del 04141112233 V15000111 Ref: 000012345678',
            device_id: 'MOTO-CAJA-01'
        }, { 'X-Nexus-Pagos-Token': tokenA });
        assert.equal(smsDupResp.status, 200);
        assert.equal(smsDupResp.data.resultados[0].duplicado, true);
        assert.equal(smsDupResp.data.resultados[0].pago.canal, 'PUSH+SMS');
        assert.equal(smsDupResp.data.resultados[0].pago.referencia, '000012345678');
        assert.equal(smsDupResp.data.resultados[0].pago.telefono_emisor, '04141112233');

        // Bandeja debe tener EXACTAMENTE 1 pago (no 2)
        const bandeja = await httpRequest(port, 'GET', '/api/pagos/bandeja?company_id=EMP-A');
        assert.equal(bandeja.data.pagos.length, 1);

        // Aislamiento multi-empresa: EMP-B no debe ver el pago de EMP-A
        const bandejaB = await httpRequest(port, 'GET', '/api/pagos/bandeja?company_id=EMP-B');
        assert.equal(bandejaB.data.pagos.length, 0);

        // 5. Cajera verifica pago usando los últimos 4 dígitos y monto
        const ver = await httpRequest(port, 'POST', '/api/pagos/verificar', {
            company_id: 'EMP-A',
            proveedor: 'BDV',
            referencia: '5678',
            monto: 1250.50
        });
        assert.equal(ver.status, 200);
        assert.equal(ver.data.encontrado, true);
        assert.equal(ver.data.coincidencia.monto_exacto, true);
        const pagoId = ver.data.coincidencia.id;

        // 6. Consumir pago atómicamente para Factura F-0001
        const cons1 = await httpRequest(port, 'POST', '/api/pagos/consumir', {
            company_id: 'EMP-A',
            pago_id: pagoId,
            venta_id: 'V-001',
            numero_factura: 'F-0001',
            usuario: 'cajera1'
        });
        assert.equal(cons1.status, 200);
        assert.equal(cons1.data.exito, true);

        // Intento de doble consumo en otra caja -> DEBE FALLAR (409)
        const cons2 = await httpRequest(port, 'POST', '/api/pagos/consumir', {
            company_id: 'EMP-A',
            pago_id: pagoId,
            venta_id: 'V-002',
            numero_factura: 'F-0002',
            usuario: 'cajera2'
        });
        assert.equal(cons2.status, 409);
        assert.equal(cons2.data.exito, false);

        // Intento de volver a verificar la misma referencia -> ALERTA ANTI-FRAUDE
        const verDup = await httpRequest(port, 'POST', '/api/pagos/verificar', {
            company_id: 'EMP-A',
            proveedor: 'BDV',
            referencia: '5678',
            monto: 1250.50
        });
        assert.equal(verDup.data.encontrado, false);
        assert.equal(verDup.data.duplicado, true);
        assert.equal(verDup.data.factura_previa, 'F-0001');

        // 7. Plan B Manual: requiere supervisor y bloquea referencias repetidas
        const manSinSup = await httpRequest(port, 'POST', '/api/pagos/aprobar-manual', {
            company_id: 'EMP-A',
            proveedor: 'BANCAMIGA',
            referencia: '778899',
            monto: 500
        });
        assert.equal(manSinSup.status, 409);
        assert.equal(manSinSup.data.codigo, 'REQUIERE_SUPERVISOR');

        const manOk = await httpRequest(port, 'POST', '/api/pagos/aprobar-manual', {
            company_id: 'EMP-A',
            proveedor: 'BANCAMIGA',
            referencia: '778899',
            monto: 500,
            numero_factura: 'F-0003',
            autorizado_por: 'Supervisor Carlos'
        });
        assert.equal(manOk.status, 200);
        assert.equal(manOk.data.estado_conciliacion, 'PENDIENTE_CONCILIACION');

        // Reintentar la misma ref en Plan B -> bloqueado por anti-fraude
        const manDup = await httpRequest(port, 'POST', '/api/pagos/aprobar-manual', {
            company_id: 'EMP-A',
            proveedor: 'BANCAMIGA',
            referencia: '778899',
            monto: 500,
            numero_factura: 'F-0004',
            autorizado_por: 'Supervisor Carlos'
        });
        assert.equal(manDup.status, 409);
        assert.equal(manDup.data.codigo, 'REFERENCIA_DUPLICADA');

        // 8. Liberar pago consumido (factura anulada) y comprobar que vuelve a DISPONIBLE
        const lib = await httpRequest(port, 'POST', '/api/pagos/liberar', {
            company_id: 'EMP-A',
            pago_id: pagoId,
            motivo: 'Anulación de prueba'
        });
        assert.equal(lib.status, 200);
        assert.equal(lib.data.pago.estado, 'DISPONIBLE');

        // Verificar que hubo eventos emitidos en tiempo real
        assert.ok(eventosEmitidos.some(e => e.tipo === 'pago-detectado'));
        assert.ok(eventosEmitidos.some(e => e.tipo === 'pago-consumido'));
    } finally {
        server.close();
        svc.cerrar();
    }
});

// ============================================================================
// 5. CONECTOR BINANCE OFICIAL (READ-ONLY) + CIFRADO + CACHÉ DE 3S
// ============================================================================
test('Conector Binance Pay y On-Chain firma HMAC, cifra credenciales, filtra solo ingresos y aplica caché de 3s', async () => {
    let apiCallsPay = 0;
    let apiCallsDep = 0;

    const mockHttp = {
        async get(url, opts) {
            if (url.includes('/api/v3/time')) {
                return { data: { serverTime: Date.now() }, headers: {} };
            }
            if (url.includes('/sapi/v1/pay/transactions')) {
                apiCallsPay++;
                assert.equal(opts.headers['X-MBX-APIKEY'], 'MY_BINANCE_READONLY_KEY_123456');
                assert.ok(url.includes('signature='));
                return {
                    headers: { 'x-sapi-used-uid-weight-1m': '3000' },
                    data: {
                        code: '000000',
                        data: [
                            // Pago RECIBIDO (monto positivo)
                            {
                                orderType: 'C2C',
                                transactionId: 'BPAY9988776655',
                                transactionTime: Date.now() - 5000,
                                amount: '25.50000000',
                                currency: 'USDT',
                                payerInfo: { name: 'Maria Perez', binanceId: '123456789' }
                            },
                            // Pago ENVIADO (monto negativo -> DEBE IGNORARSE)
                            {
                                orderType: 'C2C',
                                transactionId: 'BPAY0000111122',
                                transactionTime: Date.now() - 4000,
                                amount: '-10.00000000',
                                currency: 'USDT',
                                payerInfo: { name: 'Yo' }
                            }
                        ]
                    }
                };
            }
            if (url.includes('/sapi/v1/capital/deposit/hisrec')) {
                apiCallsDep++;
                return {
                    headers: { 'x-sapi-used-uid-weight-1m': '3001' },
                    data: [
                        {
                            txId: '0xABCDEF1234567890',
                            coin: 'USDT',
                            amount: '40.00',
                            network: 'TRX',
                            status: 1,
                            insertTime: Date.now() - 3000
                        },
                        {
                            txId: '0xPENDING999999',
                            coin: 'USDT',
                            amount: '99.00',
                            network: 'TRX',
                            status: 0, // Pendiente -> DEBE IGNORARSE
                            insertTime: Date.now() - 2000
                        }
                    ]
                };
            }
            throw new Error(`URL inesperada en mock Binance: ${url}`);
        }
    };

    const svc = puente.createPuentePagosApp({
        dbPath: ':memory:',
        encryptionKey: 'binance-test-secret-key-2026',
        httpClient: mockHttp,
        iniciarWatchdog: false
    });

    const server = await new Promise((resolve) => {
        const s = svc.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();

    try {
        // 1. Guardar credenciales Binance (deben cifrarse en BD y enmascararse al leer)
        const saveCfg = await httpRequest(port, 'POST', '/api/pagos/config', {
            company_id: 'EMP-CRYPTO',
            binance_api_key: 'MY_BINANCE_READONLY_KEY_123456',
            binance_api_secret: 'MY_SUPER_SECRET_KEY_ABCDEF',
            binance_habilitado: true
        });
        assert.equal(saveCfg.status, 200);
        assert.equal(saveCfg.data.config.binance_configurado, true);
        assert.ok(saveCfg.data.config.binance_api_key_masked.includes('••••'));
        assert.equal(saveCfg.data.config.binance_api_secret, undefined);

        // Verificar que en SQLite NO está guardado en texto plano
        const rawRow = svc.db.prepare('SELECT binance_api_key_enc, binance_api_secret_enc FROM pagos_config WHERE company_id = ?').get('EMP-CRYPTO');
        assert.ok(!rawRow.binance_api_key_enc.includes('MY_BINANCE_READONLY'));
        assert.ok(!rawRow.binance_api_secret_enc.includes('MY_SUPER_SECRET'));

        // 2. Verificar pago Binance Pay por monto exacto + últimos dígitos (dispara sync bajo demanda)
        const v1 = await httpRequest(port, 'POST', '/api/pagos/verificar', {
            company_id: 'EMP-CRYPTO',
            proveedor: 'BINANCE',
            referencia: '776655',
            monto: 25.50,
            moneda: 'USDT',
            incluirOnChain: true
        });
        assert.equal(v1.status, 200);
        assert.equal(v1.data.encontrado, true);
        assert.equal(v1.data.coincidencia.proveedor, 'BINANCE_PAY');
        assert.equal(v1.data.coincidencia.pagador_nombre, 'Maria Perez');
        assert.equal(apiCallsPay, 1);
        assert.equal(apiCallsDep, 1);

        // 3. Segunda consulta inmediata (< 3s) debe usar caché y NO golpear a Binance de nuevo
        const v2 = await httpRequest(port, 'POST', '/api/pagos/verificar', {
            company_id: 'EMP-CRYPTO',
            proveedor: 'BINANCE_ONCHAIN',
            referencia: '567890',
            monto: 40.00,
            moneda: 'USDT'
        });
        assert.equal(v2.status, 200);
        assert.equal(v2.data.encontrado, true);
        assert.equal(v2.data.sync_binance.desde_cache, true);
        assert.equal(apiCallsPay, 1);

        // 4. Confirmar que el pago negativo (-10) y el depósito pendiente (status 0) fueron ignorados
        const bandeja = await httpRequest(port, 'GET', '/api/pagos/bandeja?company_id=EMP-CRYPTO');
        assert.equal(bandeja.data.pagos.length, 2);
    } finally {
        server.close();
        svc.cerrar();
    }
});
