import type { DocumentRecord } from '../types';

/**
 * Caracteres admitidos en un nombre de archivo.
 *
 * Se usa lista blanca en vez de lista negra: los datos vienen del HTML del
 * sitio y traen barras, saltos de línea y espacios dobles, así que enumerar lo
 * permitido es más seguro que perseguir lo prohibido. Se conservan letras
 * acentuadas, espacios, guiones y el símbolo de grado porque aparecen en los
 * números de resolución reales ("RTFA N° 264-2012").
 */
const DISALLOWED_CHARS = /[^\p{L}\p{N} .,()°#-]/gu;
/** Nombres reservados por Windows que no pueden usarse como archivo. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const MAX_SEGMENT_LENGTH = 80;

/**
 * Convierte texto libre en un fragmento seguro de nombre de archivo.
 *
 * Sin esta limpieza, un expediente como `891-08-PRODUCE/DIGSECOVI-Dsvs` haría
 * que `fs` intentara escribir dentro de un subdirectorio inexistente.
 */
export function sanitizeSegment(value: string): string {
  const cleaned = value
    .replace(DISALLOWED_CHARS, '-')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .trim()
    .replace(/^[-.]+|[-.]+$/g, '')
    .trim();

  const truncated = cleaned.slice(0, MAX_SEGMENT_LENGTH).trim();

  if (!truncated || RESERVED_NAMES.test(truncated)) return 'sin-dato';
  return truncated;
}

/**
 * Construye el nombre con el que se guarda el PDF.
 *
 * Formato: `0042 - 236-2013-OEFA-TFA - 657-2011-PRODUCE-DIGSECOVI-Dsvs.pdf`
 *
 * Se prefiere este nombre al que manda el servidor en `Content-Disposition`
 * por dos razones. Primera, el del servidor no es único: hay resoluciones
 * distintas que llegan con nombres genéricos y se pisarían entre ellas.
 * Segunda, anteponer el correlativo hace que el listado del directorio quede
 * en el mismo orden que la tabla del sitio, lo que facilita auditar qué falta.
 */
export function buildPdfFilename(record: DocumentRecord): string {
  const numero = String(record.numero).padStart(4, '0');
  const resolucion = sanitizeSegment(record.resolucion || 'sin resolucion');
  const expediente = sanitizeSegment(record.expediente || 'sin expediente');

  return `${numero} - ${resolucion} - ${expediente}.pdf`;
}

/**
 * Extrae el nombre original desde `Content-Disposition`.
 *
 * Se guarda como metadato en `documents.json`, no como nombre en disco: es el
 * título con el que OEFA publica el archivo y sirve para rastrear el documento
 * en el sitio si alguien lo necesita.
 */
export function parseContentDispositionFilename(
  header: string | undefined,
): string | null {
  if (!header) return null;

  // `filename*=UTF-8''...` tiene prioridad sobre `filename="..."` por RFC 5987.
  const extended = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      return extended[1].trim();
    }
  }

  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain ? plain[1].trim() : null;
}
