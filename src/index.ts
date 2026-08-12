import { DEFAULT_RUN_OPTIONS } from './config';
import { OefaService, StaleViewStateError } from './services/oefa.service';
import { StorageService } from './services/storage.service';
import type {
  DocumentRecord,
  FailedDownload,
  RunOptions,
  StoredDocument,
} from './types';
import { buildPdfFilename } from './utils/filename';
import { logger } from './utils/logger';

/**
 * Punto de entrada y orquestación.
 *
 * El recorrido es página a página, y dentro de cada página se descargan sus
 * PDFs antes de avanzar. No es un capricho: el enlace de descarga incluye el
 * índice de fila dentro de la vista actual, así que solo es válido mientras
 * esa página siga siendo la vigente en el servidor.
 */

const HELP = `
Scraper del Repositorio Digital del TFA (OEFA)

Uso: npm run scrape -- [opciones]

Opciones:
  --page-size=N       Filas por página que se piden al servidor (por defecto ${DEFAULT_RUN_OPTIONS.pageSize})
  --max-pages=N       Recorrer como máximo N páginas (por defecto todas)
  --max-downloads=N   Descargar como máximo N PDFs en esta corrida
  --no-pdf            Extraer solo los metadatos, sin descargar PDFs
  --out=DIR           Carpeta de salida (por defecto "${DEFAULT_RUN_OPTIONS.outputDir}")
  --help              Mostrar esta ayuda

Ejemplos:
  npm run scrape -- --no-pdf                 # catálogo completo, sin PDFs
  npm run scrape -- --max-downloads=5        # prueba corta de extremo a extremo
  npm run scrape                             # corrida completa
`;

function parseArgs(argv: string[]): RunOptions {
  const options: RunOptions = { ...DEFAULT_RUN_OPTIONS };

  for (const arg of argv) {
    const [flag, rawValue] = arg.split('=');

    switch (flag) {
      case '--page-size':
        options.pageSize = requirePositiveInt(flag, rawValue);
        break;
      case '--max-pages':
        options.maxPages = requirePositiveInt(flag, rawValue);
        break;
      case '--max-downloads':
        options.maxDownloads = requirePositiveInt(flag, rawValue);
        break;
      case '--no-pdf':
        options.downloadPdfs = false;
        break;
      case '--out':
        options.outputDir = rawValue || DEFAULT_RUN_OPTIONS.outputDir;
        break;
      case '--help':
      case '-h':
        console.log(HELP);
        process.exit(0);
        break;
      default:
        throw new Error(`Opción desconocida: ${arg}\n${HELP}`);
    }
  }

  return options;
}

function requirePositiveInt(flag: string, raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${flag} necesita un entero positivo, se recibió "${raw}".`);
  }
  return value;
}

/** Deja fuera lo que solo tiene sentido dentro de la vista que generó la fila. */
function toStoredDocument(record: DocumentRecord): StoredDocument {
  const { rowIndex: _rowIndex, downloadLinkId: _downloadLinkId, ...rest } = record;
  return { ...rest, pdfFile: null, serverFilename: null };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  const oefa = new OefaService();
  const storage = new StorageService(options.outputDir);

  const documents: StoredDocument[] = [];
  const failures: FailedDownload[] = [];
  /**
   * PDFs ya obtenidos en esta corrida, indexados por uuid.
   *
   * Un mismo expediente aparece en varias filas cuando tiene más de un
   * administrado o unidad fiscalizable, y todas comparten el mismo documento.
   * Sin este índice el scraper bajaría el mismo PDF dos o tres veces.
   */
  const pdfByUuid = new Map<string, string>();
  let downloaded = 0;
  let skipped = 0;

  // Volcar lo acumulado si el usuario corta la ejecución con Ctrl+C.
  let interrupted = false;
  process.on('SIGINT', () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    logger.warn('Interrupción recibida; guardando lo acumulado y saliendo...');
  });

  await storage.init();
  await oefa.initSession();

  const totalRecords = await oefa.search();
  const totalPages = Math.ceil(totalRecords / options.pageSize);
  const pagesToVisit = Math.min(totalPages, options.maxPages);

  logger.info(
    `${totalRecords} registros en ${totalPages} páginas de ${options.pageSize}; ` +
      `se recorrerán ${pagesToVisit}.`,
  );

  for (let page = 0; page < pagesToVisit && !interrupted; page += 1) {
    const offset = page * options.pageSize;

    let { records } = await oefa.fetchPage(offset, options.pageSize);

    // Una página vacía donde debería haber datos apunta a una sesión caída.
    if (records.length === 0 && offset < totalRecords) {
      logger.warn('Página vacía inesperada; reabriendo la sesión y reintentando.');
      await oefa.initSession();
      await oefa.search();
      records = (await oefa.fetchPage(offset, options.pageSize)).records;
    }

    logger.info(
      `Página ${page + 1}/${pagesToVisit} — ${records.length} registros (offset ${offset}).`,
    );

    // Se recuerda dónde empieza esta página para poder completar cada registro
    // con el resultado de su descarga.
    const pageStart = documents.length;
    for (const record of records) {
      documents.push(toStoredDocument(record));
    }

    if (options.downloadPdfs) {
      for (const [position, record] of records.entries()) {
        if (interrupted || downloaded >= options.maxDownloads) break;

        const stored = documents[pageStart + position];
        const report = await downloadOne(
          { oefa, storage, options, failures, pdfByUuid },
          record,
          offset,
        );

        if (report.status === 'downloaded') {
          downloaded += 1;
          stored.pdfFile = report.filename;
          stored.serverFilename = report.serverFilename;
        } else if (report.status === 'skipped') {
          skipped += 1;
          stored.pdfFile = report.filename;
        }
      }
    }

    // Se persiste al cerrar cada página para no perder el avance.
    await storage.saveDocuments(documents);
    await storage.saveFailedDownloads(failures);
  }

  logger.info(
    `Listo. ${documents.length} registros extraídos, ${downloaded} PDFs descargados, ` +
      `${skipped} ya existían, ${failures.length} fallaron.`,
  );

  if (failures.length > 0) {
    logger.warn('Los documentos fallidos quedaron registrados en failed-downloads.json.');
  }
}

/** Resultado de intentar bajar el PDF de un registro. */
type DownloadReport =
  | { status: 'downloaded'; filename: string; serverFilename: string | null }
  | { status: 'skipped'; filename: string | null }
  | { status: 'failed' };

/** Dependencias de la descarga, agrupadas para no arrastrar seis parámetros. */
interface DownloadContext {
  oefa: OefaService;
  storage: StorageService;
  options: RunOptions;
  failures: FailedDownload[];
  pdfByUuid: Map<string, string>;
}

/**
 * Descarga un PDF, con recuperación ante ViewState expirado.
 *
 * Si el servidor devuelve la página en vez del archivo, se vuelve a pedir la
 * página para renovar el ViewState y los ids de fila, y se reintenta una vez.
 * Un segundo fallo se registra y el scraper sigue con el siguiente documento,
 * que es justo lo que pide el enunciado.
 */
async function downloadOne(
  ctx: DownloadContext,
  record: DocumentRecord,
  offset: number,
): Promise<DownloadReport> {
  const { oefa, storage, options, failures, pdfByUuid } = ctx;

  if (!record.uuid || !record.downloadLinkId) {
    logger.debug(`"${record.expediente}" no tiene PDF asociado.`);
    return { status: 'skipped', filename: null };
  }

  // Varias filas pueden apuntar al mismo documento; se baja una sola vez.
  const alreadyFetched = pdfByUuid.get(record.uuid);
  if (alreadyFetched) {
    logger.debug(`"${record.expediente}" comparte PDF con ${alreadyFetched}.`);
    return { status: 'skipped', filename: alreadyFetched };
  }

  const filename = buildPdfFilename(record);
  const destination = storage.pdfPath(filename);

  if (await storage.exists(destination)) {
    logger.debug(`Ya existe, se omite: ${filename}`);
    pdfByUuid.set(record.uuid, filename);
    return { status: 'skipped', filename };
  }

  try {
    const { bytes, serverFilename } = await oefa.downloadPdf(record, destination);
    logger.info(`Descargado ${filename} (${formatBytes(bytes)})`);
    pdfByUuid.set(record.uuid, filename);
    return { status: 'downloaded', filename, serverFilename };
  } catch (error) {
    if (error instanceof StaleViewStateError) {
      logger.warn(`ViewState expirado en "${record.expediente}"; renovando la página.`);

      const refreshed = await oefa.fetchPage(offset, options.pageSize);
      const sameDocument = refreshed.records.find((row) => row.uuid === record.uuid);

      if (sameDocument) {
        try {
          const { bytes, serverFilename } = await oefa.downloadPdf(sameDocument, destination);
          logger.info(`Descargado ${filename} (${formatBytes(bytes)}) tras renovar la vista.`);
          pdfByUuid.set(record.uuid, filename);
          return { status: 'downloaded', filename, serverFilename };
        } catch (retryError) {
          recordFailure(failures, record, offset, retryError);
          return { status: 'failed' };
        }
      }
    }

    recordFailure(failures, record, offset, error);
    return { status: 'failed' };
  }
}

function recordFailure(
  failures: FailedDownload[],
  record: DocumentRecord,
  offset: number,
  error: unknown,
): void {
  const reason = error instanceof Error ? error.message : String(error);

  logger.error(`Falló "${record.expediente}": ${reason}`);
  failures.push({
    expediente: record.expediente,
    resolucion: record.resolucion,
    uuid: record.uuid,
    pageOffset: offset,
    reason,
    failedAt: new Date().toISOString(),
  });
}

function formatBytes(bytes: number): string {
  if (!bytes) return 'tamaño desconocido';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

main().catch((error: unknown) => {
  logger.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
