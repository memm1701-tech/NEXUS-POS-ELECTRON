(function (global) {
    'use strict';

    const MAX_CANTIDAD_STOCK = 1000000; // Máx. 6 dígitos enteros (< 1e6)
    const MAX_DIGITOS_ESCANER = 8;

    function generarReferenciaMovimiento(prefijo = 'MOV') {
        const limpio = String(prefijo || 'MOV').replace(/[^A-Za-z0-9_-]/g, '').toUpperCase() || 'MOV';
        try {
            if (global.crypto && typeof global.crypto.randomUUID === 'function') {
                return `${limpio}-${global.crypto.randomUUID()}`;
            }
        } catch (_) {}
        return `${limpio}-${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
    }

    function validarCantidad(rawValor, opciones = {}) {
        const {
            permitirCero = false,
            permitirNegativo = false,
            factor = 1,
            stockActual = null,
            multiplicadorAlerta = 10,
            umbralMinimoAlerta = 500
        } = opciones;

        if (rawValor === null || rawValor === undefined || String(rawValor).trim() === '') {
            return { valido: false, valor: NaN, valorFinal: NaN, error: 'Ingresa una cantidad válida.' };
        }

        const val = typeof rawValor === 'number' ? rawValor : Number(String(rawValor).trim().replace(',', '.'));
        if (!Number.isFinite(val)) {
            return { valido: false, valor: NaN, valorFinal: NaN, error: 'La cantidad debe ser un número válido.' };
        }

        if (!permitirNegativo && val < 0) {
            return { valido: false, valor: val, valorFinal: NaN, error: 'La cantidad no puede ser negativa.' };
        }

        if (!permitirCero && val === 0) {
            return { valido: false, valor: val, valorFinal: 0, error: 'La cantidad debe ser mayor a 0.' };
        }

        const factorNum = Number.isFinite(Number(factor)) && Number(factor) > 0 ? Number(factor) : 1;
        const valorFinal = Number((val * factorNum).toFixed(4));

        if (!Number.isFinite(valorFinal) || Math.abs(val) >= MAX_CANTIDAD_STOCK || Math.abs(valorFinal) >= MAX_CANTIDAD_STOCK) {
            return {
                valido: false,
                valor: val,
                valorFinal,
                error: 'Cantidad fuera de rango (máximo 6 dígitos enteros, menor a 1.000.000). Verifica que no hayas escaneado un código de barras.'
            };
        }

        let requiereConfirmacion = false;
        let motivoConfirmacion = null;
        if (stockActual !== null && stockActual !== undefined && Number.isFinite(Number(stockActual))) {
            const base = Math.abs(Number(stockActual));
            if (base > 0) {
                const limiteAlerta = Math.max(base * multiplicadorAlerta, umbralMinimoAlerta);
                if (Math.abs(valorFinal) > limiteAlerta) {
                    requiereConfirmacion = true;
                    motivoConfirmacion = `La cantidad total (${valorFinal}) supera en más de ${multiplicadorAlerta}x el stock actual (${base}). ¿Confirmas que es correcta?`;
                }
            } else if (Math.abs(valorFinal) >= 10000) {
                requiereConfirmacion = true;
                motivoConfirmacion = `La cantidad total (${valorFinal}) es muy alta para un producto sin stock previo. ¿Confirmas que es correcta?`;
            }
        }

        return { valido: true, valor: val, valorFinal, error: null, requiereConfirmacion, motivoConfirmacion };
    }

    function convertirFijarADelta(stockBase, stockObjetivo) {
        const base = Number.isFinite(Number(stockBase)) ? Number(stockBase) : 0;
        const objetivo = Number.isFinite(Number(stockObjetivo)) ? Number(stockObjetivo) : 0;
        const delta = Number((objetivo - base).toFixed(4));
        const sinCambios = Math.abs(delta) < 0.0001;
        return {
            stock_base: base,
            stock_objetivo: objetivo,
            delta,
            sinCambios,
            operacion: delta >= 0 ? 'SUMAR' : 'RESTAR',
            cantidad: Number(Math.abs(delta).toFixed(4)),
            tipo_movimiento: delta >= 0 ? 'AJUSTE_POSITIVO' : 'AJUSTE_NEGATIVO'
        };
    }

    function contarDigitosEnteros(str) {
        const limpio = String(str || '').trim().replace(/^[+-]/, '');
        const parteEntera = limpio.split(/[.,]/)[0] || '';
        return parteEntera.replace(/\D/g, '').length;
    }

    function protegerInputContraEscaner(inputEl, onRejected) {
        if (!inputEl || inputEl.dataset.scannerGuard === '1') return;
        inputEl.dataset.scannerGuard = '1';

        let marcasTeclas = [];
        const notificar = (msg) => {
            if (typeof onRejected === 'function') onRejected(msg);
        };

        inputEl.addEventListener('keydown', (e) => {
            const ahora = Date.now();
            if (/^\d$/.test(e.key)) {
                marcasTeclas = marcasTeclas.filter((t) => ahora - t < 600);
                marcasTeclas.push(ahora);
                return;
            }

            if (e.key === 'Enter') {
                const valorActual = String(inputEl.value || '').trim();
                const digitosEnteros = contarDigitosEnteros(valorActual);
                const rafagaRapida = (() => {
                    if (marcasTeclas.length <= MAX_DIGITOS_ESCANER) return false;
                    let sumaIntervalos = 0;
                    for (let i = 1; i < marcasTeclas.length; i++) {
                        sumaIntervalos += (marcasTeclas[i] - marcasTeclas[i - 1]);
                    }
                    const promedio = sumaIntervalos / (marcasTeclas.length - 1);
                    return promedio < 45;
                })();

                marcasTeclas = [];

                if (digitosEnteros > MAX_DIGITOS_ESCANER || rafagaRapida) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    inputEl.value = '';
                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                    notificar('Se bloqueó una lectura de escáner de código de barras en el campo de cantidad.');
                }
                return;
            }

            if (e.key !== 'Shift' && e.key !== 'Tab') {
                marcasTeclas = [];
            }
        }, true);

        inputEl.addEventListener('paste', (e) => {
            try {
                const texto = (e.clipboardData || global.clipboardData).getData('text') || '';
                if (contarDigitosEnteros(texto) > MAX_DIGITOS_ESCANER) {
                    e.preventDefault();
                    notificar('No se permite pegar códigos de barras ni valores mayores a 6 dígitos en la cantidad.');
                }
            } catch (_) {}
        });
    }

    global.NexusValidacionStock = {
        MAX_CANTIDAD_STOCK,
        MAX_DIGITOS_ESCANER,
        generarReferenciaMovimiento,
        validarCantidad,
        convertirFijarADelta,
        protegerInputContraEscaner
    };
})(window);
