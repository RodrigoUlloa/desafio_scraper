/**
 * Configuración central del scraper.
 *
 * Todo lo que sea "una constante del sitio" o "un parámetro de cortesía"
 * vive aquí para que no haya números mágicos repartidos por los servicios.
 */

/** Repositorio digital del TFA (OEFA). */
export const BASE_URL =
  'https://publico.oefa.gob.pe/repdig/consulta/consultaTfa.xhtml';

/**
 * Identificadores JSF del formulario y de la tabla de resultados.
 * Se obtienen del HTML inicial y son estables mientras no cambie la vista.
 */
export const FORM_ID = 'listarDetalleInfraccionRAAForm';
export const DATATABLE_ID = `${FORM_ID}:dt`;
export const SEARCH_BUTTON_ID = `${FORM_ID}:btnBuscar`;
/** Contenedor que el botón buscar manda re-renderizar. */
export const RESULTS_CONTAINER_ID = `${FORM_ID}:pgLista`;

/**
 * El servidor rechaza peticiones sin un User-Agent de navegador,
 * y JSF necesita que el Referer apunte a la misma vista.
 */
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Parámetros de red y de reintentos. */
export const HTTP_CONFIG = {
  /** Los PDFs llegan a pesar más de 10 MB, así que el timeout es generoso. */
  timeoutMs: 120_000,
  /** Intentos totales por petición (1 original + 4 reintentos). */
  maxAttempts: 5,
  /** Primer backoff; se duplica en cada intento. */
  baseDelayMs: 1_000,
  /** Techo del backoff para no quedarse dormido diez minutos. */
  maxDelayMs: 60_000,
  /** Ruido aleatorio (0–30 %) para no reintentar todos a la vez. */
  jitterRatio: 0.3,
  /** Pausa fija entre peticiones consecutivas, para no saturar el servidor. */
  politenessDelayMs: 800,
} as const;

/** Códigos HTTP que justifican reintentar en vez de abandonar. */
export const RETRYABLE_STATUS_CODES = [408, 425, 429, 500, 502, 503, 504];

/** Errores de red transitorios de Node/undici. */
export const RETRYABLE_ERROR_CODES = [
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
];

/** Valores por defecto de la ejecución; los flags de la CLI los sobrescriben. */
export const DEFAULT_RUN_OPTIONS = {
  /**
   * El DataTable acepta cualquier tamaño de página, no solo 10.
   * Con 200 filas los 1753 registros salen en 9 peticiones en vez de 176.
   */
  pageSize: 200,
  maxPages: Number.POSITIVE_INFINITY,
  maxDownloads: Number.POSITIVE_INFINITY,
  downloadPdfs: true,
  outputDir: 'output',
} as const;

/**
 * Cada cuántas descargas se vuelca `documents.json` a disco.
 *
 * El guardado al cerrar cada página no basta: con `pageSize` de 200 y PDFs de
 * varios MB, una página tarda decenas de minutos, y cortar antes de que termine
 * dejaba el catálogo sin ninguno de esos registros. Con 10 se pierde, como
 * mucho, la información de nueve descargas, y el volcado síncrono al recibir
 * Ctrl+C cubre incluso ese resto.
 */
export const SAVE_EVERY_N_DOWNLOADS = 10;

/** Rutas de salida, relativas a `outputDir`. */
export const OUTPUT_FILES = {
  documents: 'documents.json',
  failed: 'failed-downloads.json',
  pdfDir: 'pdfs',
} as const;
