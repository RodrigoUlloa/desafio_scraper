# Scraper OEFA — Repositorio Digital del TFA

Scraper en TypeScript que extrae los 1753 documentos de [publico.oefa.gob.pe/repdig](https://publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml) y descarga sus PDFs.

Sin automatización de navegador: solo `axios` + `cheerio`.

## Requisitos

- Node.js 20+
- npm

## 1. Instalar

```bash
git clone <url-del-repositorio>
cd scraper-challenge
npm install
```

## 2. Probar que funciona

```bash
npm run scrape:sample
```

Descarga 1 página y 3 PDFs. Toma menos de un minuto.

## 3. Extraer el catálogo completo (sin PDFs)

```bash
npm run scrape:metadata
```

Genera `output/documents.json` con los 1753 registros en ~10 segundos.

## 4. Corrida completa

```bash
npm run scrape
```

Recorre todo y descarga todos los PDFs. Se puede cortar con `Ctrl+C` y relanzar: los archivos ya descargados se omiten.

## Opciones

Los flags van después de `--`:

```bash
npm run scrape -- --max-downloads=20 --page-size=100
```

| Opción | Descripción | Por defecto |
| --- | --- | --- |
| `--page-size=N` | Filas por página | `200` |
| `--max-pages=N` | Máximo de páginas a recorrer | todas |
| `--max-downloads=N` | Máximo de PDFs por corrida | todos |
| `--no-pdf` | Solo metadatos | descarga |
| `--out=DIR` | Carpeta de salida | `output` |
| `--help` | Ayuda | |

`DEBUG=1` activa trazas detalladas.

## Salida

```
output/
├── documents.json          # catálogo de registros
├── failed-downloads.json   # descargas que agotaron los reintentos
└── pdfs/
    ├── 0001 - Corporación del Mar S.A. y otros - Resolución 264-2012-OEFA-TFA.pdf
    ├── 0002 - Consorcio Pacífico Sur S.R.L. - Resolución 007-2016-OEFA-TFA-SEPIM.pdf
    └── 0003 - Nutrifish S.A.C. - Resolución 019-2015-OEFA-TFA-SEPIM.pdf
```

El nombre lleva el administrado y la resolución para reconocer el archivo sin abrirlo. El correlativo va delante para que el directorio se ordene igual que la tabla del sitio y para que dos registros nunca colisionen. Cuando un expediente tiene varias empresas se usa la primera y se marca `y otros`; el listado completo queda en `documents.json`.

```json
{
  "numero": 1,
  "expediente": "891-08-PRODUCE/DIGSECOVI-Dsvs",
  "administrado": "Corporación del Mar S.A.\nAustral Group S.A.A.",
  "unidadFiscalizable": "Planta Playa Lado Norte Puerto Malabrigo",
  "sector": "Pesquería",
  "resolucion": "264-2012-OEFA/TFA",
  "uuid": "153a6d2a-cbed-40ef-b8ef-cd2272b19867",
  "pdfFile": "0001 - Corporación del Mar S.A. y otros - Resolución 264-2012-OEFA-TFA.pdf",
  "serverFilename": "RTFA N° 264-2012.pdf"
}
```

Los metadatos se guardan al terminar cada página, no al final.

## Otros comandos

```bash
npm test          # 43 tests, sin red
npm run build     # compila a dist/
npm start         # ejecuta dist/
npm run typecheck
```

## Manejo de errores 429

- Se reintenta ante `429`, `408`, `425` y `5xx`, y ante cortes de red.
- Backoff exponencial: 1s → 2s → 4s → 8s, con techo de 60s y jitter de hasta 30%.
- Si el servidor manda `Retry-After`, ese valor tiene prioridad.
- Tras 5 intentos el documento se anota en `failed-downloads.json` y el scraper sigue con el siguiente.
- Ante `404` o `400` no se reintenta.
- Pausa fija de 800 ms entre peticiones.

## Cómo funciona el sitio

El sitio usa JSF 2 (Mojarra) + PrimeFaces 6.0. Eso implica:

1. **Todo es POST con estado.** Cada respuesta trae un `javax.faces.ViewState` nuevo que hay que reenviar en el siguiente POST.
2. **La tabla arranca vacía** (`rowCount: 0`). Hay que disparar el botón "Buscar" con filtros vacíos.
3. **El tamaño de página es negociable.** La interfaz muestra 10 filas, pero `dt_rows` acepta 200: el catálogo sale en 9 peticiones en vez de 176.
4. **Los PDFs no tienen URL.** La descarga es un POST con el id del `commandLink` y un `param_uuid`. El id incluye el índice de fila de la página vigente, así que el scraper descarga los PDFs de cada página antes de avanzar.

Si el ViewState no corresponde a la vista actual, JSF no da error: devuelve la página con estado `200`. Se detecta por `Content-Type` y se renueva la página antes de reintentar.

## Estructura

```
src/
├── index.ts                    # CLI y orquestación
├── config/                     # URLs, ids JSF, parámetros de reintentos
├── types/                      # contratos TypeScript
├── services/
│   ├── http.service.ts         # sesión, cortesía, backoff
│   ├── oefa.service.ts         # buscar, paginar, descargar
│   └── storage.service.ts      # persistencia
├── parsers/
│   ├── jsf.parser.ts           # ViewState, formulario, updates parciales
│   └── oefa.parser.ts          # filas → registros
└── utils/                      # backoff, nombres de archivo, logger
```

## Nota sobre el sitio del Poder Judicial

El objetivo principal del enunciado (`jurisprudencia.pj.gob.pe`) requiere VPN a Perú. Sin ese acceso, el scraper se desarrolló y verificó contra el sitio alternativo que el propio enunciado ofrece. Ambos son aplicaciones JSF, así que el protocolo es el mismo; portarlo exige capturar los ids del formulario y ajustar el mapeo de columnas en `oefa.parser.ts`.

## Licencia

MIT.
