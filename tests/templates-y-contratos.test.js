'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const tf = require('../services/template-factura');
const tn = require('../services/template-recibo-nomina');
const tc = require('../services/template-comprobantes-cxc-cxp');
const { loadSchemaObject, ROOT } = require('./helpers/sqlite-test-db');

test('template-factura evita NaN/undefined en montos y genera HTML válido', () => {
    const html = tf.generarHTMLFactura({
        factura: {
            numero: '00001234',
            control: '00-001234',
            tasaCambio: undefined,
            fecha: '2026-05-15',
            hora: '02.30.00 p.m.',
        },
        subtotalUSD: 'no_numerico',
        totalUSD: NaN,
        subtotalBS: NaN,
        totalBS: Infinity,
        items: [
            { nombre: 'Producto Test', cantidad: 2, precio: 10, total: 20 },
        ],
    }, 'MEDIA_CARTA');

    const htmlSinBase64 = html.replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '');
    assert.equal(/\bNaN\b/.test(htmlSinBase64), false, 'El HTML de factura no debe contener NaN en montos');
    assert.ok(html.includes('00001234'));
    assert.ok(html.includes('PRODUCTO TEST'));
});

test('template-recibo-nomina y template-comprobantes-cxc-cxp escapan HTML y renderizan documentos completos', () => {
    const htmlRecibo = tn.generarHTMLReciboNomina({
        empresa: { nombre: '<script>alert(1)</script>Comercializadora CA', rif: 'J-30111222-3' },
        periodo: { titulo: 'Quincena 1', fecha_inicio: '2026-05-01', fecha_fin: '2026-05-15', tasa_bcv: 50 },
        detalle: {
            empleado_nombre: '<img src=x onerror=alert(1)>María',
            empleado_cedula: 'V-15000111',
            sueldo_periodo_usd: 150,
            total_asignaciones_usd: 150,
            total_deducciones_usd: 8.25,
            neto_usd: 141.75,
            neto_bs: 7087.5,
        },
    });
    assert.equal(htmlRecibo.includes('<script>alert(1)'), false);
    assert.equal(htmlRecibo.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
    assert.equal(htmlRecibo.includes('<img src=x'), false);

    const htmlRet = tc.generarHTMLComprobanteRetencion({
        empresa: { nombre: 'Agente Retención CA', rif: 'J-30111222-3' },
        retencion: {
            tipo_impuesto: 'IVA',
            numero_comprobante: '20260500000001',
            fecha_emision: '2026-05-10',
            periodo_aaaamm: '202605',
            sujeto_nombre: 'Proveedor <Prueba>',
            sujeto_rif: 'J-30999888-7',
            porcentaje_retencion: 75,
            monto_retenido_bs: 600,
        },
        detalles: [{
            fecha_documento: '2026-05-05',
            numero_documento: '000100',
            numero_control: '00-00100',
            monto_total_bs: 5800,
            base_imponible_bs: 5000,
            monto_iva_bs: 800,
            monto_retenido_bs: 600,
        }],
    });
    assert.ok(htmlRet.includes('20260500000001'));
    assert.ok(htmlRet.includes('Proveedor &lt;Prueba&gt;'));
});

test('Esquemas SQLite maestro y local mantienen paridad crítica (claves_admin y reportes_fiscales_cierre)', () => {
    const local = loadSchemaObject('local');
    const maestro = loadSchemaObject('maestro');
    const maestroLocal = loadSchemaObject('maestroLocal');

    for (const col of ['permisos', 'is_master', 'code_hash']) {
        assert.ok(Object.prototype.hasOwnProperty.call(local.claves_admin_locales, col));
        assert.ok(Object.prototype.hasOwnProperty.call(maestro.claves_admin_maestras, col));
        assert.ok(Object.prototype.hasOwnProperty.call(maestroLocal.claves_admin_maestras, col));
    }
    assert.ok(local.reportes_fiscales_cierre);
    assert.ok(maestro.reportes_fiscales_cierre);
    assert.ok(maestroLocal.reportes_fiscales_cierre);
});

test('Contrato IPC entre preload.js y main.js permanece simétrico y sin duplicados', () => {
    const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
    const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

    const invokeSet = new Set();
    let m;
    const preRe = /ipcRenderer\.invoke\s*\(\s*(['"`])([^'"`]+)\1/g;
    while ((m = preRe.exec(preload)) !== null) invokeSet.add(m[2]);

    const handleCounts = new Map();
    const mainRe = /ipcMain\.handle\s*\(\s*(['"`])([^'"`]+)\1/g;
    while ((m = mainRe.exec(main)) !== null) {
        handleCounts.set(m[2], (handleCounts.get(m[2]) || 0) + 1);
    }

    for (const [ch, cnt] of handleCounts.entries()) {
        assert.equal(cnt, 1, `Canal IPC duplicado en main.js: ${ch}`);
    }
    for (const ch of invokeSet) {
        assert.ok(handleCounts.has(ch), `Canal IPC invocado en preload.js sin handler en main.js: ${ch}`);
    }
});

test('template-factura adapta A4 al 100% para Presupuesto y Nota de Entrega sin doble padding', () => {
    for (const tipoDoc of ['PRESUPUESTO / COTIZACIÓN', 'NOTA DE ENTREGA']) {
        const html = tf.generarHTMLFactura({
            tipoDocumento: tipoDoc,
            factura: { numero: 'PRE-00000008', control: 'S/N', fecha: '2026-12-04', tasaCambio: 1011.73 },
            items: [
                { nombre: 'SERVICIO INSTALACION', cantidad: 5, precio: 213.87, total: 1069.35 },
                { nombre: 'BALANZA DIGITAL', cantidad: 4, precio: 380, total: 1520 },
            ],
        }, 'A4');

        assert.ok(html.includes('size: 210mm 297mm;'), `${tipoDoc}: @page debe definir tamaño A4 exacto`);
        assert.ok(html.includes('margin: 0;'), `${tipoDoc}: @page no debe agregar márgenes extra`);

        const printBlockMatch = html.match(/@media\s+print\s*\{([\s\S]*?)\n\s{8}\}/);
        assert.ok(printBlockMatch, 'Debe existir bloque @media print');
        const printCss = printBlockMatch[1];

        assert.ok(/html\s*\{[^}]*padding:\s*0\s*!important;/i.test(printCss), 'html en @media print debe tener padding: 0 !important para evitar doble margen');
        assert.ok(/body\s*\{[^}]*width:\s*100%\s*!important;/i.test(printCss), 'body en @media print debe ocupar width: 100% !important');
        assert.ok(/body\s*\{[^}]*min-height:\s*296\.5mm\s*!important;/i.test(printCss), 'body en @media print debe llenar el alto A4 (296.5mm)');
        assert.ok(/body\s*\{[^}]*overflow:\s*visible\s*!important;/i.test(printCss), 'body en @media print debe permitir overflow visible para múltiples páginas');
        assert.equal(printCss.includes('html, body'), false, 'No se debe agrupar html, body en una misma regla con padding');
    }
});

test('main.js y configuracion.html soportan formato A4 sin marginsType obsoleto', () => {
    const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    const startGen = main.indexOf("ipcMain.handle('generar-pdf-factura'");
    const endGen = main.indexOf("ipcMain.handle('imprimir-pdf-factura'");
    assert.ok(startGen !== -1 && endGen > startGen);
    const blockGen = main.slice(startGen, endGen);

    assert.ok(blockGen.includes("marginType: 'none'"), 'generar-pdf-factura debe usar marginType: none');
    assert.ok(blockGen.includes('preferCSSPageSize: true'), 'generar-pdf-factura debe usar preferCSSPageSize: true');
    assert.ok(blockGen.includes("printOptions.pageSize = 'A4'"), 'generar-pdf-factura debe soportar pageSize A4');
    assert.equal(blockGen.includes('marginsType:'), false, 'No debe usar marginsType obsoleto de Electron antiguo');

    const startImp = endGen;
    const endImp = main.indexOf("ipcMain.handle('guardar-pdf-factura'");
    assert.ok(endImp > startImp);
    const blockImp = main.slice(startImp, endImp);
    assert.ok(blockImp.includes("printOptions.pageSize = 'A4'"), 'imprimir-pdf-factura debe soportar pageSize A4');
    assert.ok(blockImp.includes("dialogPrintOptions.pageSize = 'A4'"), 'dialogPrintOptions debe soportar pageSize A4');

    const cfgHtml = fs.readFileSync(path.join(ROOT, 'public/index_cajera/configuracion/configuracion.html'), 'utf8');
    assert.ok(cfgHtml.includes('<option value="A4">'), 'configuracion.html debe ofrecer opción A4');
});
