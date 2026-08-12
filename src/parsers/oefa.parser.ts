import * as cheerio from 'cheerio';

import type { DocumentRecord } from '../types';

/**
 * Parsing de la tabla de resultados del repositorio digital de OEFA.
 *
 * Columnas: Nro. | Número de expediente | Administrado | Unidad fiscalizable |
 * Sector | Nro. Resolución de Apelación | Archivo.
 */

/** Índices de columna, nombrados para que las filas no se lean como `tds[3]`. */
const COLUMN = {
  numero: 0,
  expediente: 1,
  administrado: 2,
  unidadFiscalizable: 3,
  sector: 4,
  resolucion: 5,
} as const;

/**
 * El enlace de descarga es un commandLink de JSF renderizado como
 * `mojarra.jsfcljs(form, {'<idDelLink>':'<idDelLink>','param_uuid':'<uuid>'}, '')`.
 * Del primer par sale el id del link y del segundo el identificador del documento.
 */
const LINK_ID_PATTERN = /\{\s*'([^']+)'\s*:/;
const UUID_PATTERN = /'param_uuid'\s*:\s*'([^']+)'/;

/** Un fragmento que empieza en `<tr>` viene de la paginación, no de la búsqueda. */
const BARE_ROWS = /^\s*<tr[\s>]/i;

/**
 * Convierte el fragmento HTML de la tabla en registros.
 *
 * Acepta las dos formas en que el sitio devuelve resultados: la búsqueda manda
 * el DataTable completo, y la paginación manda solo los `<tr>`.
 *
 * Los `<tr>` sueltos hay que envolverlos en una tabla antes de parsearlos.
 * cheerio aplica las reglas de parsing de HTML5, que descartan una fila fuera
 * de contexto de tabla: sin el envoltorio el fragmento se parsea sin error y
 * devuelve cero filas, que es un fallo silencioso.
 */
export function parseDocumentRows(fragment: string): DocumentRecord[] {
  const html = BARE_ROWS.test(fragment)
    ? `<table><tbody>${fragment}</tbody></table>`
    : fragment;

  const $ = cheerio.load(html);
  const records: DocumentRecord[] = [];

  $('tr[data-ri]').each((_, element) => {
    const row = $(element);
    const cells = row.find('td');

    // Una fila sin todas las columnas es la fila de "sin resultados".
    if (cells.length <= COLUMN.resolucion) return;

    const cellText = (index: number): string => normalize($(cells[index]).text());
    const onclick = row.find('a[onclick]').first().attr('onclick') ?? '';

    records.push({
      numero: Number.parseInt(cellText(COLUMN.numero), 10) || 0,
      rowIndex: Number.parseInt(row.attr('data-ri') ?? '-1', 10),
      expediente: cellText(COLUMN.expediente),
      administrado: cellText(COLUMN.administrado),
      unidadFiscalizable: cellText(COLUMN.unidadFiscalizable),
      sector: cellText(COLUMN.sector),
      resolucion: cellText(COLUMN.resolucion),
      uuid: UUID_PATTERN.exec(onclick)?.[1] ?? null,
      downloadLinkId: LINK_ID_PATTERN.exec(onclick)?.[1] ?? null,
    });
  });

  return records;
}

/**
 * Limpia el texto de una celda sin perder información.
 *
 * Se colapsan los espacios dentro de cada línea, pero los saltos se conservan:
 * la columna "Administrado" trae varias empresas separadas por salto de línea
 * y unirlas con un espacio las volvería un solo nombre inventado.
 */
function normalize(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}
