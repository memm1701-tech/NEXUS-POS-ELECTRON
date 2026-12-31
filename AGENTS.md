# Reglas de Diseño y Jerarquía Tipográfica — NEXUS POS

Estas reglas son **obligatorias** al crear o modificar cualquier módulo HTML/CSS de administración en `public/index_inicio_admin/` o al tocar estilos de interfaz del sistema. La referencia CSS de tokens vive en [nexus-design-system.css](public/styles/nexus-design-system.css).

## 1. Jerarquía Tipográfica Unificada

| Elemento | Tamaño | Peso (`font-weight`) | Alineación | Color / Notas |
|---|---|---|---|---|
| **Título principal de módulo (`h1` o título superior)** | `clamp(1.4rem, 2.3vw, 1.75rem)` (`~24–28px`) | `700` (Bold) | **Izquierda** | `#0f172a`, `letter-spacing: -0.02em`, `line-height: 1.2`, borde inferior `1px solid #e4e4e7` |
| **Subtítulo / descripción de cabecera** | `0.875rem` (`14px`) | `400` (Normal) | Izquierda | `#475569`, `line-height: 1.5` |
| **Título de sección (`h2`)** | `clamp(1.05rem, 1.4vw, 1.15rem)` (`~17–18.4px`) | `600` (Semibold) | **Izquierda** | `#0f172a`, `letter-spacing: -0.01em` |
| **Subtítulo / encabezado de subsección o modal (`h3`)** | `0.95rem` (`15.2px`) | `600` (Semibold) | Izquierda *(centro solo en modales de confirmación)* | `#1e293b` |
| **Valor KPI (`.kpi-value` / tarjeta numérica)** | `clamp(1.25rem, 1.8vw, 1.5rem)` (`20–24px`) | `700` (Bold) | Izquierda | `font-variant-numeric: tabular-nums` |
| **Labels de formulario (`label`)** | `0.875rem` (`14px`) | **`400` (Normal)** | Izquierda | `#334155` (no usar negrita en labels) |
| **Inputs / Selects / Textareas** | `0.875rem` (`14px`) | `400` (Normal) | Izquierda | `#0f172a`, fondo `#ffffff`, borde `1px solid #cbd5e1`, radio `6px`, foco `#2563eb` |
| **Botón principal / secundario** | `0.875rem` (`14px`) | `500` (Medium) | Centro | `border-radius: 6px`; primario `#2563eb` (hover `#1d4ed8`) |
| **Botón de acción en tabla (`Editar`, `Eliminar`, etc.)** | `0.75rem` (`12px`) | `500` (Medium) | Centro | `border-radius: 4px`, `white-space: nowrap` |
| **Encabezado de tabla (`thead th`)** | `0.75rem` (`12px`) | `600` (Semibold) | Izquierda *(según dato en col. numéricas/acciones)* | `#3f3f46`, fondo `#f4f4f5`, `uppercase`, `letter-spacing: 0.04em` |
| **Celdas de datos en tabla (`tbody td`)** | `0.875rem` (`14px`) *(tablas anchas ≥10 col: `0.8125rem` / `13px`)* | **`400` (Normal — SIN negrita)** | Izquierda *(según dato)* | `#1e293b`, **sin negrita en filas registradas**, códigos e IVA en **texto plano** sin cápsulas ni badges de color |
| **Fila de totales (`tfoot td`)** | `0.8125rem` (`13px`) | `600` (Semibold) | Según columna | `#0f172a`, fondo `#f8fafc` |
| **Notas, ayudas y etiquetas secundarias** | **Mínimo `0.75rem` (`12px`)** | `400` (Normal; `500` en badges) | Izquierda | **Prohibido texto UI `< 12px`** (`9px`, `10px`, `11px`, `0.68rem`, `0.70rem`, `0.72rem`) |

## 2. Estructura Visual y Estilo del Sistema

1. **Fondo y estructura plana:** fondo principal blanco puro (`#ffffff`). Evitar tarjetas externas decorativas (`rounded-2xl`, `shadow-sm/md/lg`, bordes alrededor de toda una sección/tabla/formulario). Separar secciones con líneas finas `1px solid #e4e4e7` y espaciado limpio. Conservar tarjetas únicamente cuando sean **funcionales/seleccionables** (KPIs, tarjetas de selección tipo radio como margen sobre costo/venta, paneles de detalle, gráficos o modales).
2. **Sin líneas gruesas de color en el lateral izquierdo:** prohibido `border-l-4`, `border-left: 3px/4px` o `border-inline-start: 3px/4px` en notas, filtros, paneles o menús activos. Las notas usan fondo suave uniforme:
   - Informativa: `background: #eff6ff; border: 1px solid #dbeafe; color: #1e40af;`
   - Advertencia: `background: #fffbeb; border: 1px solid #fde68a; color: #92400e;`
   - Error/Acceso denegado: `background: #fef2f2; border: 1px solid #fecaca; color: #991b1b;`
3. **Tablas cuadradas con bordes suaves:**
   - `border-collapse: collapse; border-radius: 0;` en `table`, `thead th`, `tbody td` y su contenedor.
   - Contenedor/cabecera: `border: 1px solid #e4e4e7;`.
   - Borde inferior de `thead th`: `1px solid #d4d4d8;`, fondo `#f4f4f5`, texto `#3f3f46`. *(No usar cabeceras azul/rojo/morado sólidas.)*
   - Celdas internas `tbody td`: `border: 1px solid #f0f0f2;`.
   - Hover de fila: `background-color: color-mix(in oklch, #2563eb 4%, transparent);`.
   - **Códigos de producto e IVA en tablas:** texto plano, sin `<code>` con fondo gris ni cápsulas de color.
4. **Botones y controles:** esquinas ligeramente redondeadas (`6px` en botones/inputs de formulario; `4px` en acciones compactas de tabla). No usar forma píldora (`9999px`) salvo excepciones heredadas aprobadas.
5. **Iconos y emojis:** sin iconos ni emojis en los módulos administrativos ni en el menú desplegado. Únicamente se usan **Flaticon UIcons** (`@flaticon/flaticon-uicons`) en el botón de retraer/desplegar y en los iconos centrados del menú lateral **retraído** en `public/inicio.html` y `public/inicio_cajera.html`.
6. **Paleta principal:**
   - Fondo: `#ffffff` | Superficie sutil: `#f8fafc` | Cabecera tabla: `#f4f4f5`
   - Texto: `#0f172a` (títulos) / `#1e293b` (datos) / `#334155` (labels) / `#475569` (subtítulos)
   - Bordes: `#e4e4e7` (general) / `#cbd5e1` (inputs) / `#d4d4d8` (cabecera tabla inf.) / `#f0f0f2` (celdas)
   - Acento primario: `#2563eb` (hover `#1d4ed8`) | Éxito: `#059669` | Aviso: `#d97706` | Error: `#dc2626`
7. **CSS moderno:** usar `@scope`, `@container`, `clamp()`, `:has()`, `color-mix()`, propiedades lógicas (`padding-inline`, `border-block-end`), `scrollbar-gutter: stable` y `text-wrap: balance` / `pretty`. **Importante:** en páginas que cargan `tailwindcss.js` (Tailwind v3.4 Play CDN), **no envolver `@scope` ni reglas de componentes dentro de `@layer`**, porque el Preflight sin capa de Tailwind v3 pisa todo lo que esté dentro de `@layer`. En grids planos añadir `align-content: start; grid-auto-rows: max-content;` para evitar estiramiento vertical.
8. **Fuente base:** `'Roboto', system-ui, -apple-system, sans-serif` (offline desde `@fontsource/roboto`).

## 3. Excepciones Intencionales (No Sobrescribir)

- **`public/index_inicio_admin/ayuda/ayuda.html` y `help.html`:** portada editorial en plano cartesiano (`Plus Jakarta Sans` + `Instrument Serif` italic).
- **`public/index_inicio_admin/ayuda/modulos_sistema.html`:** tarjetas estilo *Glassmorphism Folder Cards* (mantener colores, textos y efectos glass).
- **`public/index_inicio_admin/generador_de_codigos_de_barra/generar_codigos.html`:** interior de `#printable-label` (simulación física de ticket térmico `58mm`/`80mm`).
- **`public/index_inicio_admin/tienda_online/tienda.html`:** vitrina pública orientada al cliente final.
- **`public/index_inicio_admin/acerca_de.html`:** documento legal de lectura (`@scope (.acerca-legal)`).
- **`public/inicio.html`:** opciones principales del menú lateral en negro `#000000`, submenús `#6B6B6B`, nombre de empresa `font-normal` y caja cuadrada (`4px`).
- **Gráficos SVG / Canvas (Chart.js, BCV SVG):** etiquetas numéricas de ejes pueden mantener su tamaño técnico de renderizado.
