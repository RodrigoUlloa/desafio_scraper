import { constants, writeFileSync } from 'node:fs';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { OUTPUT_FILES } from '../config';
import type { FailedDownload, StoredDocument } from '../types';
import { logger } from '../utils/logger';

/**
 * Persistencia en disco de metadatos, PDFs y registro de fallos.
 *
 * Escribe durante el recorrido, no al final. Una corrida completa dura horas,
 * así que el catálogo se vuelca cada pocas descargas, al cerrar cada página y
 * al recibir una interrupción. Si el proceso muere, lo ya descargado queda
 * reflejado y la próxima corrida reutiliza los PDFs existentes.
 */
export class StorageService {
  private readonly documentsPath: string;
  private readonly failedPath: string;
  readonly pdfDir: string;

  constructor(private readonly outputDir: string) {
    this.documentsPath = join(outputDir, OUTPUT_FILES.documents);
    this.failedPath = join(outputDir, OUTPUT_FILES.failed);
    this.pdfDir = join(outputDir, OUTPUT_FILES.pdfDir);
  }

  async init(): Promise<void> {
    await mkdir(this.pdfDir, { recursive: true });
    logger.debug(`Salida en ${this.outputDir}`);
  }

  /** Reescribe el catálogo completo. Con ~1750 registros el costo es trivial. */
  async saveDocuments(documents: StoredDocument[]): Promise<void> {
    await writeFile(this.documentsPath, JSON.stringify(documents, null, 2), 'utf-8');
  }

  /**
   * Guarda los documentos que agotaron los reintentos.
   *
   * Es la lista de trabajo pendiente: permite reintentar solo lo que falló sin
   * volver a recorrer el sitio entero.
   */
  async saveFailedDownloads(failures: FailedDownload[]): Promise<void> {
    await writeFile(this.failedPath, JSON.stringify(failures, null, 2), 'utf-8');
  }

  /**
   * Vuelca catálogo y fallos de forma síncrona.
   *
   * Existe para el handler de `SIGINT`: Node no espera promesas pendientes
   * antes de terminar el proceso, así que un `await writeFile` dentro del
   * handler puede quedarse a medias. La versión síncrona garantiza que el
   * archivo queda escrito antes de salir.
   *
   * Solo debe usarse en esa ruta. En el flujo normal bloquear el hilo mientras
   * se serializan 1753 registros pararía las descargas.
   */
  flushSync(documents: StoredDocument[], failures: FailedDownload[]): void {
    writeFileSync(this.documentsPath, JSON.stringify(documents, null, 2), 'utf-8');
    writeFileSync(this.failedPath, JSON.stringify(failures, null, 2), 'utf-8');
  }

  pdfPath(filename: string): string {
    return join(this.pdfDir, filename);
  }

  /** Permite saltarse lo ya descargado y retomar donde quedó la corrida previa. */
  async exists(path: string): Promise<boolean> {
    try {
      await access(path, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
}
