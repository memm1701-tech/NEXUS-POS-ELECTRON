# CUADERNO MAESTRO DE INVESTIGACIÓN Y BATALLA: INTEGRACIÓN MÁQUINA FISCAL CG (CGTECHS) EN NEXUS POS

> **Documento de Referencia Permanente para Agentes e Integradores de NEXUS POS**
> **Marca / Modelo:** CGtechs C.A. (`J-50714244-2`) · Modelo **CG**
> **Fuentes Oficiales Escaneadas al 100%:**
> 1. `manual-maquina-fiscal-cg.pdf` — *Manual de Usuario, Técnico, Descriptivo y de Mantenimiento (Versión 1.1.0 / Portada 1.1.1, noviembre de 2026, 45 páginas)*.
> 2. `Guía para integradores POS · Emulador CG.pdf` — *Guía oficial de conexión y pruebas con `cgemu` (9 páginas, `https://cgtechs-emulador.gitlab.io/cgemu/guia.html`)*.
> 3. **Auditoría Exhaustiva del Código Fuente NEXUS POS:** `main.js` (38.877 líneas), `preload.js` (319 líneas), `server.js`, `public/index_cajera/punto-de-venta/facturacion.html` (27.835 líneas), `cierre_de_caja.html`, `configuracion_fiscal.html`, `configuracion.html`, `gestion_de_gastos.html` y `gestion_de_ingresos.html`.

---

## ÍNDICE GENERAL DEL CUADERNO

1. **[PARTE I — Especificación Física, Operativa y Emulador de la Máquina Fiscal CG](#parte-i--especificación-física-operativa-y-emulador-de-la-máquina-fiscal-cg)**
   - 1.1. Conceptos Fiscales, Memorias y Reglas SENIAT
   - 1.2. Especificaciones Técnicas de Hardware, Sensores y Panel de LEDs
   - 1.3. Secuencia de Arranque, Regla de las 24 Horas (Reporte Z) y Recuperación ante Cortes Eléctricos
   - 1.4. Medios de Comunicación y Regla Crítica de Exclusividad de Canal
   - 1.5. Guía Completa del Emulador Oficial (`cgemu`) para Windows, Red/Android y Puerto Serial Virtual (`com0com`)
2. **[PARTE II — Diccionario Completo del Protocolo JSON CG y Mapa de Errores](#parte-ii--diccionario-completo-del-protocolo-json-cg-y-mapa-de-errores)**
   - 2.1. Reglas Generales de Trama, Tipos de Datos y Decimales Implícitos
   - 2.2. Estructura Estándar de Petición, Respuesta Exitosa y Respuesta de Error
   - 2.3. Rutas del Servidor REST HTTP (`/` y `/cg`)
   - 2.4. Comandos de Configuración (`confPMTS`, `confChangePMTS`)
   - 2.5. Comandos de Consulta (`querySerial`, `queryFirmware`, `queryStatus` `normal` y `doc_counters`)
   - 2.6. Comandos de Emisión de Documentos Fiscales (`openF`, `openNc`, `openNd`, `printQR`, `addText`, `addItem` + Tabla IVA, `printBar`, `addPay`, `queryPayments`, `queryPMTS`, `closeF`, `cancelF`, `discount`)
   - 2.7. Comandos de Emisión de Documentos No Fiscales (`openNf`, `addTextNf`, `closeNf`)
   - 2.8. Comandos de Reportes No Fiscales y Fiscales (`rptX`, `rptZ`, `rptF`, `rptA`)
   - 2.9. Anexo A Íntegro — Mapa Oficial de Errores (Códigos 1 al 117) y Clasificación para el POS
3. **[PARTE III — Análisis del Campo de Batalla: Arquitectura Fiscal Actual en NEXUS POS (HKA vs CG)](#parte-iii--análisis-del-campo-de-batalla-arquitectura-fiscal-actual-en-nexus-pos-hka-vs-cg)**
   - 3.1. Inventario Completo de Archivos, Funciones, Líneas e IPCs Fiscales Actuales
   - 3.2. Radiografía del Flujo Actual `FISCAL_HKA` (De la Configuración al Libro de Ventas)
   - 3.3. Matriz Comparativa Directa: Protocolo HKA (TFHKA Binario) vs Protocolo CG (JSON)
   - 3.4. Las 7 Trampas Críticas Detectadas (Puntos donde una integración ingenua fallaría)
4. **[PARTE IV — Plan Maestro de Integración ("Orden de Batalla" por Bloques)](#parte-iv--plan-maestro-de-integración-orden-de-batalla-por-bloques)**
   - 4.1. Estrategia de Coexistencia Limpia (`FISCAL_CG` + Reutilización Transparente de BD y Libro de Ventas)
   - 4.2. Arquitectura del **BLOQUE ÚNICO CG en `main.js`** (Transporte Triple Serial/REST/TCP, Mutex, Auto-Rollback `cancelF` y Handlers IPC)
   - 4.3. Arquitectura del **BLOQUE ÚNICO CG en `facturacion.html`** (Constructores de Payload JSON y los 8 Puntos de Enganche)
   - 4.4. Enganches Exactos en `preload.js`, `configuracion_fiscal.html`, `cierre_de_caja.html`, `gestion_de_gastos.html`, `gestion_de_ingresos.html` y `server.js`
   - 4.5. Recetario Completo de Secuencias JSON Paso a Paso (Casos Reales de Facturación)
   - 4.6. Plan de Pruebas y Certificación contra el Emulador `cgemu`

---

# PARTE I — Especificación Física, Operativa y Emulador de la Máquina Fiscal CG

## 1.1. Conceptos Fiscales, Memorias y Reglas SENIAT

La **Máquina Fiscal CG** (fabricante **CGtechs, C.A.**, RIF `J-50714244-2`, modelo `CG`) es un dispositivo integrado por una impresora térmica de 80 mm y un módulo fiscal interno autorizado por el **SENIAT**, con dispositivo de transmisión inalámbrica (WiFi) integrado. Permite conexión única con un sistema Host (POS).

### Documentos soportados por la máquina
1. **Documentos Fiscales (con validez legal y fiscal):**
   - **Factura** (`openF` ... `closeF`)
   - **Nota de Crédito** (`openNc` ... `closeF`)
   - **Nota de Débito** (`openNd` ... `closeF`)
   - **Reporte Z** (`rptZ` — cierre diario de periodo fiscal transmitido al SENIAT)
   - **Reporte de Memoria Fiscal** (`rptF` — histórico de Reportes Z por rango de fechas o números)
2. **Documentos No Fiscales (sin validez fiscal):**
   - **Reporte X** (`rptX` — lectura parcial de acumuladores diarios, impreso o solo consulta JSON)
   - **Reporte de Memoria de Auditoría** (`rptA` — copia/consulta de documentos almacenados en auditoría)
   - **Documentos de Texto No Fiscal (DNF)** (`openNf` -> `addTextNf` / `printBar` / `printQR` -> `closeNf`, recibos de abono, promociones, egresos/ingresos de caja, reportes de configuración).

### Arquitectura de Memorias y Componentes Internos
| Componente | Capacidad / Detalle | Función en la Máquina Fiscal CG |
| :--- | :--- | :--- |
| **Memoria Fiscal** | **2.000 Reportes Z** | No volátil e inmutable. Guarda los cierres diarios (Reportes Z). Agotarla bloquea la máquina (`error_code: 64`). |
| **Memoria de Auditoría** | **16 GB** | No volátil. Guarda copia electrónica íntegra de **todos** los documentos impresos (Fiscales y No Fiscales). |
| **Memoria de Trabajo** | Interna no volátil | Guarda configuración, contadores de documentos y acumuladores diarios de Facturas, NC, ND, Descuentos y Anulaciones antes del Reporte Z. Al emitir `rptZ`, vuelca acumuladores a Memoria Fiscal y reinicia el periodo. |
| **Dispositivo de Transmisión** | **Interno (WiFi 2.4 GHz)** | Antena integrada de 5 dBi para transmitir los Reportes Z al SENIAT conforme a la providencia vigente. |
| **Reloj de Tiempo Real (RTC)** | Batería interna **3.3 V** | Mantiene fecha y hora del módulo fiscal. Fallas reportan códigos `21`, `25`, `92`, `93`. |
| **Serial Fiscal** | **10 caracteres** (`XXXNNNNNNN`) | Primeros **3 caracteres** = código de homologación del fabricante (ej. `2VR`); siguientes **7 dígitos** = correlativo único (ej. Física: `2VR0000001`, Emulador: `2VR9999999`). |
| **Etiqueta y Precinto** | Seguridad física trasera | Contiene datos del fabricante, RIF, dirección, teléfono y Serial Fiscal; evidencia alteración física. |

---

## 1.2. Especificaciones Técnicas de Hardware, Sensores y Panel de LEDs

### Tabla de Especificaciones Físicas
- **Alimentación eléctrica:** Transformador externo AC/DC incluido. Entrada: `100 – 240 Vca, 50/60 Hz, 0.8 A`. Salida: **`DC 24 Vcc, 1.5 A`**.
- **Papel térmico:** Rollo térmico de **80 mm de ancho**, diámetro máximo **70 mm**.
- **Cortador:** Cortador automático de papel integrado (falla en sensor de corte = `error_code: 99`).
- **Ancho de línea en caracteres:**
  - **Fuente 1:** `64 caracteres por línea`.
  - **Fuente 2:** `48 caracteres por línea`.
- **Sensores físicos:**
  - Sensor de presencia de papel (`error_code: 81` cuando no hay papel).
  - Sensor de tapa abierta (`error_code: 82` cuando la tapa está levantada).
- **Puertos físicos traseros y conectividad:**
  1. Puerto de alimentación DC 24V.
  2. Puerto de datos **USB Tipo B** (cable USB Tipo B a USB-A incluido en caja para conectar al PC Host).
  3. Puerto para **Gaveta de Dinero RJ11**.
  4. Interfaz inalámbrica **WiFi 2.4 GHz** (antena 5 dBi) — **Importante:** No detecta redes de 5 GHz; la red WiFi debe ser 2.4 GHz y se configura inicialmente conectando la máquina por cable USB con el aplicativo cliente de CGtechs.
  5. Botón físico trasero de encendido/apagado.
- **Panel frontal:** Botón de apertura de tapa principal, botón de avance de papel (feed) y 2 indicadores LED.

### Matriz de Diagnóstico Visual por LEDs (Panel Frontal)
| Indicador | Color / Estado | Significado Técnico | ¿Permite Facturar? |
| :--- | :--- | :--- | :--- |
| **LED Logo `CG`** | **Verde fijo** | Módulo fiscal verificado, sin errores y WiFi conectado. | **SÍ** (USB o WiFi). |
| **LED Logo `CG`** | **Verde fijo + Rojo parpadeante simultáneo** | Error no grave: **Sin conexión WiFi** o red WiFi no configurada. | **SÍ, pero SOLO por cable USB** (canal inalámbrico no disponible). |
| **LED Logo `CG`** | **Rojo fijo** | **Error grave del Módulo Fiscal** (fallo de firmware, RTC, memoria de trabajo, auditoría, memoria fiscal o comunicación interna con impresora térmica). | **NO** (máquina bloqueada). |
| **LED Central** | **Azul fijo** | Mecanismo de impresión encendido y operativo. | **SÍ**. |
| **LED Central** | **Rojo fijo** | **Falta de papel** o error mecánico del cabezal/impresora térmica (`80`, `81`, `82`, `99`). | **NO** hasta reponer papel / cerrar tapa. |

---

## 1.3. Secuencia de Arranque, Regla de las 24 Horas (Reporte Z) y Recuperación ante Cortes Eléctricos

### 1. Proceso de Inicio (Boot Check)
Al encenderse, durante unos segundos la máquina **no responde a ningún comando** mientras verifica secuencialmente:
1. Firmware del módulo fiscal.
2. Fecha y Hora (RTC).
3. Memoria de Trabajo.
4. Memoria de Auditoría.
5. Memoria Fiscal.
6. Comunicación con el mecanismo térmico de impresión.
7. Conexión a la red WiFi configurada (si falla solo el WiFi, queda operativa únicamente por USB).

### 2. Regla del Periodo Fiscal de 24 Horas (Reporte Z Obligatorio)
- El **Periodo Fiscal** comienza en el instante en que se imprime el **primer documento fiscal** (Factura, Nota de Crédito o Nota de Débito) posterior al último Reporte Z, y dura **máximo 24 horas**.
- **Comportamiento documentado al vencer las 24 horas:**
  - **En el Manual Técnico (pág. 10):** Si han transcurrido 24 horas o más desde el primer documento fiscal sin haberse emitido un Reporte Z, al recibir cualquier comando de impresión desde el Host, la máquina imprime la línea `"SE REQUIERE UN REPORTE Z"`, **imprime inmediatamente de forma automática el Reporte Z pendiente**, y acto seguido procesa el comando enviado.
  - **En el Mapa de Errores del Protocolo (Anexo A, pág. 43):** Existe el código decimal **`71`** (`"Es necesario cierre de jornada Fiscal, imprimir un reporte Z"`).
  - **Directriz para NEXUS POS:** El integrador en `main.js` debe contemplar ambos escenarios:
    1. Usar un `timeout` generoso en `openF`/`closeF` (ej. `25.000 ms`) por si la máquina ejecuta un auto-Reporte Z antes de procesar el documento.
    2. Si cualquier comando devuelve `status.success === false` con `status.error_code === 71`, mostrar alerta clara indicando a la cajera ejecutar el **Cierre Z Fiscal** (o permitir disparar `rptZ` con confirmación).

### 3. Comportamiento Exacto ante Interrupción Eléctrica (Apagón)
| Qué se estaba imprimiendo al cortarse la luz | Qué hace la Máquina Fiscal CG al volver la energía y encender | Impacto para el POS |
| :--- | :--- | :--- |
| **Documento Fiscal** (Factura, NC o ND) | Verifica el estado inconcluso, imprime:<br>`**INTERRUPCION ELECTRICA**`<br>`**FACURA ANULADA**` *(sic)*<br>y luego imprime una copia del documento truncado intercalando líneas `**NO FISCAL**`. **El documento queda ANULADO fiscalmente.** | La factura **no se completó** (`closeF` nunca devolvió `numero` cerrado). Al reconectar, consultar `queryStatus` (`doc_counters` -> `anulados`) confirma la anulación automática y el POS puede reintentar la venta limpia sin duplicar débito fiscal. |
| **Documento No Fiscal** (DNF) | Verifica el estado, **no imprime** leyenda de interrupción eléctrica y **no reimprime** el DNF. | Queda limpia en espera de nuevos comandos. |
| **Reporte Z** | Imprime `**INTERRUPCION ELECTRICA**` y **reimprime el Reporte Z completo desde el inicio** (repite hasta lograr imprimirlo en su totalidad). | Esperar a que termine la reimpresión antes de enviar comandos. |

---

## 1.4. Medios de Comunicación y Regla Crítica de Exclusividad de Canal

La Máquina Fiscal CG soporta **3 formas de interacción**, todas usando **exactamente el mismo protocolo JSON**:

| Canal | Transporte Físico | Parámetros de Conexión | Delimitador / Ciclo de Conexión |
| :--- | :--- | :--- | :--- |
| **1. Serial (COM / USB)** | Cable USB Tipo B (física) o par virtual `com0com` (emulador) | **`115200` baudios, 8 bits de datos, Sin paridad (`none`), 1 bit de parada (`8N1`), Sin control de flujo (`rtscts: false`, `xon/xoff: false`)** | Cada comando es **un JSON en una sola línea terminado en `\n` (`0x0A`)**. Sin el `\n`, vence el timeout de lectura y responde **`error_code: 33`**. |
| **2. REST (HTTP)** | WiFi 2.4 GHz (física) o localhost/LAN (emulador) | Física: **`http://<IP_o_Serial>:80/cg`** (puerto `80`).<br>Emulador: **`http://<IP>:<puerto_REST>/cg`**. | `POST` con header `Content-Type: application/json` y el objeto JSON en el body. No requiere `\n`. |
| **3. TCP (Socket Raw)** | WiFi 2.4 GHz (física) o localhost/LAN (emulador) | `<IP>:<puerto_TCP>` | Enviar el JSON terminado en **`\n`**. **El firmware responde el JSON y CIERRA la conexión TCP inmediatamente:** se debe abrir **una conexión TCP nueva por cada comando**. |

> **REGLA DE ORO DE EXCLUSIVIDAD DE CANAL (Manual pág. 11 / Guía Emulador pág. 8-9):**
> Tanto la máquina física como el emulador arrancan escuchando todos los canales en espera del primer comando. **El primer comando recibido tras encender selecciona y bloquea ese canal para toda la sesión**, cerrando automáticamente los demás:
> - Si el primer comando entra por **USB/COM**, quedan deshabilitados REST y TCP hasta apagar y volver a encender la máquina.
> - Si el primer comando entra por **REST** o **TCP**, la máquina cierra el puerto Serial COM hasta reiniciarla.
> - **Nunca mezcle canales (ej. consultar por REST y facturar por COM) en una misma sesión.**

---

## 1.5. Guía Completa del Emulador Oficial (`cgemu`)

Extraído íntegramente de `Guía para integradores POS · Emulador CG.pdf`:

1. **Naturaleza del Emulador:**
   - Ejecuta el **firmware real** de la máquina fiscal CG en Windows x64 (`cgemu-windows-x64.zip`).
   - Los documentos emitidos llevan la marca `"EMULADOR – SIN VALOR FISCAL"` y se visualizan en un rollo virtual de **80 mm** dentro de la pestaña **Documentos** de la consola web.
   - Los servicios externos de CGTechs/SENIAT están simulados localmente y siempre aceptan (nada sale de la PC, no requiere cuenta ni registro).
2. **Instalación, Ejecución y Datos:**
   - Descomprimir en ruta con permisos de escritura (ej. `C:\cgemu` o `Documentos\cgemu`, **nunca** en `Archivos de programa`).
   - Ejecutar siempre **`cgemu-lanzador.exe`** (no los binarios internos de `versiones\`, ya que el lanzador gestiona actualizaciones y reversiones con `cgemu-lanzador.exe revertir`).
   - Consola web local: **`http://127.0.0.1:7480`** (o con token de sesión `?t=...` mostrado en la ventana del proceso). Solo responde en `127.0.0.1`.
   - Las instancias creadas se guardan en **`%LOCALAPPDATA%\CGtechs\cgemu`** y persisten entre actualizaciones. Para apagar ordenadamente: cerrar ventana o `Ctrl+C`.
3. **Instancia Pre-Fiscalizada Lista para Facturar:**
   - Al pulsar **Nueva instancia -> Crear e iniciar**, la máquina virtual nace **ya fiscalizada** con:
     - **Razón Social:** `CG Techs, C.A.`
     - **RIF:** `J-50714244-2`
     - **Serial Fiscal:** `2VR9999999`
     - **Impuestos:** IVA e IGTF preconfigurados.
   - Permite configurar: `Nombre` (ej. `Caja 1`), `Puerto REST` (vacío = aleatorio libre, conviene fijarlo ej. `62465`), `Puerto TCP` (ej. `62466`), `COM` (solo si se usará serial, ej. `COM11` o `11`), y casilla `Accesible desde la red local`.
4. **Simulación de Fallas de Hardware desde la Consola Web (`cgemu`):**
   - Permite activar/desactivar en vivo: **Sin papel**, **Tapa abierta**, **Impresora sin comunicación**, **Cortes de energía** y **WiFi desconectado / sin Internet**, además de inspeccionar la tarjeta **RTC** (solo lectura) y la pestaña **Log**.
5. **Conexión en Red Local / POS Externo (otra PC o Android):**
   - Por defecto REST y TCP solo escuchan en `127.0.0.1`. Al activar **Accesible desde la red local**, `cgemu.exe` solicita UAC para crear la regla de firewall `CGtechs cgemu - <id>` en la subred local. (Si alguna vez se canceló el prompt nativo de Windows para `cgemu-core.exe`, Windows crea una regla de bloqueo que prevalece y debe borrarse en *Firewall de Windows Defender -> Reglas de entrada*).
   - En POS externo se usa `http://<IP_LAN_DE_LA_PC>:<puerto_REST>/cg` (no `0.0.0.0`).
   - Nota Android (referencia futura mobile POS): Requiere `cleartextTrafficPermitted="true"` en `network_security_config.xml` desde Android 9+; en emulador AVD en la misma PC se usa `http://10.0.2.2:<puerto_REST>/cg`; por USB `adb reverse tcp:62465 tcp:62465` permite usar `127.0.0.1:62465`.
6. **Conexión por Puerto Serial Virtual (`com0com`) y Detalle Crítico para Node.js / Electron:**
   - Requiere un par de puertos unidos por cable virtual: `POS (COM12) <===> Emulador (COM11)`. NUNCA configurar el mismo COM en ambos lados ("acceso denegado").
   - En **Windows 11 con Secure Boot**, `com0com 3.0.0.0` queda bloqueado en Administrador de Dispositivos con **Código 52** (firma digital). Se debe instalar el paquete firmado **`com0com-2.2.2.0-x64-fre-signed`** (o Eltima / HHD) y crear el par como Administrador:
     ```bat
     install PortName=COM11 PortName=COM12
     ```
   - **PROBLEMA CRÍTICO EN NODE.JS (`serialport`):** `com0com 2.2.2.0` registra sus puertos en su propia clase `"com0com - serial port emulators"` y **NO** en `"Puertos (COM y LPT)"`. Por ello, **`SerialPort.list()` en `main.js` NO devuelve `COM11` ni `COM12`**, aunque `new SerialPort({ path: 'COM12', baudRate: 115200 })` los abre y funciona perfectamente.
   - **Solución oficial recomendada en la Guía (pág. 7) para listar todos los puertos incluyendo `com0com` en Node.js:**
     ```js
     const { execFileSync } = require('child_process');
     function listarPuertosRegistroWindows() {
         try {
             const salida = execFileSync('reg', ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'], { encoding: 'utf8' });
             return [...salida.matchAll(/REG_SZ\s+(\S+)/g)].map(m => m[1]).filter(p => /^COM\d+$/i.test(p));
         } catch (_) {
             return [];
         }
     }
     ```
7. **Limitaciones Conocidas del Emulador (Sección 8 de la Guía):**
   - No mezclar canales en la misma sesión (sección 6.4).
   - Si se apaga o reinicia la instancia antes de que termine de imprimirse un Documento No Fiscal (**~2 segundos después de `closeNf`**), el siguiente `openNf` responde **`error_code: 110`** (*Datos de memoria de auditoría*). Se debe esperar a que el DNF aparezca en la pestaña *Documentos* antes de reiniciar.

---

# PARTE II — Diccionario Completo del Protocolo JSON CG y Mapa de Errores

## 2.1. Reglas Generales de Trama, Tipos de Datos y Decimales Implícitos

1. **Comunicación Maestro-Esclavo Síncrona:** Bidireccional estricta Petición -> Respuesta. La máquina fiscal jamás envía tramas espontáneas si el Host no envía un comando primero.
2. **Codificación:** UTF-8 JSON estándar.
3. **Regla de Decimales Implícitos (¡SIN PUNTO DECIMAL!):**
   - **Precios, Montos, Pagos, Descuentos, Totales y Tasas en Reportes (`price`, `amount`, `value`, `bi`, `monto_iva`, `tasa_iva`, `exento`):** Se envían y reciben como **números enteros (`INTEGER`) donde los últimos 2 dígitos son los decimales** (`Math.round(valorReal * 100)`).
     - Ejemplos: `Bs. 100,00` -> `10000` | `Bs. 862,07` -> `86207` | `Bs. 500,28` -> `50028` | `16,00%` -> `1600` | `3,00%` -> `300`.
   - **Cantidades de Ítems (`qty` en `addItem`):** Se envían como **números enteros (`INTEGER`) donde los últimos 3 dígitos son los decimales** (`Math.round(cantidadReal * 1000)`).
     - Ejemplos: `1 unidad` -> `1000` | `2,500 kg` -> `2500` | `0,125 kg` -> `125`.

---

## 2.2. Estructura Estándar de Petición, Respuesta Exitosa y Respuesta de Error

### Petición (Host -> Máquina CG)
- **Comando sin parámetros de entrada:**
  ```json
  { "cmd": "querySerial" }
  ```
- **Comando con parámetros de entrada:**
  ```json
  {
    "cmd": "nombreComando",
    "data": {
      "campoString": "valor",
      "campoEntero": 10000,
      "campoBooleano": false
    }
  }
  ```

### Respuesta Exitosa (Máquina CG -> Host)
*(Nota: Algunas respuestas del firmware incluyen también `"cmd": "..."` en la raíz; validar siempre `res?.status?.success === true && Number(res?.status?.error_code || 0) === 0`).*
```json
{
  "status": {
    "success": true,
    "error_code": 0
  },
  "data": {
    "campo": "valor"
  }
}
```

### Respuesta con Error (Máquina CG -> Host)
```json
{
  "status": {
    "success": false,
    "error_code": 71,
    "errors": [
      {
        "code": "INVALID_COMMAND",
        "message": "Comando no valido para el estado actual."
      },
      {
        "code": "INVALID_DATA",
        "message": "Datos invalidos."
      }
    ]
  },
  "data": null
}
```

---

## 2.3. Rutas del Servidor REST HTTP (`/` y `/cg`)

Cuando se usa el canal REST HTTP (puerto `80` en máquina física por IP o hostname `http://2VR0000001`, o puerto configurado en el emulador `http://127.0.0.1:<puerto>`):

1. **Prueba rápida de presencia (`POST /`):**
   - **Método y Ruta:** `POST http://<host>:<puerto>/`
   - **Respuesta:**
     ```json
     {
       "status": { "success": true, "error_code": 0 },
       "data": {
         "modelo": "CG",
         "serial": "2VR0000001",
         "rif": "J507142442"
       }
     }
     ```
2. **Ejecución de cualquier comando del protocolo (`POST /cg`):**
   - **Método y Ruta:** `POST http://<host>:<puerto>/cg`
   - **Header:** `Content-Type: application/json`
   - **Body:** Objeto JSON `{ "cmd": "...", "data": { ... } }`.

---

## 2.4. Comandos de Configuración

### 1. `confPMTS` — Configuración de Formas de Pago (Manual pág. 14-15)
Configura las descripciones de entre **1 y 16 formas de pago** en la memoria de la máquina.
- **Regla Fija de Divisas / IGTF:** De forma **predeterminada e inamovible en el firmware**, los índices **`1` al `12`** son **Moneda Local** (`divisa: false`) y las **últimas 4 formas de pago (`13`, `14`, `15`, `16`)** están fijadas como **Moneda Extranjera (`divisa: true`)**. Todo pago registrado contra los índices `13..16` en Facturas o Notas de Crédito **genera automáticamente el impuesto IGTF (3%)** en la máquina fiscal.
- **Petición:**
  ```json
  {
    "cmd": "confPMTS",
    "data": {
      "config": [
        { "index": 1, "desc": "EFECTIVO BS" },
        { "index": 2, "desc": "DEBITO" },
        { "index": 3, "desc": "PAGO MOVIL" },
        { "index": 4, "desc": "BIOPAGO" },
        { "index": 5, "desc": "TRANSFERENCIA" },
        { "index": 6, "desc": "CREDITO" },
        { "index": 13, "desc": "EFECTIVO USD" },
        { "index": 14, "desc": "ZELLE / DIVISA" }
      ]
    }
  }
  ```

### 2. `confChangePMTS` — Configuración de Forma de Pago de Cambio / Vuelto (Manual pág. 15)
Define el **único** índice de forma de pago (normalmente `1` = Efectivo Bs) del cual la máquina restará automáticamente el vuelto cuando los pagos enviados con `addPay` superen el total del documento. Si se envía otro índice, reemplaza automáticamente al anterior.
- **Petición:**
  ```json
  {
    "cmd": "confChangePMTS",
    "data": {
      "index": 1
    }
  }
  ```

---

## 2.5. Comandos de Consulta

### 3. `querySerial` — Consulta de Identificación y Serial Fiscal (Manual pág. 16)
- **Petición:** `{ "cmd": "querySerial" }`
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "serial": "2VR0000001",
      "rif": "J-50714244-2",
      "fabricante": "CGTECHS, C.A.",
      "modelo": "CG",
      "fiscalizacion": 1774324810,
      "ult_iao": 0,
      "fechoractual": 1784145824,
      "fechorultrpzZenv": 1784071918
    }
  }
  ```

### 4. `queryFirmware` — Consulta de Versión de Firmware (Manual pág. 16-17)
- **Petición:** `{ "cmd": "queryFirmware" }`
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "version": "1.0.0",
      "fecha": "15-07-2025",
      "fabricante": "CGTECHS, C.A.",
      "modelo": "CG"
    }
  }
  ```

### 5. `queryStatus` (`"query": "normal"`) — Estado, Reloj, Últimos Números y Fechas (Manual pág. 17-18)
Equivalente directo y estructurado del `S1` de HKA. Devuelve fecha/hora actual del RTC, contadores de la jornada actual (`cont_*`), últimos correlativos históricos globales (`NroUlt*`) y fechas/horas de cada último documento.
- **Petición:**
  ```json
  {
    "cmd": "queryStatus",
    "data": { "query": "normal" }
  }
  ```
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "fecha": "15-07-2026",
      "hora": "20:09:58",
      "contadores": {
        "cont_fac": 4,
        "cont_dnf": 12,
        "NroUltFac": 53,
        "NroUltDnf": 78,
        "NroUltRptZ": 34,
        "NroUltNd": 1,
        "cont_nd": 0,
        "NroUltNc": 2,
        "cont_nc": 0
      },
      "fechas": {
        "FecUltRptZ": "14-07-2026",
        "HorUltRptZ": "23:31:58",
        "FecUltFac": "15-07-2026",
        "HorUltFac": "19:28:09",
        "FecUltNC": "11-07-2026",
        "HorUltNC": "12:45:21",
        "FecUltND": "10-07-2026",
        "HorUltND": "18:22:56",
        "FecUltDNF": "15-07-2026",
        "HorUltDNF": "11:14:07"
      }
    }
  }
  ```

### 6. `queryStatus` (`"query": "doc_counters"`) — Contadores de Emitidos y Anulados (Manual pág. 18-20)
Ideal para auditoría post-corte eléctrico (verificar si la última factura se emitió o quedó anulada).
- **Petición:**
  ```json
  {
    "cmd": "queryStatus",
    "data": { "query": "doc_counters" }
  }
  ```
- **Respuesta:**
  ```json
  {
    "cmd": "queryStatus",
    "status": { "success": true, "error_code": 0 },
    "data": {
      "fecha": "05-10-2026",
      "hora": "11:55:37",
      "emitidos": {
        "ult_factura": 2,
        "fec_ult_factura": "02-10-2026",
        "hor_ult_factura": "13:33:09",
        "ult_nc": 2,
        "fec_ult_nc": "02-10-2026",
        "hor_ult_nc": "14:00:09",
        "ult_nd": 1,
        "fec_ult_nd": "01-10-2026",
        "hor_ult_nd": "12:08:03"
      },
      "anulados": {
        "ult_factura_anulada": 0,
        "fec_ult_factura_anulada": "",
        "hor_ult_factura_anulada": "",
        "ult_nc_anulada": 0,
        "fec_ult_nc_anulada": "",
        "hor_ult_nc_anulada": "",
        "ult_nd_anulada": 0,
        "fec_ult_nd_anulada": "",
        "hor_ult_nd_anulada": ""
      }
    }
  }
  ```

---

## 2.6. Comandos de Emisión de Documentos Fiscales

### 7. `openF` — Abrir Documento Fiscal Factura (Manual pág. 20-21)
- **Regla de Consumidor Final / Sin personalización:** Si no se desea personalizar cliente, **se deben enviar igualmente las 3 llaves `"cli"`, `"rif"`, `"address"` pero con cadenas vacías `""`**.
- **Petición:**
  ```json
  {
    "cmd": "openF",
    "data": {
      "cli": "CG TECHS C.A.",
      "rif": "V-50714244-2",
      "address": "CALLE PRIMERA DE BELLO MONTE EDIF POCILLIPO PISO PB APT N 1 URB BELLO MONTE CARACAS"
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 8. `openNc` — Abrir Documento Fiscal Nota de Crédito (Manual pág. 21-22)
- **Parámetros obligatorios de la Factura Afectada:**
  - `cli` (string): Nombre/Razón social del cliente.
  - `rif` (string): RIF/Cédula del cliente (ej. `"V-50714244-2"`).
  - `address` (string): Dirección fiscal del cliente.
  - `inv` (string): Número físico de la factura afectada (ej. `"00000045"`).
  - `serial` (string): Serial de 10 caracteres de la máquina fiscal que emitió la factura afectada (ej. `"2VR0000001"`).
  - `date` (string, máx 10 chars): Fecha de la factura afectada en formato **`DD-MM-YYYY`** *(el manual escribe `DD-MM-AAA` por errata tipográfica, pero su ejemplo oficial es `"10-07-2026"` = 10 caracteres `DD-MM-YYYY`)*.
  - `time` (string, máx 8 chars): Hora de la factura afectada, recomendado formato **`HH:MM`** (ej. `"14:30"`).
- **Petición:**
  ```json
  {
    "cmd": "openNc",
    "data": {
      "cli": "CG TECHS C.A.",
      "rif": "V-50714244-2",
      "address": "CALLE PRIMERA DE BELLO MONTE CARACAS",
      "inv": "00000045",
      "serial": "2VR0000001",
      "date": "10-07-2026",
      "time": "14:30"
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 9. `openNd` — Abrir Documento Fiscal Nota de Débito (Manual pág. 22 y 34)
Usa **exactamente los mismos campos** que `openNc`.
- **Petición:**
  ```json
  {
    "cmd": "openNd",
    "data": {
      "cli": "CG TECHS C.A.",
      "rif": "V-50714244-2",
      "address": "CALLE PRIMERA DE BELLO MONTE CARACAS",
      "inv": "00000045",
      "serial": "2VR0000001",
      "date": "10-07-2026",
      "time": "14:30"
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 10. `printQR` — Imprimir Código QR (Manual pág. 22-23)
Válido dentro de un Documento Fiscal abierto (`openF`, `openNc`, `openNd`) o Documento No Fiscal abierto (`openNf`).
- **Campos:**
  - `align` (string): Alineación en papel (`"c"` centrado, `"l"` izquierda, `"r"` derecha).
  - `ecl` (string): Nivel de corrección de error: **`"L"`**, **`"M"`**, **`"Q"`** o **`"H"`**.
  - `size` (integer): Tamaño del QR del **`1` al `10`**.
  - `content` (string): Contenido alfanumérico, **máximo 255 caracteres**.
- **Petición:**
  ```json
  {
    "cmd": "printQR",
    "data": {
      "align": "c",
      "ecl": "M",
      "size": 4,
      "content": "https://cgtechs.net"
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 11. `addText` — Texto Fiscal en Documento (Manual pág. 23-24)
Válido después de abrir un Documento Fiscal en 3 momentos:
1. Antes de un ítem.
2. Después de un ítem.
3. Después de un **cierre parcial** (`closeF` con `"type": "p"`) para imprimir información complementaria al pie antes del cierre total (`"type": "t"`).
- **Petición:**
  ```json
  {
    "cmd": "addText",
    "data": {
      "text": "CTRL INT: FIS-00000059",
      "center": false,
      "bold": false,
      "double": false
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 12. `addItem` — Ítem en Documento Fiscal + Tabla Oficial de IVA (Manual pág. 24-25)
Se utiliza por igual en **Factura (`openF`), Nota de Crédito (`openNc`) y Nota de Débito (`openNd`)** (a diferencia de HKA, CG no cambia el comando de ítem entre Factura y NC).
- **Campos:**
  - `desc` (string): Descripción del artículo, **longitud máxima 512 caracteres** (¡mucho más amplio que los 35 chars de HKA!).
  - `qty` (integer): Cantidad con **3 decimales implícitos** (`1000` = `1,000`), **longitud máxima 8 dígitos** (máx `99999,999`).
  - `price` (integer): Precio unitario en Bs con **2 decimales implícitos** (`86207` = `Bs. 862,07`), **longitud máxima 12 enteros y 2 decimales** (14 dígitos). No puede ser 0 (`error_code: 54/75`).
  - `tax_iva` (string): Índice de la alícuota de IVA (`"0"` a `"4"`) según la tabla oficial:

    | Índice `tax_iva` | Valor / Tasa | Descriptor | Equivalente en NEXUS POS |
    | :---: | :--- | :---: | :--- |
    | **`"0"`** | **Exento (0%)** | `E` | `tasa === 0` / Exento |
    | **`"1"`** | **Percibido** | `P` | Impuesto Percibido |
    | **`"2"`** | **8,00 % (Reducido)** | `R` | `iva_reducido` (8%) / `"R"` |
    | **`"3"`** | **16,00 % (General)** | `G` | `iva_general` (16%) / `"G"` |
    | **`"4"`** | **31,00 % (Ampliado / Suntuario)** | `A` | `iva_anadida` (31%) / `"A"` |

  - `incl_tax` (string): **`"s"`** si `price` **ya trae el IVA incluido** (ej. `price: 116000`, `tax_iva: "3"`, `incl_tax: "s"` -> la máquina desglosa automáticamente Base = `1.000,00` + IVA = `160,00`), o **`"n"`** si `price` es **Base Imponible sin IVA** (ej. `price: 86207`, `tax_iva: "3"`, `incl_tax: "n"` -> Base = `862,07` + IVA 16%).
- **Petición:**
  ```json
  {
    "cmd": "addItem",
    "data": {
      "desc": "PRODUCTO DE PRUEBA",
      "qty": 1000,
      "price": 86207,
      "tax_iva": "3",
      "incl_tax": "n"
    }
  }
  ```
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": { "item_number": 1 }
  }
  ```

### 13. `printBar` — Imprimir Código de Barras (Manual pág. 25-26)
Válido dentro de Documento Fiscal o Documento No Fiscal abierto.
- **Campos:**
  - `code` (string): Valor del código de barras.
  - `type` (string): **`"UPC_A"`**, **`"UPC_E"`**, **`"EAN13"`**, **`"EAN8"`**, **`"CODE39"`**, **`"ITF"`**, **`"CODABAR"`**, **`"CODE128"`**.
  - `label` (string): Posición del texto legible: **`"top"`** (arriba), **`"bottom"`** (debajo), **`"both"`** (ambos), **`"none"`** (sin texto).
- **Petición:**
  ```json
  {
    "cmd": "printBar",
    "data": {
      "code": "7501055310053",
      "type": "EAN13",
      "label": "bottom"
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 14. `addPay` — Registrar Forma de Pago en Factura o Nota de Crédito (Manual pág. 26-27)
- **8 Reglas de Comportamiento Oficiales:**
  1. Válido para **Factura** y **Nota de Crédito** antes de `closeF`.
  2. **Si se omite `addPay`** y se envía `closeF`, la máquina asigna automáticamente el 100% del total a la **Forma de Pago #1**.
  3. Se puede invocar múltiples veces (pagos mixtos) hasta cubrir el total.
  4. **No se puede anular un pago individual ya enviado** (para abortar habría que enviar `cancelF` a todo el documento).
  5. **Cálculo automático de IGTF:** Si `id` corresponde a una forma de pago calificada como divisa (**índices `13`, `14`, `15` o `16`**), la máquina calcula automáticamente el **3% de IGTF** aumentando el total a pagar de la factura.
  6. Se puede llamar `queryPayments` en cualquier momento entre pagos para consultar el saldo exacto e IGTF calculado por el firmware.
  7. **Pago parcial + cierre:** Si se envía un pago parcial menor al total y luego `closeF`, la máquina asigna automáticamente el saldo restante a la **Forma de Pago #1**.
  8. **Sobrepago y Cambio automático:** Si la suma de pagos supera el monto pendiente por pagar, la máquina calcula automáticamente la diferencia, la resta del acumulador de la forma de pago configurada con `confChangePMTS` (ej. Efectivo Bs), e imprime al final la línea **`Cambio`** con el monto del vuelto.
- **Petición:**
  ```json
  {
    "cmd": "addPay",
    "data": {
      "id": 2,
      "amount": 50028
    }
  }
  ```
  *(`id`: entero `1..16`; `amount`: entero en Bs x 100).*
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 15. `queryPayments` — Consultar Acumuladores de Pago del Documento en Curso (Manual pág. 27-28)
Sin parámetros de entrada. Permite conocer al céntimo cuánto lleva la factura, cuánto IGTF sumó la máquina y cuánto falta por pagar antes de cerrar.
- **Petición:** `{ "cmd": "queryPayments" }`
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "total_factura": 86207,
      "total_factura_moneda_local": 86207,
      "total_igtf": 0,
      "total_pagos": 50028,
      "total_pagos_moneda_local": 50028,
      "total_pagos_divisas": 0
    }
  }
  ```

### 16. `queryPMTS` — Consultar Formas de Pago Configuradas (Manual pág. 28-29)
Devuelve los 16 slots con su descripción, flag `divisa` (`false` en `1..12`, `true` en `13..16`) y flag `cambio` (`true` en el slot activo de vuelto).
- **Petición:** `{ "cmd": "queryPMTS" }`
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "formas_pago": [
        { "indice": 1, "descripcion": "EFECTIVO BS", "divisa": false, "cambio": true },
        { "indice": 2, "descripcion": "F. PAGO 02", "divisa": false, "cambio": false },
        "... (índices 3 al 12 con divisa: false) ...",
        { "indice": 13, "descripcion": "DIVISA 13", "divisa": true, "cambio": false },
        { "indice": 14, "descripcion": "DIVISA 14", "divisa": true, "cambio": false },
        { "indice": 15, "descripcion": "DIVISA 15", "divisa": true, "cambio": false },
        { "indice": 16, "descripcion": "DIVISA 16", "divisa": true, "cambio": false }
      ]
    }
  }
  ```

### 17. `closeF` — Cerrar Documento Fiscal (Manual pág. 29-30)
Cierra Factura, Nota de Crédito o Nota de Débito.
- **Valores de `type`:**
  - `"p"` = **Cierre Parcial** (bloquea cancelación e ítems, permite enviar líneas finales con `addText`; obliga a enviar luego `closeF` con `"t"`).
  - `"t"` = **Cierre Total** (finaliza, corta papel, graba en memorias y **retorna directamente el número fiscal oficial asignado**).
- **Petición:**
  ```json
  {
    "cmd": "closeF",
    "data": { "type": "t" }
  }
  ```
- **Respuesta:**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "tipo_documento": "Factura",
      "numero": 59
    }
  }
  ```

### 18. `cancelF` — Cancelar Documento Fiscal en Curso (Manual pág. 30-31)
Cancela el documento fiscal abierto **siempre que aún NO se haya enviado cierre parcial (`closeF` `"p"`)**. Los montos de ítems que ya se hubiesen enviado se suman a los acumuladores de **Anulados** en Reporte X / Z.
- **Petición:** `{ "cmd": "cancelF" }`
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

### 19. `discount` — Descuento por Monto o por Porcentaje sobre Alícuota (Manual pág. 31-32)
Aplica un descuento asociado específicamente a una alícuota `tax_iva` (`"0".."4"`) que **ya debe tener saldo acumulado positivo** en el documento actual. Si el porcentaje es `>= 100%` (`error_code: 58`) o el monto supera el acumulado de esa alícuota, retorna error.
- **Campos:**
  - `desc` (string): Descripción impresa en el ticket (ej. `"Descuento Especial"`).
  - `value` (integer): Monto o porcentaje con **2 decimales implícitos** (`1000` = `Bs. 10,00` si `type: "a"`, o `10,00%` si `type: "p"`).
  - `type` (string): **`"a"`** = por monto (*amount*), **`"p"`** = por porcentaje (*percent*).
  - `tax_iva` (string): Índice de alícuota IVA (`"0"` a `"4"`).
- **Petición:**
  ```json
  {
    "cmd": "discount",
    "data": {
      "desc": "Descuento Especial",
      "value": 1000,
      "type": "a",
      "tax_iva": "3"
    }
  }
  ```
- **Respuesta:** `{ "status": { "success": true, "error_code": 0 }, "data": {} }`

---

## 2.7. Comandos de Emisión de Documentos No Fiscales (DNF)

Usados en NEXUS POS para **Recibos de Abono de Deuda CxC**, **Comprobantes de Gastos** y **Comprobantes de Ingresos de Caja**. Dentro de un DNF abierto también son válidos `printBar` y `printQR`.

### 20. `openNf` -> `addTextNf` -> `closeNf` (Manual pág. 32-34)
1. **Abrir DNF:**
   ```json
   { "cmd": "openNf" }
   ```
   Respuesta: `{ "status": { "success": true, "error_code": 0 }, "data": {} }`
2. **Agregar línea de texto No Fiscal (repetir por cada línea):**
   ```json
   {
     "cmd": "addTextNf",
     "data": {
       "text": "RECIBO DE PAGO DE DEUDA",
       "center": true,
       "bold": true,
       "double": false
     }
   }
   ```
   Respuesta: `{ "status": { "success": true, "error_code": 0 }, "data": {} }`
3. **Cerrar DNF:**
   ```json
   { "cmd": "closeNf" }
   ```
   Respuesta:
   ```json
   {
     "status": { "success": true, "error_code": 0 },
     "data": {
       "tipo_documento": "No Fiscal",
       "numero": 81
     }
   }
   ```

---

## 2.8. Comandos de Reportes No Fiscales y Fiscales

### 21. `rptX` — Reporte X (Impreso o Solo Consulta JSON) (Manual pág. 34-37)
- **Ventaja clave frente a HKA:** Acepta `"query_only": true` (consulta silenciosa sin gastar papel) o `"query_only": false` (imprime el Reporte X en papel **y además devuelve toda la data estructurada en la misma respuesta JSON**).
- **Petición:**
  ```json
  {
    "cmd": "rptX",
    "data": { "query_only": false }
  }
  ```
- **Respuesta (todos los montos y tasas tienen 2 decimales implícitos: `344828` = `3.448,28`, `1600` = `16,00%`):**
  ```json
  {
    "status": { "success": true, "error_code": 0 },
    "data": {
      "nro_dnf": 34,
      "fecha": "15-07-2026",
      "hora": "23:13:58",
      "Ventas": {
        "exento": 344828,
        "iva": [
          { "bi": 0, "tasa_iva": 0, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 800, "monto_iva": 0 },
          { "bi": 688656, "tasa_iva": 1600, "monto_iva": 110185 },
          { "bi": 0, "tasa_iva": 3100, "monto_iva": 0 }
        ]
      },
      "IGTF ventas": {
        "igtf": [ { "bi": 0, "tasa_igtf": 300, "monto_igtf": 0 } ]
      },
      "NC": {
        "exento": 0,
        "iva": [
          { "bi": 0, "tasa_iva": 0, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 800, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 1600, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 3100, "monto_iva": 0 }
        ]
      },
      "IGTF NC": {
        "igtf": [ { "bi": 0, "tasa_igtf": 300, "monto_igtf": 0 } ]
      },
      "ND": {
        "exento": 0,
        "iva": [
          { "bi": 0, "tasa_iva": 0, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 800, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 1600, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 3100, "monto_iva": 0 }
        ]
      },
      "IGTF ND": {
        "igtf": [ { "bi": 0, "tasa_igtf": 300, "monto_igtf": 0 } ]
      },
      "Descuentos": {
        "exento": 0,
        "iva": [
          { "bi": 0, "tasa_iva": 0, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 800, "monto_iva": 0 },
          { "bi": 1000, "tasa_iva": 1600, "monto_iva": 160 },
          { "bi": 0, "tasa_iva": 3100, "monto_iva": 0 }
        ]
      },
      "anulaciones": {
        "exento": 0,
        "iva": [
          { "bi": 0, "tasa_iva": 0, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 800, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 1600, "monto_iva": 0 },
          { "bi": 0, "tasa_iva": 3100, "monto_iva": 0 }
        ]
      },
      "IGTF Anulaciones": {
        "igtf": [ { "bi": 0, "tasa_igtf": 300, "monto_igtf": 0 } ]
      }
    }
  }
  ```

### 22. `rptZ` — Reporte Z (Cierre Fiscal Diario) (Manual pág. 38-41)
Cierra el periodo fiscal, graba en Memoria Fiscal, transmite al SENIAT y retorna el JSON completo con **`nro_z`** y exactamente las mismas secciones de acumuladores que `rptX`.
- **Petición:** `{ "cmd": "rptZ" }`
- **Respuesta:** Igual que `rptX`, cambiando `"nro_dnf": 34` por **`"nro_z": 34`**.

### 23. `rptF` — Reporte de Memoria Fiscal (Manual pág. 41)
- **Campos:**
  - `mode`: **`"date"`** (por rango de fechas `"DD-MM-YYYY"` en strings) o **`"number"`** (por rango de números Z enteros).
  - `from` / `to`: String `"DD-MM-YYYY"` si `mode === "date"`, o Integer si `mode === "number"`.
  - `type`: `"print"` (indica si es impreso o consulta).
- **Petición:**
  ```json
  {
    "cmd": "rptF",
    "data": {
      "mode": "date",
      "from": "10-07-2026",
      "to": "10-07-2026",
      "type": "print"
    }
  }
  ```

### 24. `rptA` — Reporte de Memoria de Auditoría (Manual pág. 41-42)
- **Campos:**
  - `mode`: **`"date"`** (strings `"DD-MM-YYYY"`) o **`"number"`** (números enteros de documento).
  - `from` / `to`: Inicio y fin del rango.
  - `filter`: Tipo de documento. **Atención a discrepancia del manual pág. 42:** El ejemplo JSON muestra `"filter": "invoice"`, mientras el texto descriptivo dice: *los valores posibles son `"factura"`, `"nota_credito"`, `"nota_debito"`, `"no_fiscal"`, `"todos"`*. En el handler `main.js` debemos enviar el valor en español (`"factura"`, etc.) y, si responde error `1..20`, reintentar con el equivalente en inglés (`"invoice"`).
  - `print`: Booleano (`true` imprime en rollo, `false` devuelve por JSON).
- **Petición:**
  ```json
  {
    "cmd": "rptA",
    "data": {
      "mode": "number",
      "from": 1,
      "to": 2,
      "filter": "factura",
      "print": true
    }
  }
  ```

---

## 2.9. Anexo A Íntegro — Mapa Oficial de Errores (Códigos 1 al 117)

Transcripción completa del **Anexo A (págs. 43-45)** con la acción que debe ejecutar NEXUS POS:

| Decimal | Hex | Descripción Oficial (Manual CG) | Acción Recomendada en NEXUS POS |
| :---: | :---: | :--- | :--- |
| **1 - 20** | `01-13` | Error en campo de datos del comando | Revisar tipos/formato del payload JSON; si hay doc abierto, enviar `cancelF`. |
| **21** | — | Error en reloj / batería | Error crítico de hardware (RTC). Bloquear venta y alertar servicio técnico. |
| **25** | — | Error en cristal del reloj, no está avanzando la hora | Error crítico de hardware (RTC). Bloquear venta y alertar servicio técnico. |
| **29** | — | Error en modo wifi ocupado con otro cliente | Otro host tomó la sesión WiFi. Verificar IP o reiniciar impresora. |
| **32** | — | Error en secuencia del comando | Orden inválido (ej. `addPay` sin `openF`). Ejecutar `cancelF` si procede. |
| **33** | — | Comando no válido para el estado actual *(también falta de `\n` en Serial)* | Documento previo quedó abierto o trama sin `\n`. Intentar `cancelF` / `closeNf`. |
| **34** | — | Comando no válido en modo entrenamiento | Máquina en modo entrenamiento. |
| **39** | — | Error en memoria Fiscal | Falla crítica de hardware fiscal. |
| **42** | — | No se puede comunicar con el terminal térmico | Falla interna entre módulo fiscal e impresora térmica. |
| **43** | — | Fecha ya cambiada | Restricción de cambio horario. |
| **45** | — | Existen ventas, notas de crédito o notas de débito emitidas en el periodo | Emitir Reporte Z (`rptZ`) antes de operación de configuración. |
| **46** | — | No se puede cambiar fecha/hora anterior a un documento impreso | Restricción legal de RTC. |
| **47** | — | No se puede cambiar fecha/hora mayor a 24 horas desde el último reporte Z emitido | Emitir Reporte Z primero. |
| **48** | — | No se puede cambiar fecha/hora antes de última factura emitida | Restricción legal de RTC. |
| **49** | — | No se puede cambiar fecha/hora antes de última nota de crédito emitida | Restricción legal de RTC. |
| **50** | — | No se puede cambiar fecha/hora antes de último documento no fiscal emitida | Restricción legal de RTC. |
| **51** | — | Comando no existe | Revisar nombre exacto de `"cmd"` (case-sensitive). |
| **52** | — | Error en descripción del artículo | `desc` vacía o excede 512 caracteres. |
| **53** | — | Error en cantidad del artículo | `qty` <= 0 o excede 8 dígitos. |
| **54** | — | Error precio del artículo en cero | `price` enviado en `0`. Impedir ítems con precio Bs 0,00. |
| **55** | — | Error en precio del artículo | `price` negativo, no entero o excede 14 dígitos. |
| **56** | — | Desborde en totales | Monto excede capacidad numérica del documento. |
| **57** | — | Desborde en acumuladores del reporte Z | Emitir Reporte Z (`rptZ`) para vaciar acumuladores diarios. |
| **58** | — | Porcentaje de descuento mayor o igual al 100% | Validar descuentos `< 100%` antes de enviar `discount`. |
| **59** | — | Error aritmético | Revisar cálculo de montos/descuentos. |
| **60** | — | Desborde de total en IVA | Emitir Reporte Z o dividir documento. |
| **61** | — | Desborde de acumulador de IVA del reporte Z | Emitir Reporte Z (`rptZ`). |
| **62** | — | Desborde de acumulador Total del reporte Z | Emitir Reporte Z (`rptZ`). |
| **63** | — | Error en memoria de trabajo | Falla crítica en memoria de trabajo. |
| **64** | — | Memoria Fiscal Agotada | Alcanzados los 2.000 Reportes Z. Requiere reemplazo de máquina fiscal. |
| **65** | — | Error en direcciones de memoria de trabajo | Falla crítica de hardware. |
| **66** | — | Memoria de auditoría agotada | Llenos los 16 GB de auditoría. Servicio técnico. |
| **67** | — | Error en código de verificación de trama | JSON corrupto o truncado en transporte. |
| **68** | — | Se envió un comando ESC | Se envió trama ESC/POS térmica por error al puerto de la máquina fiscal CG. |
| **69** | — | Máquina no Fiscalizada | Requiere fiscalización por Distribuidor Autorizado. |
| **70** | — | Error en el subtotal | Subtotal inválido o sin ítems. |
| **71** | — | **Es necesario cierre de jornada Fiscal, imprimir un reporte Z** | **Alerta prioritaria UI:** Han pasado >24h desde la primera venta del periodo. Ejecutar Cierre Z (`rptZ`). |
| **72** | — | Texto Fiscal no válido | `addText` con texto vacío o inválido. |
| **73** | — | Texto No Fiscal no válido | `addTextNf` con texto vacío o inválido. |
| **74** | — | Tasa de IVA no registrada | La alícuota `tax_iva` enviada no está configurada en la máquina. |
| **75** | — | Monto de artículo no puede ser cero | `qty * price` resulta en `0`. |
| **76** | — | Tasas de impuesto IVA no registradas | Máquina sin tasas IVA programadas. |
| **77** | — | Desbordamiento en cantidad de artículo por el precio del artículo | `qty * price` supera límite de línea. |
| **78** | — | El monto del impuesto IVA no puede ser cero | Alícuota gravada produjo IVA 0 por redondeo extremo. |
| **79** | — | El precio del artículo es menor al mínimo permitido | Subir precio unitario mínimo (`>= 1` céntimo). |
| **80** | — | Falla en el terminal térmico | Error mecánico del impresor térmico. |
| **81** | — | **Impresora térmica sin papel** | **Alerta UI recuperable:** Colocar rollo térmico de 80 mm y reintentar. |
| **82** | — | **Tapa de impresora térmica abierta** | **Alerta UI recuperable:** Cerrar tapa frontal y reintentar. |
| **83** | — | El monto del impuesto IGTF no puede ser cero | Pago en divisa (`13..16`) tan pequeño que el 3% redondea a `0`. |
| **84** | — | Subtotal en factura, nota de crédito, nota de débito no puede ser cero | No se puede cerrar un documento sin monto positivo. |
| **85** | — | Factura ya pagada | Se intentó enviar otro `addPay` cuando `total_pagos >= total_factura`. Proceder a `closeF`. |
| **86** | — | No se encontró documentos para el reporte de memoria de auditoría por fecha | Rango de fechas sin documentos en `rptA`. |
| **87** | — | No se encontró documentos para el reporte de memoria de auditoría por número | Rango de números sin documentos en `rptA`. |
| **88** | — | Error consultando reporte de memoria Fiscal | Error en parámetros o lectura de `rptF`. |
| **89** | — | Error consultando reporte de memoria Auditoría | Error en parámetros o lectura de `rptA`. |
| **90** | — | No existen reportes Z con los parámetros de Reporte de memoria Fiscal especificado | Rango sin Reportes Z en `rptF`. |
| **91** | — | No existen documentos con los parámetros de Reporte de memoria de Auditoría especificado | Rango/filtro sin coincidencias en `rptA`. |
| **92 - 93** | — | Error con reloj y fecha y hora | Error RTC. |
| **95 - 97** | — | Integridad de datos comprometida error 1 / 2 / 3 | Error crítico fiscal. |
| **98** | — | Error en forma de pago | `id` fuera de `1..16` o monto inválido en `addPay`. |
| **99** | — | Falla en el sensor de cortar papel | Atasco en guillotina térmica. Revisar papel y tapa. |
| **100** | — | Comando no válido para el estado actual | Estado incompatible (ej. abrir factura con DNF o Factura ya abierta -> enviar `cancelF` / `closeNf`). |
| **101** | — | Máquina ya fiscalizada | Intento de re-fiscalizar máquina activa. |
| **102 - 103** | — | Integridad de datos comprometida error 4 / 5 | Error crítico fiscal. |
| **104 - 111** | — | Errores internos Memoria de Trabajo / Fiscal / Auditoría (`104` leyendo MT, `105` falla archivo MT, `106-107` índice MF, `108-109` MT física, `110` datos memoria auditoría, `111` memoria auditoría) | En emulador `110` ocurre si se reinicia `<2s` tras `closeNf`; en física requiere reintento o soporte técnico. |
| **112** | — | Cambiar tasas IVA | Estado/aviso de cambio de tasas IVA. |
| **113** | — | Falla en Memoria de auditoría | Error crítico de auditoría. |
| **114 - 115** | — | Crítico integridad de datos 1-2-3 / Crítico integridad de datos 2 | Error crítico fiscal. |
| **116 - 117** | — | Escribiendo memoria fiscal / Leyendo memoria fiscal | Operación de memoria fiscal ocupada o con falla. |


---

# PARTE III — Análisis del Campo de Batalla: Arquitectura Fiscal Actual en NEXUS POS (HKA vs CG)

## 3.1. Inventario Completo de Archivos, Funciones, Líneas e IPCs Fiscales Actuales

Tras escanear todo el proyecto, **únicamente estos archivos** participan hoy en el ciclo de Máquina Fiscal física (`FISCAL_HKA`):

### A. Backend Principal (`c:\NEXUS-POS-ELECTRON\main.js` — 38.877 líneas)
| Líneas en `main.js` | Elemento / Handler IPC | Qué hace actualmente (Soldados actuales) |
| :---: | :--- | :--- |
| `41 - 113` | `decodificarErrorHKA(sts2)` y `calcularLRC(buffer, etx)` | Decodifica bits de error `STS2` de HKA y calcula checksum XOR de 1 byte sobre tramas `STX...ETX`. |
| `176 - 180` | `SerialPort` (`serialport@^13.0.0`) y `ReadlineParser` (`@serialport/parser-readline`) | **¡YA INSTALADOS!** `ReadlineParser({ delimiter: '\n' })` es literalmente el parser nativo ideal para el protocolo JSON + `\n` de la máquina CG por COM. Además `axios@^1.13.6` y `net` nativo de Node.js ya están disponibles para REST y TCP. |
| `2147`, `2633` | Esquema SQLite `reportes_fiscales_cierre` | Columnas: `id, company_id, branch_id, cashier_id, tipo_reporte, numero_z, fecha_emision, hora_emision, ultima_factura, exento, base_imponible_tasa_1, impuesto_tasa_1, base_imponible_tasa_2, impuesto_tasa_2, base_imponible_tasa_3, impuesto_tasa_3, igtf, raw_data, estado_sync, fecha_registro`. **100% reutilizable para CG.** |
| `2183` | Esquema SQLite `configuracion_fiscal` | Tasas globales: `iva_exento (0), iva_general (16), iva_reducido (8), iva_anadida (31), igtf_porcentaje (3)`. |
| `2979 - 3539` | Tabla `staging_hka_en_vuelo` + IPCs `guardar-staging-hka`, `actualizar-staging-hka`, `consultar-staging-pendientes` | Staging anti-apagones (actualmente usado por Imprenta Digital `/api/Emision`, extensible a máquinas fiscales). |
| `11244 - 11275` | `guardar-venta-local` (fusión `datos_hka` -> `datos_json.hka`) | Red de seguridad: inyecta `v.datos_hka` dentro de `datos_json.hka` al guardar en `ventas_locales`. **100% reutilizable.** |
| `16272 - 16410` | `obtener-proximo-correlativo` | Asigna prefijo `'FIS-'` cuando `tipo === 'FISCAL_HKA'` (genera `FIS-00000001`). Aquí se debe añadir `'FISCAL_CG'` -> `'FIS-'`. |
| `16480 - 16600` | `obtener-factura-local` | Busca factura original para NC/ND en Maestro (`/api/maestro/buscar-factura/:num`) o SQLite local. *(Ver Trampa #4 abajo)*. |
| `18774` | `ipcMain.handle('leer-puertos')` | Ejecuta `await SerialPort.list()`. *(Ver Trampa #5: no detecta puertos virtuales `com0com` sin leer el Registro de Windows)*. |
| `24673 - 24940` | Constructor local de `obtener-libro-ventas` | Determina `esFiscal` revisando `datos_json.hka` (`hka_nro_doc`, `serialImpresora`, etc.) y `numero_control`, y cruza `numero_z` desde `datos_json.hka.numeroZ` o `reportes_fiscales_cierre`. |
| **`27772 - 30648`** | **BLOQUE PRINCIPAL DE HARDWARE FISCAL HKA** | Contiene juntos:<br>• `consultar-estado-fiscal` (`27772`): Serial `9600`, envía `ENQ` -> `S1` -> `S3` -> `S5`, extrae `serial` y `nroFactura`.<br>• `consultar-modelo-fiscal` (`28344`): Serial `9600`, envía `ENQ` -> `SV`, verifica `MODELOS_SIN_DEBITO`.<br>• `emitir-tramas-hka` (`28644`): Serial `9600`, auto-inyecta comando `"199"` si hay pagos, envía tramas con `STX/ETX/LRC`, lee `S2` en pagos parciales `2XX`, omite `S1` si es DNF (`800`/`810`), y al cerrar factura lee `S1` para devolver `{ success: true, numeroFactura, serialImpresora }`.<br>• `guardar-reporte-fiscal-local` (`29499`): Inserta en `reportes_fiscales_cierre` y sincroniza a `POST /api/maestro/registrar-reporte-fiscal`. **¡Agnóstico de marca, reutilizable al 100%!**<br>• `emitir-reporte-fiscal` (`29724`): Envía comandos HKA de reporte (`I0X`, `I0Z`, `I2A...`, `U4...`).<br>• `programar-maquina-fiscal` (`30268`): Envía lote de comandos de programación (`PH`, `PF`, `PJ`, `PG`, `PE`). |
| `30656 - 30748` y `31252 - 31456` | Helpers residuales Bematech/Hasar (`prepararPaquete`, `prepararPaqueteHasar`, `limpiarTexto`) | Funciones utilitarias multimarca sin uso activo. Justo en esta frontera (`~30650`) es el lugar natural para alojar el **BLOQUE INTEGRACIÓN MÁQUINA FISCAL CG**. |
| `34830 - 35306` | `extraer-reporte-fiscal` | Serial `9600`, envía `U0X` o `U0Z` a HKA y parsea cadenas posicionales de 217 chars (Grupo 1) o 595 chars (Grupo 2). *(En CG NO hace falta porque `rptX` y `rptZ` ya retornan el JSON desglosado en el acto)*. |

---

### B. Puente IPC (`c:\NEXUS-POS-ELECTRON\preload.js` — líneas 244-250)
Expone en `window.nexusAPI`:
```js
consultarEstadoFiscal: (puerto) => ipcRenderer.invoke('consultar-estado-fiscal', puerto),
consultarModeloFiscal: (puerto) => ipcRenderer.invoke('consultar-modelo-fiscal', puerto),
emitirTramasHKA: (tramas, puerto) => ipcRenderer.invoke('emitir-tramas-hka', tramas, puerto),
emitirReporteFiscal: (comando, puerto) => ipcRenderer.invoke('emitir-reporte-fiscal', comando, puerto),
extraerReporteFiscal: (tipoReporte, puerto) => ipcRenderer.invoke('extraer-reporte-fiscal', tipoReporte, puerto),
guardarReporteFiscalLocal: (datos) => ipcRenderer.invoke('guardar-reporte-fiscal-local', datos),
programarMaquinaFiscal: (comandos, puerto) => ipcRenderer.invoke('programar-maquina-fiscal', comandos, puerto),
```

---

### C. Servidor Maestro LAN (`c:\NEXUS-POS-ELECTRON\server.js`)
| Líneas en `server.js` | Ruta / Función | Rol e Impacto en la Integración CG |
| :---: | :--- | :--- |
| `254` | Tabla `reportes_fiscales_cierre` | Misma estructura exacta que `main.js`. Cero cambios de esquema requeridos. |
| `678`, `1146` | Correlativos maestros (`FISCAL_HKA` -> `'FIS-'`) | Añadir `else if (tipo === 'FISCAL_CG') prefijo = 'FIS-';` en línea `1146` para compartir numeración interna `FIS-XXXXXXXX`. |
| `850 - 867` | `GET /api/maestro/buscar-factura/:criterio` | Busca factura original para NC/ND. Actualmente solo filtra por `id` y `numero_factura`; conviene añadir `OR numero_control = ? OR numero_control LIKE ?`. |
| `1005`, `1026`, `2513` | `/api/maestro/auditoria-fiscal` y `/api/maestro/configuracion-fiscal` | 100% agnósticos de marca. |
| `3338 - 3395` | `POST /api/maestro/registrar-reporte-fiscal` | Recibe los cierres X/Z desde cualquier caja y hace `UPSERT` en `reportes_fiscales_cierre` incluyendo `raw_data` JSON. **Funciona tal cual con CG.** |
| `3858 - 4405` | `construirLibroVentasData` y `/api/maestro/libro-ventas` | Lee `ventas_locales` + `reportes_fiscales_cierre` (`obtenerMapaZetasServidor`) y valida documentos fiscales a través de `numero_control` y `datos_json.hka`. |

---

### D. Frontend de Facturación (`public/index_cajera/punto-de-venta/facturacion.html` — 27.835 líneas)
| Líneas en `facturacion.html` | Bloque / Función | Qué hace actualmente |
| :---: | :--- | :--- |
| `1380 - 1435`, `15631 - 15655` | `#campo-impuesto-percibido` / `#monto-percibido` | Muestra input de Impuesto Percibido cuando `currentEmissionMode === 'FISCAL_HKA' && isSujetoPasivoEspecial`. |
| `9972 - 9994` | Pre-chequeo de impresora en `processSale()` | Antes de tocar stock ni correlativos, llama `consultarEstadoFiscal(puerto)`. Si falla, aborta la venta protegiendo inventario. |
| `10112 - 10126` | Selección de `tipoCorrelativo` | Si es abono de deuda CxC en modo fiscal usa `'TICKET_NO_FISCAL'`; si es NC usa `'NOTA_CREDITO'`; si es ND usa `'NOTA_DEBITO'`; si es factura usa `currentEmissionMode`. |
| `10343 - 10458` | **Enrutador de Emisión Fiscal en `processSale()`** | Llama a `prepararComandosNotaCreditoFiscal`, `prepararComandosNotaDebitoFiscal`, `prepararComandosNoFiscalHKA` o `prepararComandosFacturaFiscal`, ejecuta `emitirTramasHKA`, y construye:<br>• `nroFacturaOficial` = `FIS-00000001` (clave interna Nexus).<br>• `nroControlOficialHKA` = `${serialImpresora}-${nroFisicoTiquera}` (ej. `2VR9999999-00000059`).<br>• `datosExtraHKA` = `{ hka_nro_doc, hka_serial_impresora, hka_fecha_impresion, hka_hora_impresion, hka_nro_z }`. |
| `10490` | Escudo post-fiscalización de stock | Si el documento ya fue impreso fiscalmente y ocurre una carrera de stock de último milisegundo, guarda igualmente la venta para no descuadrar la máquina fiscal con la BD. |
| `10719 - 10885` | Cálculo final de bases/IVA/IGTF y guardado `guardarVentaLocal(newSale)` | Desglosa `precioBaseBs` según `window.includeIVA`, calcula `montoIgtf` (3% sobre divisas netas aplicadas si `isSujetoPasivoEspecial === true`), y guarda `datos_hka: datosExtraHKA` + `datos_json`. |
| `15830 - 15904` | Carga inicial de `config_factura` al abrir el POS | Lee `tipo_emision`, `puerto_com_fiscal`, `codigo_barra_fiscal`, activa `isFiscalMode = true`, ejecuta `checkFiscalStatus` (`16026`) y `consultarModeloFiscal` (`15878`). *(En CG, **todas** las máquinas CG soportan Nota de Débito `openNd`, por lo que nunca se deshabilita el botón ND)*. |
| **`17904 - 18804`** | **BLOQUE DE CONSTRUCTORES DE TRAMAS HKA** | Contiene juntas las 4 funciones constructoras:<br>1. `prepararComandosNoFiscalHKA` (`17904 - 17974`)<br>2. `prepararComandosFacturaFiscal` (`17978 - 18198`)<br>3. `prepararComandosNotaCreditoFiscal` (`18204 - 18488`)<br>4. `prepararComandosNotaDebitoFiscal` (`18494 - 18804`)<br>**Justo debajo de la línea `18804` se ubicará el BLOQUE ÚNICO CG.** |
| `21032`, `21218 - 21325` | Función `printInvoice(saleData)` | Ruta secundaria de impresión directa cuando se invoca `printInvoice`. |
| `22894 - 22912` | `window.mostrarErrorHardwareFiscal(mensajeError)` | Abre el modal `#modal-error-hardware` (`¡ALERTA FISCAL!`). **100% reutilizable para mostrar errores del Anexo A de CG.** |
| `23968`, `24042`, `24496` | Validaciones de modo para NC, ND y Guías de Despacho | Habilitan búsqueda de factura afectada cuando `currentEmissionMode` es electrónico o máquina fiscal. |

---

### E. Vistas Auxiliares que Interactúan con la Máquina Fiscal
1. **`public/index_cajera/configuracion/configuracion_fiscal.html` (1.116 líneas):**
   - Selector `#tipo-emision-select` (línea `12`): opciones `TICKET_NO_FISCAL`, `FISCAL_HKA`, `FORMA_LIBRE`, `ELECTRONICA`.
   - Campo `#configPuertoCOM`, botón `identificarImpresora()`, programación de encabezado/IVA/reloj HKA, código de barras fiscal y tabla de **Mapeo de Métodos de Pago** (`flag_impresora` y `PE01..PE16`).
2. **`public/index_cajera/punto-de-venta/cierre_de_caja.html`:**
   - Líneas `309-355` y `1569`: Muestra botones **Reporte X**, **Cierre Z Fiscal**, **Memoria Fiscal** y **Reimpresión Auditoría** cuando está activo el modo de máquina fiscal.
   - Líneas `2371-2845`: `procesarCicloReporteFiscal(tipo)` (en HKA envía `I0X`/`I0Z`, espera 20s, extrae con `U0X`/`U0Z` y llama `guardarReporteFiscalLocal`), `ejecutarMemoriaFiscal()` y `ejecutarReimpresion()`.
3. **`public/index_cajera/movimientos_de_caja/gestion_de_gastos.html` (líneas `256-260`, `367`, `636-685`) y `gestion_de_ingresos.html` (líneas `259-263`, `373`, `640-690`):**
   - Cuando está activa la máquina fiscal, imprimen un comprobante **Documento No Fiscal** al registrar un gasto o ingreso de caja.

---

## 3.2. Matriz Comparativa Directa: Protocolo HKA (TFHKA) vs Protocolo CG (CGtechs)

| Aspecto Técnico | Máquina Fiscal HKA (Actual en NEXUS POS) | Máquina Fiscal CG — CGtechs (Nueva Integración) |
| :--- | :--- | :--- |
| **Medios de Transporte** | Solo Serial COM | **3 Canales:** Serial COM (USB), REST HTTP (`POST /cg`), TCP Socket Raw |
| **Velocidad Serial (Baudios)** | **`9600` baudios**, 8N1 | **`115200` baudios**, 8N1, sin control de flujo |
| **Formato de Trama** | Binario `STX (0x02) + ASCII Latin1 + ETX (0x03) + LRC (XOR)` + `ENQ/ACK/NAK` | **JSON UTF-8 puro** (terminado en `\n` para Serial y TCP; body JSON normal en REST) |
| **Apertura de Factura** | Implícita (`iS*`, `iR*`, `i00` antes del primer ítem) | Explícita: **`openF`** `{ cli, rif, address }` (vacíos `""` si no personalizada) |
| **Apertura de NC / ND** | `iF*`, `iD*`, `iI*` + comandos de ítem distintos (`d0..d3` en NC, `' '/!/"/#'` en ND) | Explícita: **`openNc`** / **`openNd`** `{ cli, rif, address, inv, serial, date, time }` |
| **Envío de Ítems** | `' '/!/"/#' + precio(10) + cant(8) + desc(35)` | **`addItem`** `{ desc (512), qty (x1000), price (x100), tax_iva ("0".."4"), incl_tax ("s"\|"n") }` (**mismo comando** para Factura, NC y ND) |
| **IVA Incluido vs Base** | Depende del Flag 21 interno de la impresora (`00` vs `01`) | Explícito en cada ítem con **`"incl_tax": "s"`** o **`"n"`** |
| **Índices de Tasas IVA** | `' '`=0%, `'!'`=16%, `'"'`=8%, `'#'`=31% (`1`=16%, `2`=8%, `3`=31%) | **`"0"`=Exento, `"1"`=Percibido, `"2"`=8% Reducido, `"3"`=16% General, `"4"`=31% Ampliado** |
| **Descuentos** | Comandos `p-` / `q-` sobre último ítem o subtotal | **`discount`** `{ desc, value (x100), type ("a"\|"p"), tax_iva ("0".."4") }` por alícuota |
| **Texto Fiscal Adicional** | `@texto` (40 chars) o `i01...` | **`addText`** `{ text, center, bold, double }` (antes/después de ítem o tras cierre parcial `"p"`) |
| **Código de Barras / QR** | `y...` limitado según modelo (`SRP-280` no soporta) | **`printBar`** (`EAN13`, `CODE128`, `CODE39`, `ITF`, etc.) y **`printQR`** nativo en todas las CG |
| **Formas de Pago** | Códigos `01..19` (Bs) y `20..24` (Divisas); `2XX` parcial + `1XX` total + comando **`199`** para IGTF | **`addPay`** `{ id: 1..16, amount (x100) }`: slots **`1..12` = Bs**, slots **`13..16` = Divisas fijas (calculan IGTF automático)**; vuelto automático con `confChangePMTS` |
| **Cierre y Obtención de N° Fiscal** | El pago total cierra; luego hay que enviar **`S1`** y parsear texto/posiciones para sacar el N° | Explícito: **`closeF`** `{ type: "t" }` -> **devuelve directamente `{ tipo_documento, numero }` en JSON** |
| **Cancelar Factura Abierta** | Comando `7` | **`cancelF`** `{}` (válido antes de cierre parcial `"p"`) |
| **Documento No Fiscal (DNF)** | `800` + líneas `80...` + `810` | **`openNf`** -> **`addTextNf`** `{ text, center, bold, double }` -> **`closeNf`** -> devuelve `{ numero }` |
| **Reporte X y Reporte Z** | `I0X`/`I0Z`, **esperar 20 seg**, luego `U0X`/`U0Z` y parsear 217 o 595 bytes fijos | **`rptX`** `{ query_only }` y **`rptZ`** `{}` -> **devuelven inmediatamente todo el JSON desglosado** sin espera artificial ni parseo de bytes |

---

## 3.3. Las 7 Trampas Críticas Detectadas (Puntos de Atención Obligatoria para los Agentes)

### ⚠️ Trampa 1: Inversión de Índices de IVA entre HKA y CG
- En HKA (y en `reportes_fiscales_cierre` de NEXUS POS): **Tasa 1 = General (16%)**, **Tasa 2 = Reducido (8%)**, **Tasa 3 = Adicional (31%)**.
- En **CG (`addItem` / `discount` pág. 25)**:
  - `"0"` = Exento (0%)
  - `"1"` = Percibido
  - **`"2"` = Reducido (8,00%)**
  - **`"3"` = General (16,00%)**
  - **`"4"` = Ampliado (31,00%)**
- **Regla obligatoria:** Jamás mapear Tasa 1 -> `"1"`. Usar función dedicada `mapearTasaIvaCG(item, tasasFiscales)` que mapee `16% / "G" -> "3"`, `8% / "R" -> "2"`, `31% / "A" -> "4"`, `Percibido -> "1"`, `0% / "E" -> "0"`.
- Igualmente, al guardar un **`rptZ` / `rptX`** de CG en `reportes_fiscales_cierre`: leer el arreglo `data.Ventas.iva` buscando por `tasa_iva`:
  - `tasa_iva === 1600` (o índice 2 del array `iva`) -> `base_imponible_tasa_1` (`bi / 100`) e `impuesto_tasa_1` (`monto_iva / 100`).
  - `tasa_iva === 800` -> `base_imponible_tasa_2` (`bi / 100`) e `impuesto_tasa_2` (`monto_iva / 100`).
  - `tasa_iva === 3100` -> `base_imponible_tasa_3` (`bi / 100`) e `impuesto_tasa_3` (`monto_iva / 100`).

### ⚠️ Trampa 2: Precio con IVA Incluido (`window.includeIVA`) vs `"incl_tax"` en CG
- En `facturacion.html` (`window.includeIVA` es `true` por defecto, línea `4272`), `item.precio` en el carrito contiene el precio de venta **con IVA incluido** cuando `window.includeIVA === true`, o el precio base cuando `window.includeIVA === false`.
- En CG no dependemos de ningún "Flag 21" oculto:
  - Si `tax_iva === "0"` (Exento): enviamos `price: Math.round(precioUnitarioBs * 100)` e `"incl_tax": "n"`.
  - Si `tax_iva !== "0"` y `window.includeIVA === true`: enviamos `price: Math.round(precioUnitarioBs * 100)` e **`"incl_tax": "s"`**. Así un producto de `Bs. 100,00` (IVA incluido) viaja como `price: 10000, incl_tax: "s"`, evitando pérdidas de `±0,01 Bs` al dividir entre `1.16` antes de enviar.
  - Si `tax_iva !== "0"` y `window.includeIVA === false`: enviamos `price: Math.round(precioUnitarioBs * 100)` e **`"incl_tax": "n"`**.

### ⚠️ Trampa 3: Pagos en Divisas (Slots `13..16`), IGTF Automático y Cuadre al Céntimo
- En CG, enviar un pago `addPay` con `id` entre `13` y `16` hace que **la máquina fiscal aumente automáticamente `total_factura` sumándole el 3% de IGTF sobre la porción en divisas**.
- **Atención al monto en `addPay` cuando hay Divisas:**
  - En NEXUS POS (`facturacion.html:10154-10178`), los inputs `.payment-input` cuyo método es USD tienen el valor digitado **en Dólares** (ej. `$10.00`), mientras los métodos en Bs tienen el valor **en Bolívares** (ej. `Bs. 500.00`).
  - La máquina fiscal CG recibe **todos los `amount` de `addPay` en Bolívares (enteros x 100)**. Por tanto, un pago en USD debe convertirse a Bs multiplicando por `window.dolarExchangeRate` (`Math.round(montoUsd * tasaBcv * 100)`).
  - **Secuencia inteligente anti-descuadre en `main.js` (`cg-emitir-documento`)**:
    1. Enviar primero todos los pagos en **Moneda Local** (`id: 1..12`).
    2. Si hay pagos en **Divisas** (`id: 13..16`): consultar `queryPayments` para ver exactamente el saldo pendiente en Bs (`faltante = total_factura - total_pagos`).
    3. Si el cliente entregó más divisas que el faltante (para recibir vuelto en Bs), registrar en el slot de divisa `13..16` únicamente la base en divisas que cubre la factura (o el monto neto aplicado) y consultar `queryPayments` de nuevo: la máquina devolverá el `total_factura` actualizado con `total_igtf` incluido. Si por redondeo de `±1` céntimo aún queda `total_factura > total_pagos` (o si el cliente pagó el 3% de IGTF en Bs o en la misma divisa), completar la diferencia exacta según los pagos recibidos antes de llamar `closeF` (`{"type":"t"}`).
  - **Nota sobre Notas de Débito (`openNd`):** Según el Manual CG (págs. 26 y 29), `addPay` aplica a **Factura** y **Nota de Crédito**. En **Nota de Débito (`openNd`)** NO se deben enviar comandos `addPay` (o si el firmware los rechaza con `32/33`, cerrar directamente con `closeF` `{"type":"t"}`).

### ⚠️ Trampa 4: Búsqueda de Factura Original para Notas de Crédito / Débito (`time` y `numero_control`)
- `openNc` y `openNd` en CG exigen **4 datos de la factura afectada**:
  1. `inv`: Número físico impreso (ej. `"00000059"`).
  2. `serial`: Serial de 10 caracteres de la máquina fiscal (ej. `"2VR9999999"`).
  3. `date`: Fecha en formato `"DD-MM-YYYY"` (ej. `"15-07-2026"`).
  4. `time`: Hora en formato `"HH:MM"` (ej. `"14:30"`).
- **Dos detalles que hoy faltan en HKA y debemos asegurar para CG:**
  1. Cuando HKA cierra una factura en `main.js:29423`, solo devuelve `{ numeroFactura, serialImpresora }` y deja `resultadoFiscal.fecha` y `resultadoFiscal.hora` como `undefined` en `facturacion.html:10428-10430`! En **CG**, al cerrar con `closeF`, nuestro bloque en `main.js` consultará/adjuntará `fecha` (`DD-MM-YYYY`), `hora` (`HH:MM:SS`) y `numeroZ` (`NroUltRptZ`) desde `queryStatus("normal")`, guardándolos en `datosExtraHKA` (`hka_nro_doc`, `hka_serial_impresora`, `hka_fecha_impresion`, `hka_hora_impresion`, `hka_nro_z`, `marca_fiscal: 'CG'`). Y si se hace NC a una factura antigua que solo tenga `facturaOriginal.fecha_emision` (`YYYY-MM-DD HH:MM:SS`), extraeremos `HH:MM` de ahí como respaldo.
  2. En `main.js:16548` (`obtener-factura-local`) y `server.js:858` (`/api/maestro/buscar-factura/:criterio`), la consulta SQL actualmente busca `WHERE id = ? OR numero_factura = ? OR numero_factura LIKE ?`. Como el número físico de la máquina se guarda en `numero_control` (`2VR9999999-00000059`), debemos ampliar ese `WHERE` con `OR numero_control = ? OR numero_control LIKE ?` para que buscar `"59"` o `"00000059"` encuentre siempre la factura física al primer intento.

### ⚠️ Trampa 5: Puertos Virtuales `com0com` Invisibles para `SerialPort.list()`
- En `main.js:18774`, `leer-puertos` solo llama `await SerialPort.list()`. En Windows 10/11 con `com0com-2.2.2.0-x64-fre-signed`, esos puertos no aparecen en `SerialPort.list()`.
- **Solución:** Enriquecer `leer-puertos` en `main.js` para fusionar `SerialPort.list()` con la consulta al registro `HKLM\HARDWARE\DEVICEMAP\SERIALCOMM` (exactamente como documenta la Guía CG pág. 7), sin perder los metadatos de los puertos USB reales.

### ⚠️ Trampa 6: Rollback Automático (`cancelF` / `closeNf`) si Falla un Comando a Mitad de Documento
- Si `openF` tuvo éxito (la máquina CG entró en estado *Documento Fiscal en Curso*) y el 3er producto falla en `addItem` (por ejemplo, `error_code: 54` precio cero, o `81` sin papel tras reintento), si `main.js` simplemente devuelve error al frontend, **la máquina fiscal queda con la factura abierta** y rechazará la siguiente venta con `error_code: 33` o `100`.
- **Solución obligatoria en el Bloque CG de `main.js`:** El orquestador transaccional `cg-emitir-documento` llevará una bandera `documentoFiscalAbierto = true` tras `openF`/`openNc`/`openNd` (y ` cierreParcialEnviado = false`). Si cualquier paso intermedio falla antes del cierre parcial, enviará automáticamente `{ "cmd": "cancelF" }` en un bloque `catch` antes de devolver el error detallado a la cajera. Si era un DNF (`openNf`), enviará `{ "cmd": "closeNf" }`.

### ⚠️ Trampa 7: Exclusividad de Canal Física/Emulador y Concurrencia Serial
- Nunca abrir dos conexiones Serial simultáneas al mismo `COM` ni mezclar `REST` con `COM` en la misma sesión de encendido.
- En `main.js`, todas las operaciones hacia la máquina CG deben pasar por una **cola de exclusión mutua (`cgCommandMutex`)** para que un chequeo de estado periódico jamás colisione con una impresión de factura o un Reporte Z en curso.

---

# PARTE IV — Plan Maestro de Integración ("Orden de Batalla" por Bloques)

## 4.1. Estrategia de Coexistencia Limpia (`FISCAL_CG`)

Para mantener **compatibilidad 100% intacta** con `FISCAL_HKA`, `ELECTRONICA`, `FORMA_LIBRE` y `TICKET_NO_FISCAL`, y al mismo tiempo aprovechar **toda** la infraestructura fiscal ya construida en NEXUS POS (correlativos `FIS-`, Libro de Ventas SENIAT, Notas de Crédito/Débito, Cierre de Caja `reportes_fiscales_cierre`, sincronización con Maestro LAN y VPS):

1. **Nuevo valor de `tipo_emision` en `config_factura`:** **`"FISCAL_CG"`** (*Máquina Fiscal CGtechs — Modelo CG (USB / WiFi REST / TCP)*).
2. **Objeto de configuración dentro de `config_factura` (`config_cg`):**
   ```json
   {
     "tipo_emision": "FISCAL_CG",
     "puerto_com_fiscal": "COM12",
     "cg_fiscal": {
       "transporte": "SERIAL",
       "puerto_com": "COM12",
       "baud_rate": 115200,
       "host": "127.0.0.1",
       "puerto_red": 62465,
       "timeout_ms": 15000,
       "indice_pago_cambio": 1,
       "imprimir_ctrl_interno": true
     }
   }
   ```
   - `transporte`: `"SERIAL"` (USB 115200 8N1) | `"REST"` (`POST http://host:puerto_red/cg`, en física puerto `80`) | `"TCP"` (`host:puerto_red` socket por comando).
3. **Estructura de metadatos guardados en cada venta (`ventas_locales`):**
   - `numero_factura`: `FIS-00000059` (correlativo interno primario de NEXUS POS, prefijo `FIS-`).
   - `numero_control`: `${serialImpresora}-${nroFisicoPadded8}` (ej. `2VR9999999-00000059`).
   - `datos_hka` (y `datos_json.hka` por retrocompatibilidad con `obtener-libro-ventas` en `main.js:24736` y `server.js`, más alias `datos_json.cg`):
     ```json
     {
       "marca_fiscal": "CG",
       "modelo_fiscal": "CG",
       "hka_nro_doc": "00000059",
       "hka_serial_impresora": "2VR9999999",
       "hka_fecha_impresion": "15-07-2026",
       "hka_hora_impresion": "14:30:22",
       "hka_nro_z": "0034"
     }
     ```
   - **Resultado:** El **Libro de Ventas SENIAT**, el validador de **Notas de Crédito**, las **Retenciones de IVA** y la **Sincronización LAN/VPS** reconocen automáticamente todas las facturas CG como documentos fiscales válidos **sin tocar ni una sola línea de SQL del Libro de Ventas**.

---

## 4.2. Especificación del BLOQUE ÚNICO CG en `main.js`

- **Ubicación exacta en `main.js`:** Insertar como **un único bloque autocontenido y claramente delimitado** justo al terminar `programar-maquina-fiscal` de HKA (alrededor de la **línea `30650`** de `main.js`), bajo el encabezado:
  ```js
  // ============================================================================
  // BLOQUE INTEGRACIÓN MÁQUINA FISCAL CG (CGTECHS - MODELO CG)
  // Protocolo JSON unificado sobre SERIAL (115200 8N1), REST (/cg) y TCP (\n)
  // ============================================================================
  ```
- **Componentes internos que debe contener este bloque en `main.js`:**
  1. **`CG_ERROR_MAP` y `decodificarErrorCG(statusObj)`:** Mapa completo de los códigos `1..117` del Anexo A + lectura de `status.errors[]` para devolver mensajes humanos accionables en español (ej. `71` -> *"Es necesario realizar el Cierre de Jornada Fiscal (Reporte Z) antes de facturar."*, `81` -> *"Impresora fiscal CG sin papel térmico."*, `82` -> *"Tapa de la impresora fiscal CG abierta."*).
  2. **`cgMutex` (Cola secuencial asíncrona):** Garantiza que solo 1 comando o transacción hable con la máquina CG a la vez.
  3. **Capa de Transporte Unificada `enviarComandoCG(cfg, payloadObj, timeoutMs = 15000)`:**
     - **Modo `"REST"`:** `axios.post('http://' + host + ':' + port + '/cg', payloadObj, { headers: { 'Content-Type': 'application/json' }, timeout: timeoutMs })`.
     - **Modo `"TCP"`:** `new net.Socket()`, conecta a `host:port`, escribe `JSON.stringify(payloadObj) + '\n'`, acumula `data` en UTF-8 hasta `\n` o evento `close`, parsea JSON y destruye socket (cumpliendo *"una conexión por comando"* de la Guía pág. 3).
     - **Modo `"SERIAL"`:** Abre `new SerialPort({ path: portName, baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, rtscts: false, xon: false, xoff: false, autoOpen: false })`, envía `JSON.stringify(payloadObj) + '\n'`, acumula respuesta UTF-8 hasta encontrar `\n` (o balanceo JSON válido), cierra el puerto de forma sincronizada (`closeAndResolve`) y retorna el JSON parseado. *(Nota: Para secuencias multi-comando como una factura completa en `"SERIAL"`, mantener el puerto COM abierto durante toda la transacción `openF -> addItem... -> addPay... -> closeF` y cerrarlo al finalizar el documento, evitando abrir/cerrar el driver USB 10 veces en una misma factura; en `"TCP"` sí usar 1 socket por comando tal como exige el firmware)*.
  4. **Handlers IPC del Bloque CG (5 canales limpios):**
     - **`ipcMain.handle('cg-consultar-estado', async (event, cgConfig))`**
       - Ejecuta `querySerial` + `queryFirmware` + `queryStatus({ query: "normal" })`.
       - Retorna `{ success: true, marca: 'CG', modelo: 'CG', serial, rif, fabricante, firmware, fecha, hora, nroFactura: pad8(NroUltFac), nroZ: pad4(NroUltRptZ), contadores, fechas }`.
     - **`ipcMain.handle('cg-emitir-documento', async (event, { tipo, documento, cgConfig }))`**
       - Orquesta transaccionalmente:
         - **`FACTURA` / `NOTA_CREDITO` / `NOTA_DEBITO`:**
           1. Consulta rápida o caché de `querySerial` (si no viene el serial) para asegurar el serial oficial.
           2. Envía `openF` / `openNc` / `openNd`. Marca `docAbierto = true`.
           3. Envía textos iniciales (`addText`) si existen (ej. `CTRL INT: FIS-00000059` o comentarios).
           4. Envía cada ítem con `addItem`.
           5. Envía descuentos por alícuota con `discount` (si existen).
           6. Envía código de barras (`printBar`) o QR (`printQR`) si está habilitado en configuración.
           7. Si es `FACTURA` o `NOTA_CREDITO`, envía los pagos (`addPay`) verificando con `queryPayments` si hay divisas (`id: 13..16`) para cuadrar el IGTF automático del 3%.
           8. Envía `closeF` (`{ type: "t" }`) -> obtiene `{ tipo_documento, numero }`. Marca `docAbierto = false`.
           9. Consulta `queryStatus({ query: "normal" })` para adjuntar `fecha`, `hora` y `NroUltRptZ` exactos del RTC fiscal.
           10. Si **cualquier** paso entre (2) y (8) lanza error y `docAbierto === true`, ejecuta automáticamente `{ cmd: "cancelF" }` antes de retornar `{ success: false, errorType: 'CG_ERROR', errorCode, msg }`.
         - **`NO_FISCAL` (DNF para abonos de deuda, gastos e ingresos de caja):**
           1. Envía `openNf` -> N líneas `addTextNf` (+ `printBar`/`printQR` opcional) -> `closeNf`.
           2. En caso de error intermedio, envía `closeNf` de limpieza.
           3. Retorna `{ success: true, noFiscal: true, numeroDNF: resClose.data?.numero }`.
     - **`ipcMain.handle('cg-emitir-reporte', async (event, { tipoReporte, params, cgConfig }))`**
       - Soporta:
         - `'X'` / `'X_CONSULTA'`: `rptX` con `{ query_only: false | true }`.
         - `'Z'`: `rptZ` `{}` + consulta `queryStatus("normal")` para `NroUltFac` -> transforma directamente la respuesta JSON de CG al formato exacto de `reportes_fiscales_cierre` (`numeroZ`, `fechaEmision` ISO `YYYY-MM-DD`, `horaEmision`, `ultimaFactura`, `exento`, `base1`, `impuesto1`, `base2`, `impuesto2`, `base3`, `impuesto3`, `igtf`, `rawData: JSON.stringify(res.data)`).
         - `'MEMORIA_FISCAL'`: `rptF` (`mode: 'date'|'number', from, to, type: 'print'`).
         - `'AUDITORIA'`: `rptA` (`mode: 'date'|'number', from, to, filter, print: true` con fallback automático de `filter` español -> inglés si retorna error `1..20`).
     - **`ipcMain.handle('cg-configurar-pagos', async (event, { pagosConfig, indiceCambio, cgConfig }))`**
       - Ejecuta `confPMTS` (si se pasan descripciones `1..16`), `confChangePMTS` (si se pasa `indiceCambio`), y finalmente `queryPMTS` para devolver la tabla real confirmada por la máquina.
     - **`ipcMain.handle('cg-comando-directo', async (event, { payload, cgConfig }))`**
       - Permite enviar cualquier JSON arbitrario desde la herramienta de diagnóstico/soporte técnico en `cierre_de_caja.html` o `configuracion_fiscal.html`.
  5. **Mejora en `leer-puertos` (`main.js:18774`):**
     - Combinar `await SerialPort.list()` con la lectura de `HKLM\HARDWARE\DEVICEMAP\SERIALCOMM` en Windows para que aparezcan tanto cables USB reales como pares virtuales `com0com` (`COM11`, `COM12`).

---

## 4.3. Especificación del BLOQUE ÚNICO CG en `facturacion.html`

- **Ubicación exacta del Bloque Principal en `facturacion.html`:** Insertar como **un único bloque cohesivo** inmediatamente después de `prepararComandosNotaDebitoFiscal` (línea **`18805`** de `facturacion.html`):
  ```js
  // ============================================================================
  // BLOQUE INTEGRACIÓN MÁQUINA FISCAL CG (CGTECHS - MODELO CG)
  // Constructores de Payload JSON y Helpers de Estado Fiscal CG
  // ============================================================================
  ```
- **Funciones que contendrá este bloque en `facturacion.html`:**
  1. `obtenerConfigFiscalCG(fullConfigData)`: Normaliza la configuración de transporte (`SERIAL` / `REST` / `TCP`, puerto COM, IP, puerto de red).
  2. `mapearIndiceIvaCG(item)`: Devuelve `"0"` (Exento), `"1"` (Percibido), `"2"` (8% Reducido), `"3"` (16% General) o `"4"` (31% Ampliado).
  3. `mapearIndicePagoCG(idMetodo, inputDOM)`:
     - Lee el slot configurado `1..16` (desde `data-flag` / configuración de métodos de pago).
     - **Salvaguarda inteligente:** Si el método de pago es en moneda `USD` / Divisa y el usuario dejó por accidente un flag de HKA como `"20"`, lo mapea automáticamente al slot de divisa CG **`13`** (rango `13..16`). Y si es un método en `BS` y tiene un código fuera de `1..12` (o `"00"`), lo mapea de forma segura a **`1`** (Efectivo Bs), garantizando que un método en Bs jamás dispare IGTF por error y un método en USD siempre use slots `13..16`.
  4. `prepararDocumentoFacturaCG(cliente, cart, pagos, nroControlInterno, comentario)`
  5. `prepararDocumentoNotaCreditoCG(cliente, cart, pagos, facturaOriginal, nroControlInterno, comentario)`
  6. `prepararDocumentoNotaDebitoCG(cliente, cart, facturaOriginal, nroControlInterno, comentario)`
  7. `prepararDocumentoNoFiscalCG(cliente, cart, pagos, nroRecibo)`
  8. `checkFiscalStatusCG(cgConfig)`: Verifica conexión con `window.nexusAPI.consultarEstadoCG(cgConfig)` y muestra banner verde (`🟢 Máquina Fiscal CG en línea — Serial: ...`) o abre `window.mostrarErrorHardwareFiscal(msg)`.

- **Los 8 Puntos de Enganche Mínimos en `facturacion.html` (donde hoy se pregunta por `'FISCAL_HKA'`):**
  1. **Línea `9972` (Pre-chequeo en `processSale`):** `else if (currentEmissionMode === 'FISCAL_CG')` -> llama `window.nexusAPI.consultarEstadoCG(window.configFiscalCG)`.
  2. **Línea `10112` (Tipo de correlativo en `processSale`):** Tratar `(esPagoDeuda && (currentEmissionMode === 'FISCAL_HKA' || currentEmissionMode === 'FISCAL_CG'))` como `'TICKET_NO_FISCAL'`.
  3. **Línea `10343` (Enrutador de emisión en `processSale`):** Añadir rama `else if (currentEmissionMode === 'FISCAL_CG')` que construye el payload con las funciones del Bloque CG, invoca `window.nexusAPI.emitirDocumentoCG(...)` y puebla `nroControlOficialHKA` y `datosExtraHKA` con el mismo contrato de salida.
  4. **Línea `10490` (Guardia de stock post-fiscalización):** Incluir `|| currentEmissionMode === 'FISCAL_CG'`.
  5. **Línea `15637` (Visibilidad opcional de Impuesto Percibido):** Incluir `|| currentEmissionMode === 'FISCAL_CG'`.
  6. **Línea `15866` (Inicialización al cargar `config_factura`):** Añadir rama `else if (currentEmissionMode === 'FISCAL_CG')` que carga `window.configFiscalCG`, fija `isFiscalMode = true` y llama `checkFiscalStatusCG(window.configFiscalCG)` (sin bloquear el botón de Nota de Débito, ya que CG siempre soporta `openNd`).
  7. **Líneas `21032`, `21218`, `21228` (`printInvoice`):** Incluir `'FISCAL_CG'` para desviar al hardware CG si se invoca impresión directa.
  8. **Líneas `23968`, `24042`, `24496` (Buscadores de Factura Afectada para NC, ND y Guía):** Permitir `'FISCAL_CG'` igual que `'FISCAL_HKA'`.

---

## 4.4. Enganches en los Archivos Complementarios

1. **`preload.js` (junto a la línea `250`):**
   Exponer los 5 métodos en `window.nexusAPI`:
   ```js
   consultarEstadoCG: (cgConfig) => ipcRenderer.invoke('cg-consultar-estado', cgConfig),
   emitirDocumentoCG: (payload) => ipcRenderer.invoke('cg-emitir-documento', payload),
   emitirReporteCG: (payload) => ipcRenderer.invoke('cg-emitir-reporte', payload),
   configurarPagosCG: (payload) => ipcRenderer.invoke('cg-configurar-pagos', payload),
   enviarComandoDirectoCG: (payload) => ipcRenderer.invoke('cg-comando-directo', payload),
   ```
2. **`public/index_cajera/configuracion/configuracion_fiscal.html`:**
   - Agregar en `#tipo-emision-select` (línea `14`):
     `<option value="FISCAL_CG">Máquina Fiscal CGtechs — Modelo CG (USB Serial / WiFi REST / TCP)</option>`
   - Mostrar subpanel `#section_cg` cuando se elija `FISCAL_CG`:
     - Selector de Medio de Conexión: `USB / Puerto Serial COM (115200)` | `WiFi / Red REST HTTP (/cg)` | `WiFi / Red TCP Socket`.
     - Si es `SERIAL`: usa el campo Puerto COM (con soporte de escritura manual ej. `COM12` + lista detectada con registro de Windows).
     - Si es `REST` o `TCP`: campos `Host / IP o Serial` (ej. `127.0.0.1`, `192.168.1.20` o `2VR0000001`) y `Puerto` (`80` por defecto en máquina física REST, o puerto del emulador ej. `62465`).
     - Botón **Identificar Máquina CG** (`consultarEstadoCG`) mostrando Serial, RIF, Firmware, Fecha/Hora RTC, Última Factura y Último Reporte Z.
     - Tabla de Mapeo de Formas de Pago adaptada a CG: slots `1..12` (Moneda Nacional Bs), slots `13..16` (Moneda Extranjera / IGTF 3% fijo), selector de `Forma de Pago para Cambio/Vuelto` (`confChangePMTS`, default `1`) y botón **Sincronizar Pagos con Máquina CG** (`confPMTS` + `confChangePMTS` + `queryPMTS`).
3. **`public/index_cajera/punto-de-venta/cierre_de_caja.html`:**
   - En línea `1569`: mostrar los botones fiscales también cuando `currentEmissionMode === 'FISCAL_CG'`.
   - En `procesarCicloReporteFiscal(tipo)`: si `currentEmissionMode === 'FISCAL_CG'`, llamar `window.nexusAPI.emitirReporteCG({ tipoReporte: tipo, cgConfig })` **sin la espera artificial de 20 segundos de HKA ni llamada extra a `U0X/U0Z`**, y guardar directamente el resultado normalizado con `window.nexusAPI.guardarReporteFiscalLocal(reporteData)`.
   - En `ejecutarMemoriaFiscal()` y `ejecutarReimpresion()`: enviar `rptF` y `rptA` vía `emitirReporteCG`.
4. **`gestion_de_gastos.html` y `gestion_de_ingresos.html`:**
   - Si `currentEmissionMode === 'FISCAL_CG'`, enviar las líneas del comprobante a `window.nexusAPI.emitirDocumentoCG({ tipo: 'NO_FISCAL', documento: { lineas: [...] }, cgConfig })`.
5. **`main.js` (`16356`, `16548`) y `server.js` (`858`, `1146`):**
   - Añadir `else if (tipo === 'FISCAL_CG') prefijo = 'FIS-';` en ambos generadores de correlativos.
   - Añadir `OR numero_control = ? OR numero_control LIKE ?` en ambos buscadores de facturas para NC/ND.

---

## 4.5. Recetario Completo de Secuencias JSON Paso a Paso (Listas para Probar)

### Escenario A: Factura Simple en Bolívares (1 Producto Gravado 16% + 1 Exento, Pago Efectivo con Vuelto)
*(Carrito: 2 unidades de "HARINA PAN 1KG" exenta a Bs. 45,00 c/u = 90,00; 1 unidad de "REFRESCO 2L" gravado 16% con IVA incluido a Bs. 116,00 = 116,00. Total = Bs. 206,00. Cliente paga con Bs. 250,00 en Efectivo [slot 1]).*

```json
// Paso 1: Abrir Factura
{ "cmd": "openF", "data": { "cli": "JUAN PEREZ", "rif": "V-12345678", "address": "AV BOLIVAR VALENCIA" } }

// Paso 2 (Opcional): Referencia interna de Nexus POS
{ "cmd": "addText", "data": { "text": "REF INTERNA: FIS-00000001", "center": false, "bold": false, "double": false } }

// Paso 3: Ítem 1 (Exento -> tax_iva: "0")
{ "cmd": "addItem", "data": { "desc": "HARINA PAN 1KG", "qty": 2000, "price": 4500, "tax_iva": "0", "incl_tax": "n" } }

// Paso 4: Ítem 2 (IVA General 16% incluido -> tax_iva: "3", incl_tax: "s")
{ "cmd": "addItem", "data": { "desc": "REFRESCO 2L", "qty": 1000, "price": 11600, "tax_iva": "3", "incl_tax": "s" } }

// Paso 5: Pago recibido Bs. 250,00 en Efectivo Bs (slot 1, configurado como cambio en confChangePMTS)
{ "cmd": "addPay", "data": { "id": 1, "amount": 25000 } }

// Paso 6: Cerrar Factura Total -> La máquina imprime Cambio Bs. 44,00 y retorna {"tipo_documento":"Factura","numero":1}
{ "cmd": "closeF", "data": { "type": "t" } }
```

### Escenario B: Factura con Pago Mixto (Pago Móvil Bs + Efectivo USD con IGTF 3% Automático)
*(Total productos = Bs. 1.000,00. Cliente paga Bs. 500,00 por Pago Móvil [slot 3] y el resto `$10.00` a tasa `50,00` = Bs. 500,00 en Efectivo USD [slot 13 = Divisa], más Bs. 15,00 del 3% IGTF en Efectivo Bs [slot 1]).*

```json
// 1. Abrir y cargar ítems por Bs. 1.000,00
{ "cmd": "openF", "data": { "cli": "COMERCIAL ALFA C.A.", "rif": "J-30112233-4", "address": "CARACAS" } }
{ "cmd": "addItem", "data": { "desc": "SERVICIO TECNICO", "qty": 1000, "price": 100000, "tax_iva": "3", "incl_tax": "s" } }

// 2. Registrar primero pago en Moneda Local (Pago Móvil slot 3: Bs. 500,00)
{ "cmd": "addPay", "data": { "id": 3, "amount": 50000 } }

// 3. Registrar pago en Divisa (Efectivo USD slot 13: Bs. 500,00) -> ¡La máquina suma automáticamente Bs. 15,00 (1500) de IGTF!
{ "cmd": "addPay", "data": { "id": 13, "amount": 50000 } }

// 4. Consultar saldo exacto en vivo con queryPayments
{ "cmd": "queryPayments" }
// -> Responde: { "total_factura": 101500, "total_factura_moneda_local": 100000, "total_igtf": 1500, "total_pagos": 100000, ... }

// 5. Cubrir los Bs. 15,00 restantes del IGTF (en Efectivo Bs slot 1 o en el medio elegido por la cajera)
{ "cmd": "addPay", "data": { "id": 1, "amount": 1500 } }

// 6. Cerrar Factura Total
{ "cmd": "closeF", "data": { "type": "t" } }
```

### Escenario C: Nota de Crédito sobre Factura Física `#00000059`
```json
// 1. Abrir Nota de Crédito referenciando factura original física
{
  "cmd": "openNc",
  "data": {
    "cli": "JUAN PEREZ",
    "rif": "V-12345678",
    "address": "AV BOLIVAR VALENCIA",
    "inv": "00000059",
    "serial": "2VR9999999",
    "date": "15-07-2026",
    "time": "14:30"
  }
}

// 2. Ítem devuelto (mismo comando addItem)
{ "cmd": "addItem", "data": { "desc": "REFRESCO 2L", "qty": 1000, "price": 11600, "tax_iva": "3", "incl_tax": "s" } }

// 3. Medio de reintegro (o si se omite, va automático a Forma de Pago 1)
{ "cmd": "addPay", "data": { "id": 1, "amount": 11600 } }

// 4. Cerrar Nota de Crédito Total -> Retorna {"tipo_documento":"Nota de Crédito","numero":1}
{ "cmd": "closeF", "data": { "type": "t" } }
```

### Escenario D: Documento No Fiscal (Abono CxC / Gasto / Ingreso de Caja)
```json
{ "cmd": "openNf" }
{ "cmd": "addTextNf", "data": { "text": "RECIBO DE PAGO DE DEUDA", "center": true, "bold": true, "double": false } }
{ "cmd": "addTextNf", "data": { "text": "RECIBO NRO: TICK-00000015", "center": false, "bold": false, "double": false } }
{ "cmd": "addTextNf", "data": { "text": "CLIENTE: JUAN PEREZ (V-12345678)", "center": false, "bold": false, "double": false } }
{ "cmd": "addTextNf", "data": { "text": "TOTAL ABONADO BS: 500.00", "center": false, "bold": true, "double": false } }
{ "cmd": "closeNf" }
```

---

## 4.6. Plan de Pruebas y Certificación contra el Emulador `cgemu`

Orden recomendado de validación para los agentes implementadores usando `cgemu`:

1. **Prueba 1 — Conectividad Triple:**
   - Levantar instancia `Caja 1` en `http://127.0.0.1:7480` con puerto REST fijo (ej. `62465`), TCP fijo (`62466`) y par `com0com` (`COM11` en emulador / `COM12` en NEXUS POS).
   - Probar `Identificar Máquina CG` en `configuracion_fiscal.html` por **REST**, reiniciar instancia y probar por **TCP**, reiniciar instancia y probar por **SERIAL (`COM12`, 115200)**. Verificar que muestre Serial `2VR9999999` y RIF `J-50714244-2`.
2. **Prueba 2 — Configuración de Formas de Pago (`confPMTS` + `confChangePMTS`):**
   - Programar slots `1..12` (Bs) y `13..16` (Divisas) + slot `1` como cambio. Verificar con `queryPMTS` que `indice: 1` tenga `"cambio": true` y `13..16` tengan `"divisa": true`.
3. **Prueba 3 — Facturación Completa e Impuestos:**
   - Emitir Factura Consumidor Final, Factura Personalizada con ítems Exentos (`"0"`), Reducido 8% (`"2"`), General 16% (`"3"`) y Ampliado 31% (`"4"`), probando `window.includeIVA = true` (`incl_tax: "s"`) y `false` (`incl_tax: "n"`). Verificar que el total en el rollo de 80 mm de `cgemu` cuadre al céntimo con `ventas_locales` en SQLite.
4. **Prueba 4 — Pagos Mixtos, Divisas (IGTF 3%) y Vuelto:**
   - Emitir factura pagada parcialmente en Bs y parcialmente en USD (`id: 13`), con y sin vuelto. Verificar cálculo de IGTF en el ticket del emulador y en `monto_igtf` de `ventas_locales`.
5. **Prueba 5 — Nota de Crédito (`openNc`) y Nota de Débito (`openNd`):**
   - Buscar la factura recién emitida por su número físico impreso (`00000001`), emitir devolución parcial por NC y cargo adicional por ND. Verificar en rollo virtual los datos de `Factura Afectada`, `Serial`, `Fecha` y `Hora`.
6. **Prueba 6 — Documentos No Fiscales (`openNf`):**
   - Emitir un abono de deuda CxC en `facturacion.html` y un recibo en `gestion_de_gastos.html` / `gestion_de_ingresos.html`.
7. **Prueba 7 — Simulación de Fallas de Hardware y Rollback `cancelF`:**
   - Activar en la consola de `cgemu` **Sin papel** (`81`) y **Tapa abierta** (`82`): verificar que `#modal-error-hardware` muestre el mensaje exacto en español, que **no se descuente stock** y que al restaurar el papel la siguiente factura salga limpia sin quedar bloqueada en `error_code: 33 / 100`.
8. **Prueba 8 — Reporte X (`rptX`), Cierre Z (`rptZ`) y Libro de Ventas SENIAT:**
   - Desde `cierre_de_caja.html`, emitir Reporte X y luego Cierre Z Fiscal. Verificar que `reportes_fiscales_cierre` registre `numero_z`, `exento`, `base_imponible_tasa_1/2/3`, `impuesto_tasa_1/2/3` e `igtf`, y que en el **Libro de Ventas (Vista Fiscal SENIAT)** todas las facturas y NC del día aparezcan asociadas a su `N° Control` (`2VR9999999-00000001`) y su `N° Reporte Z`.
