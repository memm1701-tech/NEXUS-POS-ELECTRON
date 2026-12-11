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

test('Los vueltos no se borran al cerrar/reabrir el modal, fallar por cliente faltante o presionar F2 con el modal abierto', async () => {
    const env = createFacturacionTestEnv();
    const { window, document, mountView, savedSales } = env;

    window.nexusAPI.obtenerConfiguracionCajera = async (k) => {
        if (k === 'cambio_fijado') {
            return JSON.stringify([
                { id: '1', nombre: 'Efectivo Bs', moneda: 'BS' },
                { id: '2', nombre: 'Dolares', moneda: 'USD' },
            ]);
        }
        return '[]';
    };

    mountView();
    await tick(250);

    // Total = 30 Bs (P1=10 + P2=20)
    const bc = document.getElementById('barcode-search');
    for (const code of ['1001', '1002']) {
        bc.value = code;
        bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await tick(25);
    }

    // 1. Abrir modal SIN cliente seleccionado
    window.openPaymentModal();
    await tick(50);

    // Pagar con $5 (250 Bs a tasa 50) y dar vuelto de 100 Bs + $2
    const dolarInput = document.getElementById('pago-2-amount');
    assert.ok(dolarInput, 'Debe existir input de Dolares');
    dolarInput.value = '5';
    dolarInput.dispatchEvent(new window.Event('input', { bubbles: true }));

    const vueltoInputs1 = document.querySelectorAll('.vuelto-input');
    assert.equal(vueltoInputs1.length, 2, 'Deben cargarse los 2 métodos de vuelto fijados');
    vueltoInputs1[0].value = '100';
    vueltoInputs1[0].dispatchEvent(new window.Event('input', { bubbles: true }));
    vueltoInputs1[1].value = '2';
    vueltoInputs1[1].dispatchEvent(new window.Event('input', { bubbles: true }));

    // 2. Intentar confirmar sin cliente (F3) -> falla y NO debe borrar vueltos
    await window.processSale();
    assert.equal(savedSales.length, 0);

    // 3. Cerrar modal, seleccionar cliente y reabrir modal con F2
    window.closePaymentModal();
    window.GestorClientes.selectedCustomer = { nombre: 'Roderic Test', rif: 'V-32349206' };
    window.openPaymentModal();
    await tick(50);

    // 4. Presionar F2 accidentalmente con el modal ya abierto -> NO debe borrar vueltos
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    await tick(50);

    const vueltoInputs2 = document.querySelectorAll('.vuelto-input');
    assert.equal(vueltoInputs2[0].value, '100', 'Vuelto en Bs debe conservarse tras cerrar/reabrir y F2');
    assert.equal(vueltoInputs2[1].value, '2', 'Vuelto en USD debe conservarse tras cerrar/reabrir y F2');

    await window.processSale();
    assert.equal(savedSales.length, 1);
    const pagosGuardados = JSON.parse(savedSales[0].metodo_pago);
    assert.equal(pagosGuardados['2'], 5);
    assert.equal(pagosGuardados['vuelto_1'], 100);
    assert.equal(pagosGuardados['vuelto_2'], 2);

    window.__limpiarVistaActiva();
});

test('historial_de_ventas traduce vueltos con su método y filtra por rango de fechas en hora Caracas sin desfase UTC', async () => {
    const histPath = path.resolve(__dirname, '../public/index_inicio_admin/movimientos_de_caja/historial_de_ventas.html');
    const histHtml = fs.readFileSync(histPath, 'utf8');
    const dom = new JSDOM(histHtml, {
        url: 'http://127.0.0.1:3000/historial_de_ventas.html',
        runScripts: 'outside-only',
    });
    const { window } = dom;
    const { document } = window;

    const mockVentas = [
        {
            id: 'VTA-1',
            numero_factura: 'TICK-00000933',
            cliente_nombre: 'Roderic Aular',
            cliente_rif: 'V-32349206',
            cashier_id: 'Local1 Caja1',
            monto_total: 2924.54,
            fecha_emision: '2026-12-09 14:04:50',
            metodo_pago: JSON.stringify({ '1000005': 5, 'vuelto_1000001': 800, 'vuelto_1000005': 1 }),
            datos_json: JSON.stringify({ productos: [] }),
        },
        {
            id: 'VTA-2',
            numero_factura: 'TICK-00000946',
            cliente_nombre: 'Ana Leon',
            cliente_rif: 'V-18412661',
            cashier_id: 'Local1 Caja1',
            monto_total: 2627.53,
            // 2026-12-10T01:30:00.000Z equivale a 2026-12-09 21:30:00 en Caracas (UTC-4)
            fecha_emision: '2026-12-10T01:30:00.000Z',
            metodo_pago: JSON.stringify({ '1000001': 2700, 'vuelto_1000001': 50 }),
            datos_json: JSON.stringify({ productos: [] }),
        },
        {
            id: 'VTA-3',
            numero_factura: 'TICK-00000900',
            cliente_nombre: 'Dia Anterior',
            cliente_rif: 'V-10000001',
            cashier_id: 'Local1 Caja1',
            monto_total: 100,
            fecha_emision: '2026-12-08 23:50:00',
            metodo_pago: JSON.stringify({ '1000001': 100 }),
            datos_json: JSON.stringify({ productos: [] }),
        },
    ];

    window.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/api/maestro/metodos-pago')) {
            return {
                ok: true,
                json: async () => ({
                    data: [
                        { id: '1000001', nombre: 'Efectivo', tipo_moneda: 'BS' },
                        { id: '1000005', nombre: 'Dólares Físicos', tipo_moneda: 'USD' },
                        { id: '1000099', nombre: 'Zinli Especial', tipo_moneda: 'USD' },
                    ],
                }),
            };
        }
        if (u.includes('/api/maestro/ventas/')) {
            return { ok: true, json: async () => mockVentas };
        }
        return { ok: true, json: async () => ({}) };
    };

    window.nexusAPI = {
        obtenerSesionLocal: async () => ({ uid: 'admin-1', companyId: 'EMP-1', branchId: 'SUC-1', role: 'admin' }),
        obtenerIpMaestro: async () => '127.0.0.1',
        obtenerMetodosPagoLocal: async () => [],
        obtenerUsuariosLocales: async () => [],
        obtenerSucursalesLocal: async () => [{ id: 'SUC-1', nombre: 'Sucursal 1', company_id: 'EMP-1' }],
    };

    const scripts = extractInlineScripts(histHtml);
    for (const s of scripts) {
        const wrapped = s.isModule ? `(async () => {\n${s.code}\n})();` : s.code;
        await vm.runInContext(wrapped, dom.getInternalVMContext());
    }
    await tick(100);

    // Filtrar exactamente el 2026-12-09 (mismo día Desde/Hasta)
    document.getElementById('date-from').value = '2026-12-09';
    document.getElementById('date-to').value = '2026-12-09';
    window.renderSalesTable();

    const rows = document.querySelectorAll('#sales-history-body tr.sale-row');
    assert.equal(rows.length, 2, 'Deben mostrarse exactamente las 2 ventas del 09/12/2026 en Caracas y excluirse la del 08/12');

    const bodyText = document.getElementById('sales-history-body').textContent;
    assert.ok(bodyText.includes('Vuelto Efectivo'), 'Debe traducir vuelto_1000001 como Vuelto Efectivo');
    assert.ok(bodyText.includes('Vuelto Dólares Físicos'), 'Debe traducir vuelto_1000005 como Vuelto Dólares Físicos');
    assert.equal(bodyText.includes('vuelto_1000001'), false, 'No debe mostrar identificadores crudos vuelto_');

    // Verificar neto en USD de Roderic ($5 - $1 vuelto = $4.00)
    const rodericRow = document.getElementById('sale-row-VTA-1');
    assert.ok(rodericRow.textContent.includes('$ 4.00'), 'TOTAL (USD) debe descontar el vuelto entregado en USD');

    // Verificar detalle al seleccionar la venta
    window.displaySaleDetails('VTA-1');
    const detailText = document.getElementById('sale-detail-content').textContent;
    assert.ok(detailText.includes('Vuelto Efectivo:'));
    assert.ok(detailText.includes('Vuelto Dólares Físicos:'));
});

test('Recordatorio fijo azul cielo aparece solo con productos sin cliente, permanece debajo de messageBox y desaparece al seleccionar cliente o vaciar carrito', async () => {
    const env = createFacturacionTestEnv();
    const { window, document, mountView } = env;

    mountView();
    await tick(250);

    // 1. Carrito vacío sin cliente -> no debe mostrarse
    assert.equal(document.getElementById('reminder-cliente-box'), null);

    // 2. Escanear producto sin cliente -> aparece fijo en azul cielo
    const bc = document.getElementById('barcode-search');
    bc.value = '1001';
    bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(30);

    const rem1 = document.getElementById('reminder-cliente-box');
    assert.ok(rem1, 'Debe mostrarse el recordatorio fijo cuando hay productos y no hay cliente');
    assert.equal(rem1.textContent, 'Recuerda que no has seleccionado un cliente');
    assert.ok(rem1.className.includes('bg-sky-500'));
    assert.equal(rem1.style.zIndex, '10000005');

    // 3. Si aparece un mensaje emergente (messageBox), queda encima (zIndex mayor) y el recordatorio debajo
    window.openPaymentModal();
    await tick(30);
    const pago1 = document.getElementById('pago-1-amount');
    pago1.value = '10';
    pago1.dispatchEvent(new window.Event('input', { bubbles: true }));
    await window.processSale();
    const msgBox = document.getElementById('message-box');
    assert.ok(msgBox && msgBox.classList.contains('opacity-100'), 'messageBox debe mostrarse');
    assert.ok(Number(msgBox.style.zIndex) > Number(rem1.style.zIndex), 'messageBox debe quedar por encima del recordatorio azul');
    window.closePaymentModal();

    // 4. Seleccionar cliente -> desaparece inmediatamente
    window.GestorClientes.seleccionarCliente({ nombre: 'Cliente Prueba', rif: 'V-12345678' });
    assert.equal(document.getElementById('reminder-cliente-box'), null);

    // 5. Deseleccionar cliente con productos aún en carrito -> vuelve a aparecer
    window.GestorClientes.limpiarSeleccion();
    const rem2 = document.getElementById('reminder-cliente-box');
    assert.ok(rem2, 'Debe reaparecer si se quita el cliente y quedan productos en carrito');

    // 6. Vaciar carrito -> desaparece
    window.clearCart(true);
    assert.equal(document.getElementById('reminder-cliente-box'), null);

    // 7. Re-agregar sin cliente y desmontar vista -> limpieza al desmontar
    bc.value = '1002';
    bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(30);
    assert.ok(document.getElementById('reminder-cliente-box'));
    window.__limpiarVistaActiva();
    assert.equal(document.getElementById('reminder-cliente-box'), null);
});

test('Cobro de deuda (PAGO-DEUDA) en FISCAL_HKA emite Documento No Fiscal (800/810), usa correlativo TICKET_NO_FISCAL, no cobra IGTF y registra abono', async () => {
    const env = createFacturacionTestEnv();
    const { window, document, mountView, savedSales } = env;

    const tiposCorrelativo = [];
    const tramasEnviadas = [];
    const abonosRegistrados = [];

    const origObtenerCfg = window.nexusAPI.obtenerConfiguracion;
    window.nexusAPI.obtenerConfiguracion = async (k) => {
        if (k === 'config_factura') {
            return JSON.stringify({
                tipoImpresora: 'TERMICA',
                impresoraSeleccionada: 'HKA-TEST',
                tamañoImpresora: '80',
                tipo_emision: 'FISCAL_HKA',
                puerto_com_fiscal: 'COM99',
                enableMulticurrency: true,
                enablePrinter: true,
            });
        }
        return origObtenerCfg(k);
    };
    window.nexusAPI.leerConfiguracionMaestra = async (k) => (k === 'es_contribuyente_especial' ? 'true' : null);
    window.nexusAPI.consultarModeloFiscal = async () => ({ success: true, soportaDebitoND: true });
    window.nexusAPI.buscarProductoPorCodigo = async (c) => {
        if (String(c) === 'DEUDA') {
            return {
                id: 'PAGO-DEUDA',
                producto_ID: 'PAGO-DEUDA',
                codigo: 'DEUDA',
                nombre: 'ABONO: FAC-001 - Cliente Deudor',
                cliente_rif: 'V-12345678',
                cliente_nombre: 'Cliente Deudor',
                factura_nro: 'FAC-001',
                precio: 250,
                precio_venta: 250,
                tasaIva: 0,
                tipo_alicuota: '0',
                moneda: 'BS',
                unit: 'UN',
                status: 1,
            };
        }
        return null;
    };
    window.nexusAPI.obtenerProximoCorrelativo = async (tipo) => {
        tiposCorrelativo.push(tipo);
        return { formato: `TICK-00000055` };
    };
    window.nexusAPI.consultarEstadoFiscal = async () => ({ success: true });
    window.nexusAPI.emitirTramasHKA = async (tramas) => {
        tramasEnviadas.push(tramas);
        return { success: true, noFiscal: true, numeroFactura: null, serialImpresora: null };
    };
    window.nexusAPI.registrarAbonoMaestro = async (abono) => {
        abonosRegistrados.push(abono);
        return { exito: true };
    };

    mountView();
    await tick(250);

    // Simular abono de deuda agregado al carrito (Bs 250 = $5 a tasa 50)
    const bc = document.getElementById('barcode-search');
    bc.value = 'DEUDA';
    bc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(40);
    window.GestorClientes.seleccionarCliente({ nombre: 'Cliente Deudor', rif: 'V-12345678' });

    window.openPaymentModal();
    await tick(30);

    // Pagar el abono en USD ($5) siendo SPE: NO debe sumar 3% IGTF al recibo de abono
    const dolarInput = document.getElementById('pago-2-amount');
    dolarInput.value = '5';
    dolarInput.dispatchEvent(new window.Event('input', { bubbles: true }));

    await window.processSale();

    assert.deepEqual(tiposCorrelativo, ['TICKET_NO_FISCAL'], 'No debe consumir correlativo fiscal FIS- para abonos');
    assert.equal(tramasEnviadas.length, 1, 'Debe imprimir en la impresora fiscal como Documento No Fiscal');
    assert.equal(tramasEnviadas[0][0], '800', 'Debe abrir Documento No Fiscal HKA (800)');
    assert.equal(tramasEnviadas[0][tramasEnviadas[0].length - 1], '810', 'Debe cerrar Documento No Fiscal HKA (810)');
    assert.equal(savedSales.length, 1);
    assert.equal(savedSales[0].numero_control, 'NO-FISCAL-DNF');
    assert.equal(savedSales[0].monto_igtf, 0, 'No debe calcular IGTF fiscal sobre recibo de abono');
    assert.equal(savedSales[0].monto_iva, 0);
    const datosJson = JSON.parse(savedSales[0].datos_json);
    assert.equal(datosJson.es_abono_deuda, true);
    assert.equal(abonosRegistrados.length, 1);
    assert.equal(abonosRegistrados[0].monto_bs, 250);

    window.__limpiarVistaActiva();
});
