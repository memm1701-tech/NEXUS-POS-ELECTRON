# Máquinas Fiscales Soportadas en NEXUS POS

Registro oficial de marcas, modelos e imágenes asociadas para el módulo de configuración fiscal (`public/index_cajera/configuracion/configuracion_fiscal.html`).

---

## Integración HKA (The Factory HKA)

Protocolo serial directo `STX/ETX/LRC` a `9600 baudios` (Manual V8.5.0 Venezuela / `TfhkaJava Ver1.5`).

### Grupo 2 — Protocolo Expandido (Soportan Nota de Débito y Tramas Ampliadas)

| # | Marca / Fabricante | Modelo | ID Interno / Código `SV` | Imagen en `assets/` |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Bixolon | **Bixolon SRP-812** | `SRP-812` (`Z1F`) | `assets/Bixolon-SRP-812.png` |
| 2 | The Factory HKA | **HKA-80** | `HKA-80` (`Z7C`) | `assets/HKA-80.jpg` |
| 3 | Bixolon / HKA | **DT-230** | `DT-230` (`Z6B`) | `assets/DT-230.jpg` |
| 4 | Aclas | **Aclas PP9** | `PP9` (`ZZH`) | `assets/Aclas-PP9.jpg` |
| 5 | Aclas | **Aclas PP9 PLUS** | `PP9-PLUS` (`ZZP`) | `assets/Aclas-PP9-PLUS.jpg` |
| 6 | Pantum | **Pantum P3100DL** | `P3100DL` (`ZYA`) | `assets/Pantum-P3100DL.jpg` |
| 7 | Dascom | **Dascom Tally 1140** | `TALLY-1140` (`Z6C`) | `assets/Dascom-Tally-1140.jpg` |

### Grupo 1 — Protocolo Legacy (Sin Soporte de Nota de Débito)

| # | Marca / Fabricante | Modelo | ID Interno / Código `SV` | Imagen en `assets/` |
| :-: | :--- | :--- | :--- | :--- |
| 8 | Dascom | **Dascom Tally 1125** | `TALLY-1125` / `TD1125` (`Z6A`) | `assets/Dascom-Tally-1125.jpg` |
| 9 | Bixolon | **Bixolon SRP-270** | `SRP-270` (`Z1A`) | `assets/Bixolon-SRP-270.jpg` |
| 10 | Bixolon | **Bixolon SRP-280** | `SRP-280` (`Z1E`) | `assets/Bixolon-SRP-280.jpg` |
| 11 | Bixolon | **Bixolon SRP-350** | `SRP-350` (`Z1B`) | `assets/Bixolon-SRP-350.jpg` |
| 12 | The Factory HKA | **HKA-112** | `HKA-112` (`Z7A`) | `assets/HKA-112.jpg` |
| 13 | Custom | **Custom KUBE** | `KUBE` | `assets/Custom-KUBE.jpg` |
| 14 | Star Micronics | **Star HSP7000** | `HSP7000` (`ZPA`) | `assets/Star-HSP7000.jpg` |

---

## Integración CGtechs (En Integración — Próximamente)

Protocolo JSON unificado por USB Serial (`115200 baudios`), WiFi REST (`POST /cg`) y WiFi TCP (`manual-maquina-fiscal-cg.pdf` V1.1.0 / V1.1.1).

| # | Marca / Fabricante | Modelo | ID Interno / Serial Base | Imagen en `assets/` |
| :-: | :--- | :--- | :--- | :--- |
| 1 | CGtechs, C.A. | **CGtechs CG** | `CG` (`2VR...`) | `assets/CGtechs.png` |
