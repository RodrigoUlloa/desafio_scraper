/**
 * Contratos TypeScript compartidos por todo el scraper.
 */

/** Estado de una vista JSF: sin esto el servidor ignora cualquier POST. */
export interface JsfViewState {
  /** Valor del input oculto `javax.faces.ViewState` de la última respuesta. */
  viewState: string;
  /**
   * Campos del formulario (inputs, selects) con sus valores actuales.
   * JSF exige reenviar el formulario completo en cada postback; si falta un
   * campo, el servidor lo interpreta como vacío y puede resetear la búsqueda.
   */
  fields: Record<string, string>;
}

/** Una fila de la tabla de resultados del repositorio digital de OEFA. */
export interface DocumentRecord {
  /** Número correlativo que muestra la primera columna de la tabla. */
  numero: number;
  /**
   * Índice de fila dentro de la página actual (`data-ri`).
   * Forma parte del id del enlace de descarga, así que solo es válido
   * contra el ViewState de la respuesta que renderizó esta fila.
   */
  rowIndex: number;
  expediente: string;
  administrado: string;
  unidadFiscalizable: string;
  sector: string;
  resolucion: string;
  /** Identificador del documento en el backend; viaja como `param_uuid`. */
  uuid: string | null;
  /** Id del commandLink JSF que dispara la descarga (`...:dt:12:j_idt63`). */
  downloadLinkId: string | null;
}

/**
 * Registro tal como se persiste en `documents.json`.
 *
 * Añade a la fila lo que solo se sabe después de intentar la descarga.
 * `rowIndex` y `downloadLinkId` no se guardan: solo son válidos dentro de la
 * vista que los generó, así que fuera de esa corrida no significan nada.
 */
export interface StoredDocument
  extends Omit<DocumentRecord, 'rowIndex' | 'downloadLinkId'> {
  /** Nombre del PDF en disco, o `null` si aún no se ha descargado. */
  pdfFile: string | null;
  /** Nombre original del archivo según el servidor. */
  serverFilename: string | null;
}

/** Página de resultados ya parseada, junto al ViewState que la produjo. */
export interface ResultPage {
  records: DocumentRecord[];
  viewState: string;
}

/** Documento cuya descarga falló tras agotar los reintentos. */
export interface FailedDownload {
  expediente: string;
  resolucion: string;
  uuid: string | null;
  /** Offset de la página donde vive la fila, para poder reintentar después. */
  pageOffset: number;
  reason: string;
  failedAt: string;
}

/** Resultado de una descarga individual. */
export type DownloadOutcome =
  | { status: 'downloaded'; path: string; bytes: number }
  | { status: 'skipped'; path: string }
  | { status: 'failed'; reason: string };

/** Opciones de ejecución, resueltas desde los flags de la CLI. */
export interface RunOptions {
  /** Filas por página que se le piden al DataTable. */
  pageSize: number;
  /** Máximo de páginas a recorrer (`Infinity` = todas). */
  maxPages: number;
  /** Máximo de PDFs a descargar en esta corrida (`Infinity` = todos). */
  maxDownloads: number;
  /** Si es `false`, solo extrae metadatos y no descarga PDFs. */
  downloadPdfs: boolean;
  /** Carpeta base de salida. */
  outputDir: string;
}
