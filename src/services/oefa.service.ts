import { createWriteStream } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  BASE_URL,
  DATATABLE_ID,
  FORM_ID,
  RESULTS_CONTAINER_ID,
  SEARCH_BUTTON_ID,
} from '../config';
import {
  extractFormFields,
  extractPartialUpdate,
  extractRowCount,
  extractViewState,
} from '../parsers/jsf.parser';
import { parseDocumentRows } from '../parsers/oefa.parser';
import type { DocumentRecord, ResultPage } from '../types';
import { parseContentDispositionFilename } from '../utils/filename';
import { logger } from '../utils/logger';
import { HttpService } from './http.service';

/**
 * El servidor respondió una página HTML donde debía venir un PDF.
 *
 * Es el modo de fallo más traicionero del sitio: cuando el ViewState no
 * corresponde a la vista que renderizó la fila, JSF no devuelve un error,
 * devuelve la página de nuevo con estado 200. Sin esta comprobación el
 * scraper guardaría HTML con extensión `.pdf` y lo daría por exitoso.
 */
export class StaleViewStateError extends Error {
  constructor(message = 'El servidor devolvió HTML en vez de un PDF (ViewState expirado)') {
    super(message);
    this.name = 'StaleViewStateError';
  }
}

export interface DownloadResult {
  bytes: number;
  /** Nombre con el que OEFA publica el archivo, según `Content-Disposition`. */
  serverFilename: string | null;
}

/**
 * Cliente del repositorio digital del TFA.
 *
 * Encapsula el protocolo de la vista JSF: mantener el ViewState encadenado,
 * reenviar el formulario completo en cada postback y traducir las respuestas
 * parciales a registros.
 */
export class OefaService {
  private readonly http = new HttpService();
  /** Campos del formulario leídos del HTML inicial. */
  private baseFields: Record<string, string> = {};
  /** ViewState de la última respuesta; se encadena en cada petición. */
  private viewState = '';

  /** Abre la sesión: cookie `JSESSIONID`, campos del formulario y ViewState. */
  async initSession(): Promise<void> {
    logger.info('Abriendo sesión en el repositorio digital de OEFA...');

    const { data } = await this.http.get(BASE_URL);
    this.baseFields = extractFormFields(data, FORM_ID);
    this.viewState = extractViewState(data);

    logger.debug(`Campos del formulario: ${Object.keys(this.baseFields).join(', ')}`);
  }

  /**
   * Dispara la búsqueda con los filtros vacíos para listar todo.
   *
   * Es obligatorio: la tabla se renderiza vacía (`rowCount: 0`) hasta que
   * alguien pulsa "Buscar". Sin este paso no hay nada que paginar.
   *
   * @returns Total de registros que declara el paginador.
   */
  async search(): Promise<number> {
    logger.info('Ejecutando búsqueda sin filtros para listar todos los registros...');

    const { data } = await this.http.postForm<string>(
      this.buildPayload({
        'javax.faces.partial.ajax': 'true',
        'javax.faces.source': SEARCH_BUTTON_ID,
        'javax.faces.partial.execute': '@all',
        'javax.faces.partial.render': `${RESULTS_CONTAINER_ID} ${FORM_ID}:txtNroexp`,
        [SEARCH_BUTTON_ID]: SEARCH_BUTTON_ID,
      }),
      { ajax: true },
    );

    this.viewState = extractViewState(data);

    const total = extractRowCount(data);
    if (total === null) {
      throw new Error('La búsqueda no devolvió un total de registros.');
    }

    logger.info(`El sitio declara ${total} registros.`);
    return total;
  }

  /**
   * Pide una página del DataTable.
   *
   * `first` es el offset absoluto y `rows` el tamaño de página. El componente
   * acepta cualquier `rows`, no solo el 10 que usa la interfaz, así que subirlo
   * reduce las peticiones en un orden de magnitud.
   */
  async fetchPage(first: number, rows: number): Promise<ResultPage> {
    const { data } = await this.http.postForm<string>(
      this.buildPayload({
        'javax.faces.partial.ajax': 'true',
        'javax.faces.source': DATATABLE_ID,
        'javax.faces.partial.execute': DATATABLE_ID,
        'javax.faces.partial.render': DATATABLE_ID,
        'javax.faces.behavior.event': 'page',
        'javax.faces.partial.event': 'page',
        [`${DATATABLE_ID}_pagination`]: 'true',
        [`${DATATABLE_ID}_first`]: String(first),
        [`${DATATABLE_ID}_rows`]: String(rows),
        [`${DATATABLE_ID}_skipChildren`]: 'true',
        [`${DATATABLE_ID}_encodeFeature`]: 'true',
      }),
      { ajax: true },
    );

    this.viewState = extractViewState(data);

    // La paginación devuelve solo las filas; la búsqueda, la tabla completa.
    const fragment = extractPartialUpdate(data, DATATABLE_ID) ?? data;

    return { records: parseDocumentRows(fragment), viewState: this.viewState };
  }

  /**
   * Descarga el PDF de un registro y lo escribe en `destination`.
   *
   * El postback debe usar el ViewState de la respuesta que renderizó esa fila,
   * porque el id del enlace incluye el índice de fila dentro de la página
   * (`...:dt:12:j_idt63`). Por eso se descarga página por página, sin re-paginar
   * entre documentos: el mismo ViewState sirve para todas las filas de la página.
   */
  async downloadPdf(record: DocumentRecord, destination: string): Promise<DownloadResult> {
    if (!record.downloadLinkId || !record.uuid) {
      throw new Error('El registro no tiene enlace de descarga.');
    }

    const response = await this.http.postForm<Readable>(
      this.buildPayload({
        [record.downloadLinkId]: record.downloadLinkId,
        param_uuid: record.uuid,
      }),
      { responseType: 'stream' },
    );

    const contentType = String(response.headers['content-type'] ?? '');
    if (contentType.includes('text/html') || contentType.includes('text/xml')) {
      response.data.destroy();
      throw new StaleViewStateError();
    }

    // Se escribe a `.part` y se renombra al final: si el proceso muere a
    // medias, el archivo incompleto no pasa por bueno en la próxima corrida.
    const partial = `${destination}.part`;

    try {
      await pipeline(response.data, createWriteStream(partial));
      await rename(partial, destination);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }

    // El servidor responde en chunks y sin `Content-Length`, así que el tamaño
    // real se toma del archivo ya escrito.
    const { size } = await stat(destination);

    return {
      bytes: size,
      serverFilename: parseContentDispositionFilename(
        response.headers['content-disposition'] as string | undefined,
      ),
    };
  }

  /**
   * Arma el cuerpo de un postback.
   *
   * Cada petición reenvía el formulario completo más el ViewState vigente;
   * `extra` agrega los parámetros propios de la acción (buscar, paginar o
   * descargar).
   */
  private buildPayload(extra: Record<string, string>): Record<string, string> {
    return {
      ...this.baseFields,
      'javax.faces.ViewState': this.viewState,
      ...extra,
    };
  }
}
