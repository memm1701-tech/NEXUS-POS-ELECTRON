'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const FACTURACION_PATH = path.resolve(__dirname, '../public/index_cajera/punto-de-venta/facturacion.html');
const FACTURACION_HTML = fs.readFileSync(FACTURACION_PATH, 'utf8');

function extractInlineScripts(html) {
    const scripts = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
        const attrs = m[1] || '';
        if (/\bsrc\s*=/.test(attrs)) continue;
        const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);
        scripts.push({ code: m[2], isModule });
    }
    return scripts;
}

function createFacturacionTestEnv() {
    const htmlBodyOnly = FACTURACION_HTML
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*>/gi, '');

    const dom = new JSDOM(`<!DOCTYPE html><html><head></head><body><div id="dynamic-content-area"></div></body></html>`, {
        url: 'http://127.0.0.1:3000/inicio_cajera.html',
        runScripts: 'outside-only',
        pretendToBeVisual: true,
    });

    const { window } = dom;
    const { document } = window;

    const printedTickets = [];
    const savedSales = [];
    const stockDeductions = [];
    const activeSignals = [];
    let correlativoCounter = 1;

    // Spy on AbortController so we verify abort on unmount
    const OrigAbortController = window.AbortController;
    window.AbortController = class SpyAbortController extends OrigAbortController {
        constructor() {
            super();
            activeSignals.push(this.signal);
        }
    };

    window.EventSource = class MockEventSource {
        constructor() {}
        close() {}
    };

    window.fetch = async (url) => {
        if (String(url).includes('/api/maestro/metodos-pago')) {
            return {
                ok: true,
                json: async () => ({
                    data: [
                        { id: '1', nombre: 'Efectivo Bs', tipo_moneda: 'BS', activo: 1, flag_impresora: '01' },
                        { id: '2', nombre: 'Dolares', tipo_moneda: 'USD', activo: 1, flag_impresora: '02' },
                    ],
                }),
            };
        }
        return { ok: true, json: async () => ({}) };
    };

    const configMap = {
        config_factura: JSON.stringify({
            tipoImpresora: 'TERMICA',
            impresoraSeleccionada: 'POS-80',
            tamañoImpresora: '80',
            tipo_emision: 'TICKET_NO_FISCAL',
            enableMulticurrency: true,
            enablePrinter: true,
            encabezadoFactura: { line1: 'COMERCIAL TEST', line2: 'SUCURSAL 1', line3: 'J-12345678-9' },
        }),
        habilitar_impresion: 'true',
        config_bascula: JSON.stringify({ enableScale: false }),
        config_auto_productos: '[]',
        TASA_BCV: '50',
    };

    const mockProducts = [
        { id: 'P1', producto_ID: 'P1', codigo: '1001', nombre: 'JABON PANELA', precio: 10, precio_venta: 10, precio_compra: 6, moneda: 'BS', tipo_alicuota: '0', unit: 'UN', status: 1 },
        { id: 'P2', producto_ID: 'P2', codigo: '1002', nombre: 'CREMA DENTAL', precio: 20, precio_venta: 20, precio_compra: 12, moneda: 'BS', tipo_alicuota: '0', unit: 'UN', status: 1 },
        { id: 'P3', producto_ID: 'P3', codigo: '1003', nombre: 'ARROZ 1KG', precio: 30, precio_venta: 30, precio_compra: 20, moneda: 'BS', tipo_alicuota: '0', unit: 'UN', status: 1 },
        { id: 'P4', producto_ID: 'P4', codigo: '1004', nombre: 'AZUCAR 1KG', precio: 40, precio_venta: 40, precio_compra: 25, moneda: 'BS', tipo_alicuota: '0', unit: 'UN', status: 1 },
        { id: 'P5', producto_ID: 'P5', codigo: '1005', nombre: 'ACEITE 1L', precio: 50, precio_venta: 50, precio_compra: 35, moneda: 'BS', tipo_alicuota: '0', unit: 'UN', status: 1 },
    ];

    window.nexusAPI = {
        obtenerSesionLocal: async () => ({ uid: 'cajera-1', companyId: 'EMP-1', branchId: 'SUC-1', role: 'cashier' }),
        obtenerConfiguracion: async (k) => (k in configMap ? configMap[k] : null),
        obtenerConfiguracionFiscal: async () => ({ iva_exento: 0, iva_general: 16, iva_reducido: 8, iva_anadida: 31, igtf_porcentaje: 3 }),
        leerConfiguracionMaestra: async () => null,
        obtenerIpMaestro: async () => '127.0.0.1',
        obtenerConfigServer: async () => ({ isServer: true, serverIP: '127.0.0.1' }),
        obtenerProductosLocal: async () => mockProducts,
        obtenerProductosPaginados: async () => ({ items: mockProducts, total: mockProducts.length }),
        buscarProductosLocal: async (q) => mockProducts.filter(p => p.nombre.toLowerCase().includes(String(q).toLowerCase())),
        buscarProductoPorCodigo: async (c) => mockProducts.find(p => p.codigo === String(c) || p.id === String(c)) || null,
        obtenerCategoriasLocal: async () => [],
        obtenerClientesLocal: async () => [],
        buscarClienteLocal: async () => null,
        obtenerBorradoresMaestro: async () => [],
        obtenerInventarioSucursal: async () => mockProducts.map(p => ({ producto_id: p.id, stock: 100 })),
        obtenerProximoCorrelativo: async () => ({ formato: `TICK-${String(correlativoCounter++).padStart(8, '0')}` }),
        verificarYDescontarStockMaestro: async (payload) => {
            stockDeductions.push(JSON.parse(JSON.stringify(payload)));
            return { exito: true };
        },
        guardarVentaLocal: async (sale) => {
            savedSales.push(JSON.parse(JSON.stringify(sale)));
            return { success: true };
        },
        reconciliarVentasMaestro: async () => ({}),
        sincronizarVentasServidor: async () => ({}),
        imprimirTextoLibre: async (texto, impresora) => {
            printedTickets.push({ texto, impresora });
            return { exito: true };
        },
        obtenerConfiguracionCajera: async () => '[]',
        guardarConfiguracionCajera: async () => ({ success: true }),
        onProductosCambiados: () => {},
        onHkaAuthLog: () => {},
        onPesoRecibido: () => {},
        iniciarLecturaPuerto: () => {},
        obtenerMetodosPagoLocal: async () => [
            { id: '1', nombre: 'Efectivo Bs', tipo_moneda: 'BS', activo: 1, flag_impresora: '01' },
        ],
    };

    const scripts = extractInlineScripts(FACTURACION_HTML);

    function mountView() {
        if (typeof window.__limpiarVistaActiva === 'function') {
            window.__limpiarVistaActiva();
        }
        const area = document.getElementById('dynamic-content-area');
        area.innerHTML = htmlBodyOnly;
        for (const s of scripts) {
            const wrapped = s.isModule ? `(() => {\n${s.code}\n})();` : s.code;
            vm.runInContext(wrapped, dom.getInternalVMContext());
        }
    }

    return {
        window,
        document,
        mountView,
        printedTickets,
        savedSales,
        stockDeductions,
        activeSignals,
        mockProducts,
    };
}

const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

test('Recargar facturacion.html múltiples veces limpia listeners previos y evita carritos zombi', async () => {
    const env = createFacturacionTestEnv();
    const { window, document, mountView, activeSignals, printedTickets, savedSales, stockDeductions, mockProducts } = env;

    // Montaje #1
    mountView();
    await tick(250);
    assert.equal(document.querySelectorAll('#facturacion-dynamic-styles').length, 1);

    // Agregar 5 productos en la instancia #1
    for (const prod of mockProducts) {
        await window.addItemWithProduct?.(prod) || null;
    }
    // Usar flujo real de UI: buscar/escanear por teclado o input
    const bc = document.getElementById('barcode-search');
    for (const prod of mockProducts) {
        bc.value = prod.codigo;
        bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await tick(25);
    }
    assert.equal(window.getCartLength(), 5);
    assert.equal(window.exactTotalBs, 150);

    // Simular navegación a otra vista y regreso (Montaje #2 y #3)
    const signal1 = activeSignals[0];
    assert.equal(signal1.aborted, false);

    mountView();
    await tick(250);
    assert.equal(signal1.aborted, true, 'El AbortController de la instancia #1 debe abortarse al desmontar');
    assert.equal(document.querySelectorAll('#facturacion-dynamic-styles').length, 1, 'No debe duplicar <style> en document.head');
    assert.equal(window.getCartLength(), 0, 'El carrito nuevo debe iniciar vacío');
    assert.equal(window.exactTotalBs, 0);

    const signal2 = activeSignals[1];
    mountView();
    await tick(250);
    assert.equal(signal2.aborted, true, 'El AbortController de la instancia #2 debe abortarse al remontar');

    // En la instancia #3 agregamos SOLO 2 productos (P1=10, P2=20 -> Total 30)
    const bc3 = document.getElementById('barcode-search');
    bc3.value = '1001';
    bc3.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(25);
    bc3.value = '1002';
    bc3.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(25);

    assert.equal(window.getCartLength(), 2);
    assert.equal(window.exactTotalBs, 30);

    // Cobrar venta en instancia #3: debe guardar, descontar e imprimir los 2 productos exactos
    window.GestorClientes.selectedCustomer = { nombre: 'Cliente Prueba', rif: 'V-12345678' };
    window.openPaymentModal();
    const efectivoInput = document.getElementById('pago-1-amount');
    assert.ok(efectivoInput, 'Debe existir input de pago dinámico');
    efectivoInput.value = '30';
    efectivoInput.dispatchEvent(new window.Event('input', { bubbles: true }));

    await window.processSale();

    assert.equal(savedSales.length, 1);
    assert.equal(savedSales[0].items.length, 2);
    assert.equal(savedSales[0].monto_total, 30);
    assert.equal(stockDeductions.length, 1);
    assert.equal(stockDeductions[0].items.length, 2);
    assert.equal(printedTickets.length, 1);
    assert.ok(printedTickets[0].texto.includes('JABON PANELA'));
    assert.ok(printedTickets[0].texto.includes('CREMA DENTAL'));
    assert.equal(printedTickets[0].texto.includes('ACEITE 1L'), false);

    // Tras procesar la venta, el carrito debe quedar limpio y un nuevo escaneo NO debe resucitar los 5 items viejos
    assert.equal(window.getCartLength(), 0);
    bc3.value = '1003';
    bc3.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(25);
    assert.equal(window.getCartLength(), 1, 'Al escanear después de vender solo debe quedar el producto recién escaneado');
    assert.equal(window.exactTotalBs, 30);

    // Limpiar para cerrar timers pendientes
    window.__limpiarVistaActiva();
});

test('printInvoice(saleData) imprime estrictamente saleData.items aunque cart cambie o esté vacío, e invalida ID al editar carrito', async () => {
    const env = createFacturacionTestEnv();
    const { window, document, mountView, printedTickets, savedSales, stockDeductions } = env;

    mountView();
    await tick(250);

    // Agregar 3 productos y cobrar
    const bc = document.getElementById('barcode-search');
    for (const code of ['1001', '1002', '1003']) {
        bc.value = code;
        bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await tick(25);
    }
    assert.equal(window.getCartLength(), 3);
    assert.equal(window.exactTotalBs, 60);

    // Simular currentProcessingSaleId previo que debe invalidarse al editar cantidad
    window.currentProcessingSaleId = 'VTA-PREV-999';
    window.updateCartItemQuantity(0, 2); // P1 x2 -> 20 + 20 + 30 = 70
    assert.equal(window.currentProcessingSaleId, null, 'Editar cantidad del carrito debe invalidar currentProcessingSaleId');
    assert.equal(window.exactTotalBs, 70);

    window.GestorClientes.selectedCustomer = { nombre: 'Cliente Prueba', rif: 'V-99999999' };
    window.openPaymentModal();
    const efectivoInput = document.getElementById('pago-1-amount');
    efectivoInput.value = '70';
    efectivoInput.dispatchEvent(new window.Event('input', { bubbles: true }));

    // Disparar dos llamadas concurrentes a processSale(): solo debe ejecutarse 1
    await Promise.all([window.processSale(), window.processSale()]);
    assert.equal(savedSales.length, 1, 'No debe permitir doble ejecución concurrente de processSale');
    assert.equal(stockDeductions.length, 1);
    assert.equal(savedSales[0].items.length, 3);
    assert.equal(savedSales[0].monto_total, 70);

    // Ahora el carrito está vacío, pero reimprimir un saleData explícito debe imprimir sus ítems y no fallar
    printedTickets.length = 0;
    await window.printInvoice({
        numero_factura: 'TICK-00000099',
        numero_control: 'MAESTRO-001',
        cliente_nombre: 'Reimpreso Test',
        cliente_rif: 'V-11111111',
        items: [
            { id: 'P4', nombre: 'AZUCAR 1KG', cantidad: 1, precio: 40, tasaIva: 0, moneda: 'BS' },
            { id: 'P5', nombre: 'ACEITE 1L', cantidad: 1, precio: 50, tasaIva: 0, moneda: 'BS' },
        ],
    });
    assert.equal(printedTickets.length, 1);
    assert.ok(printedTickets[0].texto.includes('AZUCAR 1KG'));
    assert.ok(printedTickets[0].texto.includes('ACEITE 1L'));
    assert.equal(printedTickets[0].texto.includes('JABON PANELA'), false);

    window.__limpiarVistaActiva();
});

test('habilitar_impresion=false omite impresión tras vender, y Nota de Crédito fallida restaura carrito original', async () => {
    const env = createFacturacionTestEnv();
    const { window, document, mountView, printedTickets, savedSales } = env;

    // Deshabilitar impresión vía mock de nexusAPI.obtenerConfiguracion
    const origObtenerCfg = window.nexusAPI.obtenerConfiguracion;
    window.nexusAPI.obtenerConfiguracion = async (k) => (k === 'habilitar_impresion' ? 'false' : origObtenerCfg(k));

    mountView();
    await tick(250);

    const bc = document.getElementById('barcode-search');
    bc.value = '1001';
    bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(25);

    window.GestorClientes.selectedCustomer = { nombre: 'Cliente Sin Print', rif: 'V-22222222' };
    window.openPaymentModal();
    const efectivoInput = document.getElementById('pago-1-amount');
    efectivoInput.value = '10';
    efectivoInput.dispatchEvent(new window.Event('input', { bubbles: true }));

    await window.processSale();
    assert.equal(savedSales.length, 1, 'La venta debe guardarse aunque la impresión esté deshabilitada');
    assert.equal(printedTickets.length, 0, 'No debe imprimir cuando habilitar_impresion es false');

    // Simular fallo en Nota de Crédito y verificar restauración del carrito
    window.modoOperacion = 'NOTA_CREDITO';
    window.facturaOriginalAfectada = {
        numero_factura: 'TICK-00000001',
        cliente_rif: 'V-22222222',
        cliente_nombre: 'Cliente NC',
        datos_json: JSON.stringify({
            cliente: { nombre: 'Cliente NC', rif: 'V-22222222' },
            productos: [
                { id: 'P1', nombre: 'JABON PANELA', codigo: '1001', cantidad: 1, precio: 10, tasaIva: 0, moneda: 'BS' },
                { id: 'P2', nombre: 'CREMA DENTAL', codigo: '1002', cantidad: 1, precio: 20, tasaIva: 0, moneda: 'BS' },
            ],
        }),
    };
    window.iniciarModoNotaCredito();
    assert.equal(window.getCartLength(), 2);
    // Eliminar P1 para simular devolución de P1 y quedarse con P2
    window.removeItemFromCart(0, true);
    assert.equal(window.getCartLength(), 1);

    // Forzar error al guardar venta en BD para verificar rollback de cart en catch
    window.nexusAPI.guardarVentaLocal = async () => ({ error: 'Fallo simulado de BD' });
    window.GestorClientes.selectedCustomer = { nombre: 'Cliente NC', rif: 'V-22222222' };
    await window.processSale();
    assert.equal(window.getCartLength(), 1, 'Si falla la NC, el carrito debe restaurarse a originalCartBackup (1 ítem)');
    assert.equal(window.isProcessingSale, false);

    window.__limpiarVistaActiva();
});
