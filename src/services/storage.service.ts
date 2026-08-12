import { constants } from 'node:fs';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { OUTPUT_FILES } from '../config';
import type { FailedDownload, StoredDocument } from '../types';
import { logger } from '../utils/logger';

/**
 * Persistencia en disco de metadatos, PDFs y registro de fallos.
 *
 * Escribe después de cada página en vez de al final. Una corrida completa dura
 * horas; si el proceso muere en la página 7, los metadatos de las 6 anteriores
 * ya están en disco y la próxima corrida reutiliza los PDFs existentes.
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
