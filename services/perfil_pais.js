/**
 * Perfil Regional, Feature Flags y Motor Multimoneda Base — NEXUS POS
 *
 * Compatible con Node.js / Electron (CommonJS) y navegador (window.NexusPerfilPais).
 * Diseñado como capa central para desnacionalizar el sistema sin romper la
 * compatibilidad con variables y columnas legacy de Venezuela (tasa_bcv, BS, RIF, etc.).
 *
 * Convención única de conversión multimoneda:
 *   tasa_a_base = cuántas unidades de la moneda base equivalen a 1 unidad de esta moneda.
 *   Para la moneda base, tasa_a_base siempre es 1.
 *   - enBase   = monto * tasa_a_base
 *   - enMoneda = montoBase / tasa_a_base
 *   - A -> B   = monto * (tasa_A / tasa_B)
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.NexusPerfilPais = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
    'use strict';

    const DEFAULT_COUNTRY_ISO = 'VE';

    const CATALOGO_MONEDAS_BASE = {
        VES: { codigo: 'VES', codigoLegacy: 'BS', nombre: 'Bolívar', simbolo: 'Bs', decimales: 2, locale: 'es-VE' },
        BS:  { codigo: 'VES', codigoLegacy: 'BS', nombre: 'Bolívar', simbolo: 'Bs', decimales: 2, locale: 'es-VE' },
        USD: { codigo: 'USD', codigoLegacy: 'USD', nombre: 'Dólar', simbolo: '$', decimales: 2, locale: 'en-US' },
        EUR: { codigo: 'EUR', codigoLegacy: 'EUR', nombre: 'Euro', simbolo: '€', decimales: 2, locale: 'es-ES' },
        COP: { codigo: 'COP', codigoLegacy: 'COP', nombre: 'Peso Colombiano', simbolo: '$', decimales: 0, locale: 'es-CO' },
        MXN: { codigo: 'MXN', codigoLegacy: 'MXN', nombre: 'Peso Mexicano', simbolo: '$', decimales: 2, locale: 'es-MX' },
        PAB: { codigo: 'PAB', codigoLegacy: 'PAB', nombre: 'Balboa', simbolo: 'B/.', decimales: 2, locale: 'es-PA' },
        CLP: { codigo: 'CLP', codigoLegacy: 'CLP', nombre: 'Peso Chileno', simbolo: '$', decimales: 0, locale: 'es-CL' },
        PEN: { codigo: 'PEN', codigoLegacy: 'PEN', nombre: 'Sol', simbolo: 'S/', decimales: 2, locale: 'es-PE' },
        ARS: { codigo: 'ARS', codigoLegacy: 'ARS', nombre: 'Peso Argentino', simbolo: '$', decimales: 2, locale: 'es-AR' },
        DOP: { codigo: 'DOP', codigoLegacy: 'DOP', nombre: 'Peso Dominicano', simbolo: 'RD$', decimales: 2, locale: 'es-DO' },
        CRC: { codigo: 'CRC', codigoLegacy: 'CRC', nombre: 'Colón Costarricense', simbolo: '₡', decimales: 2, locale: 'es-CR' },
        GTQ: { codigo: 'GTQ', codigoLegacy: 'GTQ', nombre: 'Quetzal', simbolo: 'Q', decimales: 2, locale: 'es-GT' },
        UYU: { codigo: 'UYU', codigoLegacy: 'UYU', nombre: 'Peso Uruguayo', simbolo: '$U', decimales: 2, locale: 'es-UY' },
        BOB: { codigo: 'BOB', codigoLegacy: 'BOB', nombre: 'Boliviano', simbolo: 'Bs', decimales: 2, locale: 'es-BO' },
        PYG: { codigo: 'PYG', codigoLegacy: 'PYG', nombre: 'Guaraní', simbolo: '₲', decimales: 0, locale: 'es-PY' },
        HNL: { codigo: 'HNL', codigoLegacy: 'HNL', nombre: 'Lempira', simbolo: 'L', decimales: 2, locale: 'es-HN' },
        NIO: { codigo: 'NIO', codigoLegacy: 'NIO', nombre: 'Córdoba', simbolo: 'C$', decimales: 2, locale: 'es-NI' },
        BRL: { codigo: 'BRL', codigoLegacy: 'BRL', nombre: 'Real Brasileño', simbolo: 'R$', decimales: 2, locale: 'pt-BR' },
        GBP: { codigo: 'GBP', codigoLegacy: 'GBP', nombre: 'Libra Esterlina', simbolo: '£', decimales: 2, locale: 'en-GB' },
        CAD: { codigo: 'CAD', codigoLegacy: 'CAD', nombre: 'Dólar Canadiense', simbolo: 'CA$', decimales: 2, locale: 'en-CA' },
        CHF: { codigo: 'CHF', codigoLegacy: 'CHF', nombre: 'Franco Suizo', simbolo: 'CHF', decimales: 2, locale: 'de-CH' },
        CNY: { codigo: 'CNY', codigoLegacy: 'CNY', nombre: 'Yuan Chino', simbolo: '¥', decimales: 2, locale: 'zh-CN' },
        TRY: { codigo: 'TRY', codigoLegacy: 'TRY', nombre: 'Lira Turca', simbolo: '₺', decimales: 2, locale: 'tr-TR' },
        RUB: { codigo: 'RUB', codigoLegacy: 'RUB', nombre: 'Rublo Ruso', simbolo: '₽', decimales: 2, locale: 'ru-RU' },
        USDT: { codigo: 'USDT', codigoLegacy: 'USDT', nombre: 'Tether (USDT)', simbolo: 'USDT', decimales: 2, locale: 'en-US' }
    };

    const FEATURES_NO_VE = Object.freeze({
        multimoneda: false,
        tasaOficialAuto: false,
        proteccionCambiaria: false,
        cashea: false,
        igtf: false,
        librosFiscalesVE: false,
        nominaVE: false,
        maquinaFiscalVE: false,
        puenteBancosVE: false
    });

    const PAISES_CONFIG = Object.freeze([
        {
            iso: 'VE', prefijoId: '1', name: 'Venezuela', currency: 'VES / USD',
            monedaBase: 'VES', monedasSugeridas: ['VES', 'USD'],
            taxIdLabel: 'RIF', useVePrefix: true, taxIdPrefixes: ['V', 'E', 'J', 'G', 'P', 'C'],
            taxIdPlaceholder: '12345678-9', taxName: 'IVA', taxRateDefault: 16, taxRate: 'IVA 16%',
            phoneCode: '+58', cityExample: 'Caracas', tz: 'America/Caracas', locale: 'es-VE',
            features: {
                multimoneda: true,
                tasaOficialAuto: true,
                proteccionCambiaria: true,
                cashea: true,
                igtf: true,
                librosFiscalesVE: true,
                nominaVE: true,
                maquinaFiscalVE: true,
                puenteBancosVE: true
            }
        },
        {
            iso: 'CO', prefijoId: '2', name: 'Colombia', currency: 'COP',
            monedaBase: 'COP', monedasSugeridas: ['COP', 'USD'],
            taxIdLabel: 'NIT', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '900123456-7', taxName: 'IVA', taxRateDefault: 19, taxRate: 'IVA 19%',
            phoneCode: '+57', cityExample: 'Bogotá', tz: 'America/Bogota', locale: 'es-CO',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'MX', prefijoId: '3', name: 'México', currency: 'MXN',
            monedaBase: 'MXN', monedasSugeridas: ['MXN', 'USD'],
            taxIdLabel: 'RFC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: 'XAXX010101000', taxName: 'IVA', taxRateDefault: 16, taxRate: 'IVA 16%',
            phoneCode: '+52', cityExample: 'Ciudad de México', tz: 'America/Mexico_City', locale: 'es-MX',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'US', prefijoId: '4', name: 'Estados Unidos', currency: 'USD',
            monedaBase: 'USD', monedasSugeridas: ['USD', 'EUR'],
            taxIdLabel: 'EIN / Tax ID', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '12-3456789', taxName: 'Sales Tax', taxRateDefault: 0, taxRate: 'Sales Tax',
            phoneCode: '+1', cityExample: 'Miami', tz: 'America/New_York', locale: 'en-US',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'ES', prefijoId: '5', name: 'España', currency: 'EUR',
            monedaBase: 'EUR', monedasSugeridas: ['EUR', 'USD'],
            taxIdLabel: 'NIF / CIF', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: 'B12345678', taxName: 'IVA', taxRateDefault: 21, taxRate: 'IVA 21%',
            phoneCode: '+34', cityExample: 'Madrid', tz: 'Europe/Madrid', locale: 'es-ES',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'PA', prefijoId: '6', name: 'Panamá', currency: 'USD / PAB',
            monedaBase: 'USD', monedasSugeridas: ['USD', 'PAB'],
            taxIdLabel: 'RUC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '155612345-2-2026', taxName: 'ITBMS', taxRateDefault: 7, taxRate: 'ITBMS 7%',
            phoneCode: '+507', cityExample: 'Ciudad de Panamá', tz: 'America/Panama', locale: 'es-PA',
            features: { ...FEATURES_NO_VE, multimoneda: true }
        },
        {
            iso: 'CL', prefijoId: '7', name: 'Chile', currency: 'CLP',
            monedaBase: 'CLP', monedasSugeridas: ['CLP', 'USD'],
            taxIdLabel: 'RUT', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '76.123.456-7', taxName: 'IVA', taxRateDefault: 19, taxRate: 'IVA 19%',
            phoneCode: '+56', cityExample: 'Santiago', tz: 'America/Santiago', locale: 'es-CL',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'PE', prefijoId: '8', name: 'Perú', currency: 'PEN',
            monedaBase: 'PEN', monedasSugeridas: ['PEN', 'USD'],
            taxIdLabel: 'RUC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '20123456789', taxName: 'IGV', taxRateDefault: 18, taxRate: 'IGV 18%',
            phoneCode: '+51', cityExample: 'Lima', tz: 'America/Lima', locale: 'es-PE',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'EC', prefijoId: '9', name: 'Ecuador', currency: 'USD',
            monedaBase: 'USD', monedasSugeridas: ['USD'],
            taxIdLabel: 'RUC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '1790012345001', taxName: 'IVA', taxRateDefault: 15, taxRate: 'IVA 15%',
            phoneCode: '+593', cityExample: 'Quito', tz: 'America/Guayaquil', locale: 'es-EC',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'AR', prefijoId: '10', name: 'Argentina', currency: 'ARS',
            monedaBase: 'ARS', monedasSugeridas: ['ARS', 'USD'],
            taxIdLabel: 'CUIT', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '30-12345678-9', taxName: 'IVA', taxRateDefault: 21, taxRate: 'IVA 21%',
            phoneCode: '+54', cityExample: 'Buenos Aires', tz: 'America/Argentina/Buenos_Aires', locale: 'es-AR',
            features: { ...FEATURES_NO_VE, multimoneda: true }
        },
        {
            iso: 'DO', prefijoId: '11', name: 'Rep. Dominicana', currency: 'DOP',
            monedaBase: 'DOP', monedasSugeridas: ['DOP', 'USD'],
            taxIdLabel: 'RNC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '101-12345-6', taxName: 'ITBIS', taxRateDefault: 18, taxRate: 'ITBIS 18%',
            phoneCode: '+1809', cityExample: 'Santo Domingo', tz: 'America/Santo_Domingo', locale: 'es-DO',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'CR', prefijoId: '12', name: 'Costa Rica', currency: 'CRC',
            monedaBase: 'CRC', monedasSugeridas: ['CRC', 'USD'],
            taxIdLabel: 'Cédula Jurídica', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '3-101-123456', taxName: 'IVA', taxRateDefault: 13, taxRate: 'IVA 13%',
            phoneCode: '+506', cityExample: 'San José', tz: 'America/Costa_Rica', locale: 'es-CR',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'GT', prefijoId: '13', name: 'Guatemala', currency: 'GTQ',
            monedaBase: 'GTQ', monedasSugeridas: ['GTQ', 'USD'],
            taxIdLabel: 'NIT', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '1234567-8', taxName: 'IVA', taxRateDefault: 12, taxRate: 'IVA 12%',
            phoneCode: '+502', cityExample: 'Ciudad de Guatemala', tz: 'America/Guatemala', locale: 'es-GT',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'UY', prefijoId: '14', name: 'Uruguay', currency: 'UYU',
            monedaBase: 'UYU', monedasSugeridas: ['UYU', 'USD'],
            taxIdLabel: 'RUT', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '211234560019', taxName: 'IVA', taxRateDefault: 22, taxRate: 'IVA 22%',
            phoneCode: '+598', cityExample: 'Montevideo', tz: 'America/Montevideo', locale: 'es-UY',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'BO', prefijoId: '15', name: 'Bolivia', currency: 'BOB',
            monedaBase: 'BOB', monedasSugeridas: ['BOB', 'USD'],
            taxIdLabel: 'NIT', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '1020304050', taxName: 'IVA', taxRateDefault: 13, taxRate: 'IVA 13%',
            phoneCode: '+591', cityExample: 'Santa Cruz', tz: 'America/La_Paz', locale: 'es-BO',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'PY', prefijoId: '16', name: 'Paraguay', currency: 'PYG',
            monedaBase: 'PYG', monedasSugeridas: ['PYG', 'USD'],
            taxIdLabel: 'RUC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '80012345-6', taxName: 'IVA', taxRateDefault: 10, taxRate: 'IVA 10%',
            phoneCode: '+595', cityExample: 'Asunción', tz: 'America/Asuncion', locale: 'es-PY',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'SV', prefijoId: '17', name: 'El Salvador', currency: 'USD',
            monedaBase: 'USD', monedasSugeridas: ['USD'],
            taxIdLabel: 'NIT / NRC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '0614-123456-101-2', taxName: 'IVA', taxRateDefault: 13, taxRate: 'IVA 13%',
            phoneCode: '+503', cityExample: 'San Salvador', tz: 'America/El_Salvador', locale: 'es-SV',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'HN', prefijoId: '18', name: 'Honduras', currency: 'HNL',
            monedaBase: 'HNL', monedasSugeridas: ['HNL', 'USD'],
            taxIdLabel: 'RTN', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: '08019995123456', taxName: 'ISV', taxRateDefault: 15, taxRate: 'ISV 15%',
            phoneCode: '+504', cityExample: 'Tegucigalpa', tz: 'America/Tegucigalpa', locale: 'es-HN',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'NI', prefijoId: '19', name: 'Nicaragua', currency: 'NIO',
            monedaBase: 'NIO', monedasSugeridas: ['NIO', 'USD'],
            taxIdLabel: 'RUC', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: 'J0310000123456', taxName: 'IVA', taxRateDefault: 15, taxRate: 'IVA 15%',
            phoneCode: '+505', cityExample: 'Managua', tz: 'America/Managua', locale: 'es-NI',
            features: { ...FEATURES_NO_VE }
        },
        {
            iso: 'OTHER', prefijoId: '99', name: 'Otro país', currency: 'USD',
            monedaBase: 'USD', monedasSugeridas: ['USD', 'EUR'],
            taxIdLabel: 'ID Fiscal', useVePrefix: false, taxIdPrefixes: [],
            taxIdPlaceholder: 'ID-12345678', taxName: 'Impuesto', taxRateDefault: 0, taxRate: 'Configurable',
            phoneCode: '+1', cityExample: 'Ciudad', tz: 'UTC', locale: 'en-US',
            features: { ...FEATURES_NO_VE }
        }
    ]);

    function normalizarCodigoMoneda(codigo) {
        const raw = String(codigo || '').trim().toUpperCase();
        if (!raw) return '';
        return raw === 'BS' ? 'VES' : raw;
    }

    function normalizarTasa(valor, fallback = 1) {
        if (valor === null || valor === undefined || valor === '') return fallback;
        const limpio = String(valor).trim().replace(',', '.');
        const num = Number(limpio);
        return (Number.isFinite(num) && num > 0) ? num : fallback;
    }

    function obtenerPaisPorIso(iso) {
        const key = String(iso || '').trim().toUpperCase();
        const encontrado = PAISES_CONFIG.find((p) => p.iso === key);
        return encontrado || PAISES_CONFIG.find((p) => p.iso === DEFAULT_COUNTRY_ISO);
    }

    function construirMoneda(entrada, esBase = false, fallbackTasa = 1) {
        const codeRaw = typeof entrada === 'string' ? entrada : (entrada && entrada.codigo);
        const codigo = normalizarCodigoMoneda(codeRaw) || 'USD';
        const info = CATALOGO_MONEDAS_BASE[codigo] || {};
        const obj = (entrada && typeof entrada === 'object') ? entrada : {};

        return {
            codigo,
            codigoLegacy: obj.codigoLegacy || info.codigoLegacy || codigo,
            nombre: String(obj.nombre || info.nombre || codigo),
            simbolo: String(obj.simbolo || info.simbolo || codigo),
            decimales: Number.isInteger(obj.decimales) ? obj.decimales : (info.decimales !== undefined ? info.decimales : 2),
            locale: String(obj.locale || info.locale || 'es-ES'),
            es_base: Boolean(esBase),
            tasa_a_base: esBase ? 1 : normalizarTasa(obj.tasa_a_base, fallbackTasa),
            activa: obj.activa !== undefined ? Boolean(obj.activa) : true,
            fuente_tasa: String(obj.fuente_tasa || (esBase ? 'BASE' : 'MANUAL'))
        };
    }

    /**
     * Resuelve el perfil vivo combinando:
     *  - sesion (token / sesion_activa con codigoPais, moneda, etc.)
     *  - configPerfil (overrides guardados en tabla `configuracion`)
     *  - tasas (ej. { USD: 60 } para compatibilidad con TASA_BCV)
     */
    function resolverPerfilEmpresa(opciones = {}) {
        const sesion = opciones.sesion || {};
        const config = opciones.configPerfil || {};
        const tasas = opciones.tasas || {};

        const isoSolicitado = config.codigoPais || sesion.codigoPais || sesion.pais || DEFAULT_COUNTRY_ISO;
        const paisBase = obtenerPaisPorIso(isoSolicitado);

        const monedaBaseCodigo = normalizarCodigoMoneda(config.monedaBase || paisBase.monedaBase) || paisBase.monedaBase;
        const listaEntrada = Array.isArray(config.monedas) && config.monedas.length > 0
            ? config.monedas
            : paisBase.monedasSugeridas.map((cod) => {
                const codNorm = normalizarCodigoMoneda(cod);
                const tasaOverride = tasas[codNorm] ?? tasas[cod] ?? 1;
                return { codigo: codNorm, tasa_a_base: codNorm === monedaBaseCodigo ? 1 : tasaOverride, activa: true };
            });

        const vistas = new Set();
        const monedas = [];

        // Garantizar que la moneda base siempre exista primero con tasa_a_base = 1
        const defBase = listaEntrada.find((m) => normalizarCodigoMoneda(typeof m === 'string' ? m : m.codigo) === monedaBaseCodigo);
        monedas.push(construirMoneda(defBase || monedaBaseCodigo, true, 1));
        vistas.add(monedaBaseCodigo);

        for (const item of listaEntrada) {
            const cod = normalizarCodigoMoneda(typeof item === 'string' ? item : (item && item.codigo));
            if (!cod || vistas.has(cod)) continue;
            const tasaFallback = normalizarTasa(tasas[cod], 1);
            monedas.push(construirMoneda(item, false, tasaFallback));
            vistas.add(cod);
        }

        const features = {
            ...paisBase.features,
            ...(config.features && typeof config.features === 'object' ? config.features : {})
        };

        const monedasCambio = monedas.filter((m) => !m.es_base);
        const principalSolicitada = normalizarCodigoMoneda(config.monedaPrincipal || '');
        const monedaPrincipalObj = monedasCambio.find((m) => m.codigo === principalSolicitada)
            || monedasCambio.find((m) => m.codigo === 'USD' && m.activa !== false)
            || monedasCambio.find((m) => m.activa !== false)
            || monedasCambio[0]
            || monedas[0];

        return {
            iso: paisBase.iso,
            prefijoId: paisBase.prefijoId,
            nombrePais: paisBase.name,
            currencyDisplay: paisBase.currency,
            monedaBase: monedaBaseCodigo,
            monedaPrincipal: monedaPrincipalObj ? monedaPrincipalObj.codigo : monedaBaseCodigo,
            monedas,
            documentoFiscal: {
                label: config.etiquetaDocumentoFiscal || sesion.etiquetaDocumentoFiscal || paisBase.taxIdLabel,
                useVePrefix: paisBase.useVePrefix,
                prefijos: paisBase.taxIdPrefixes,
                placeholder: paisBase.taxIdPlaceholder
            },
            impuesto: {
                nombre: config.impuestoNombre || paisBase.taxName,
                tasaDefault: config.impuestoTasa !== undefined ? Number(config.impuestoTasa) : paisBase.taxRateDefault
            },
            zonaHoraria: config.zonaHoraria || paisBase.tz,
            phoneCode: config.phoneCode || paisBase.phoneCode,
            locale: config.locale || paisBase.locale,
            features
        };
    }

    function obtenerMonedasActivas(perfil) {
        if (!perfil || !Array.isArray(perfil.monedas)) return [];
        return perfil.monedas.filter((m) => m && m.activa !== false);
    }

    function obtenerMonedaPorCodigo(codigo, perfil) {
        const cod = normalizarCodigoMoneda(codigo);
        const lista = (perfil && Array.isArray(perfil.monedas)) ? perfil.monedas : [];
        return lista.find((m) => normalizarCodigoMoneda(m.codigo) === cod || String(m.codigoLegacy || '').toUpperCase() === String(codigo || '').trim().toUpperCase()) || null;
    }

    function obtenerTasaABase(codigoMoneda, perfil) {
        const m = obtenerMonedaPorCodigo(codigoMoneda, perfil);
        if (!m) return 1;
        return m.es_base ? 1 : normalizarTasa(m.tasa_a_base, 1);
    }

    function convertirAMonedaBase(monto, codigoMoneda, perfil) {
        const valor = Number(monto);
        if (!Number.isFinite(valor)) return 0;
        return valor * obtenerTasaABase(codigoMoneda, perfil);
    }

    function convertirDesdeMonedaBase(montoBase, codigoMoneda, perfil) {
        const valor = Number(montoBase);
        if (!Number.isFinite(valor)) return 0;
        return valor / obtenerTasaABase(codigoMoneda, perfil);
    }

    function convertirEntreMonedas(monto, desde, hacia, perfil) {
        const valor = Number(monto);
        if (!Number.isFinite(valor)) return 0;
        const base = convertirAMonedaBase(valor, desde, perfil);
        return convertirDesdeMonedaBase(base, hacia, perfil);
    }

    function formatearMonto(monto, codigoMoneda, perfil) {
        const valor = Number(monto);
        const numero = Number.isFinite(valor) ? valor : 0;
        const m = obtenerMonedaPorCodigo(codigoMoneda, perfil) || construirMoneda(codigoMoneda || 'USD', true, 1);
        const decimales = Number.isInteger(m.decimales) ? m.decimales : 2;
        const formateado = numero.toLocaleString(m.locale || 'es-ES', {
            minimumFractionDigits: decimales,
            maximumFractionDigits: decimales
        });
        return `${m.simbolo} ${formateado}`;
    }

    /**
     * Genera un ID de método de pago con prefijo numérico del país + 6 dígitos secuenciales.
     * Ej: VE -> 1000001, 1000009 | CO -> 2000001 | AR -> 10000001
     */
    function generarIdMetodoPago(perfilOrIso, idsExistentes = []) {
        const pais = (perfilOrIso && typeof perfilOrIso === 'object' && perfilOrIso.prefijoId)
            ? perfilOrIso
            : obtenerPaisPorIso(typeof perfilOrIso === 'object' ? perfilOrIso.iso : perfilOrIso);
        const prefijo = String(pais.prefijoId || '1');
        const existentes = new Set((idsExistentes || []).map((x) => String(x || '').trim()));

        let maxSeq = 0;
        for (const id of existentes) {
            if (!id.startsWith(prefijo)) continue;
            const resto = id.slice(prefijo.length);
            if (!/^\d{6}$/.test(resto)) continue;
            const num = parseInt(resto, 10);
            if (num > maxSeq) maxSeq = num;
        }

        let siguiente = maxSeq + 1;
        let candidato = `${prefijo}${String(siguiente).padStart(6, '0')}`;
        while (existentes.has(candidato)) {
            siguiente++;
            candidato = `${prefijo}${String(siguiente).padStart(6, '0')}`;
        }
        return candidato;
    }

    function obtenerMetodosPagoIniciales(perfil) {
        const p = perfil && perfil.iso ? perfil : resolverPerfilEmpresa({});
        const prefijo = String(p.prefijoId || '1');
        if (p.iso === 'VE') {
            return [
                { id: `${prefijo}000001`, nombre: 'Efectivo', tecla: 'F5', tipo_moneda: 'BS', naturaleza: 'CONTADO', activo: 1, flag_impresora: '01', codigo_pais: 'VE', requiere_referencia: 0, aplica_impuesto_divisa: 0 },
                { id: `${prefijo}000002`, nombre: 'Débito', tecla: 'F6', tipo_moneda: 'BS', naturaleza: 'CONTADO', activo: 1, flag_impresora: '12', codigo_pais: 'VE', requiere_referencia: 0, aplica_impuesto_divisa: 0 },
                { id: `${prefijo}000003`, nombre: 'Pago Móvil', tecla: 'F7', tipo_moneda: 'BS', naturaleza: 'CONTADO', activo: 1, flag_impresora: '07', codigo_pais: 'VE', requiere_referencia: 1, aplica_impuesto_divisa: 0 },
                { id: `${prefijo}000004`, nombre: 'Biopago', tecla: 'F8', tipo_moneda: 'BS', naturaleza: 'CONTADO', activo: 1, flag_impresora: '08', codigo_pais: 'VE', requiere_referencia: 0, aplica_impuesto_divisa: 0 },
                { id: `${prefijo}000005`, nombre: 'Dólares Físicos', tecla: 'F9', tipo_moneda: 'USD', naturaleza: 'CONTADO', activo: 1, flag_impresora: '20', codigo_pais: 'VE', requiere_referencia: 0, aplica_impuesto_divisa: 1 },
                { id: `${prefijo}000008`, nombre: 'Crédito', tecla: 'F12', tipo_moneda: 'BS', naturaleza: 'CREDITO', activo: 1, flag_impresora: '08', codigo_pais: 'VE', requiere_referencia: 0, aplica_impuesto_divisa: 0 }
            ];
        }

        const base = p.monedaBase || 'USD';
        return [
            { id: `${prefijo}000001`, nombre: 'Efectivo', tecla: 'F5', tipo_moneda: base, naturaleza: 'CONTADO', activo: 1, flag_impresora: '01', codigo_pais: p.iso, requiere_referencia: 0, aplica_impuesto_divisa: 0 },
            { id: `${prefijo}000002`, nombre: 'Tarjeta Débito', tecla: 'F6', tipo_moneda: base, naturaleza: 'CONTADO', activo: 1, flag_impresora: '09', codigo_pais: p.iso, requiere_referencia: 0, aplica_impuesto_divisa: 0 },
            { id: `${prefijo}000003`, nombre: 'Tarjeta Crédito', tecla: 'F7', tipo_moneda: base, naturaleza: 'CONTADO', activo: 1, flag_impresora: '09', codigo_pais: p.iso, requiere_referencia: 0, aplica_impuesto_divisa: 0 },
            { id: `${prefijo}000004`, nombre: 'Transferencia', tecla: 'F8', tipo_moneda: base, naturaleza: 'CONTADO', activo: 1, flag_impresora: '05', codigo_pais: p.iso, requiere_referencia: 1, aplica_impuesto_divisa: 0 },
            { id: `${prefijo}000008`, nombre: 'Crédito', tecla: 'F12', tipo_moneda: base, naturaleza: 'CREDITO', activo: 1, flag_impresora: '01', codigo_pais: p.iso, requiere_referencia: 0, aplica_impuesto_divisa: 0 }
        ];
    }

    function validarMonedasCambio(monedasEntrada, monedaBaseCodigo) {
        const base = normalizarCodigoMoneda(monedaBaseCodigo) || 'USD';
        const lista = Array.isArray(monedasEntrada) ? monedasEntrada : [];
        const vistas = new Set([base]);
        const normalizadas = [construirMoneda(base, true, 1)];

        for (const item of lista) {
            if (!item || typeof item !== 'object') continue;
            const cod = normalizarCodigoMoneda(item.codigo);
            if (!cod || !/^[A-Z0-9]{2,6}$/.test(cod)) {
                return { valido: false, error: 'Código de moneda inválido (usa 2 a 6 letras o números).' };
            }
            if (cod === base || vistas.has(cod)) continue;

            const tasaRaw = String(item.tasa_a_base ?? '').trim().replace(',', '.');
            const tasaNum = Number(tasaRaw);
            if (!Number.isFinite(tasaNum) || tasaNum <= 0) {
                return { valido: false, error: `La tasa de ${cod} debe ser un número mayor que 0.` };
            }

            normalizadas.push(construirMoneda({ ...item, codigo: cod, tasa_a_base: tasaNum }, false, tasaNum));
            vistas.add(cod);
        }

        return { valido: true, monedasNormalizadas: normalizadas };
    }

    function listarCatalogoMonedas() {
        const vistas = new Set();
        const salida = [];
        for (const info of Object.values(CATALOGO_MONEDAS_BASE)) {
            if (vistas.has(info.codigo)) continue;
            vistas.add(info.codigo);
            salida.push({ ...info });
        }
        return salida;
    }

    return {
        DEFAULT_COUNTRY_ISO,
        PAISES_CONFIG,
        CATALOGO_MONEDAS_BASE,
        listarCatalogoMonedas,
        normalizarCodigoMoneda,
        normalizarTasa,
        obtenerPaisPorIso,
        resolverPerfilEmpresa,
        validarMonedasCambio,
        obtenerMonedasActivas,
        obtenerMonedaPorCodigo,
        obtenerTasaABase,
        convertirAMonedaBase,
        convertirDesdeMonedaBase,
        convertirEntreMonedas,
        formatearMonto,
        generarIdMetodoPago,
        obtenerMetodosPagoIniciales
    };
}));
