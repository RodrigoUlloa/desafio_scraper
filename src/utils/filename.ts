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
/** Tope para el nombre de la empresa, que a veces trae la razón social entera. */
const MAX_ADMINISTRADO_LENGTH = 55;

/**
 * Convierte texto libre en un fragmento seguro de nombre de archivo.
 *
 * Sin esta limpieza, un expediente como `891-08-PRODUCE/DIGSECOVI-Dsvs` haría
 * que `fs` intentara escribir dentro de un subdirectorio inexistente.
 *
 * Devuelve cadena vacía cuando no queda nada utilizable, para que quien llama
 * decida si omite el segmento o pone un texto de relleno.
 */
export function sanitizeSegment(value: string): string {
  const cleaned = value
    .replace(DISALLOWED_CHARS, '-')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .trim()
    // Se limpian los puntos y guiones iniciales (un archivo que empieza por
    // punto queda oculto) y los guiones finales. El punto final sí se conserva:
    // es parte de abreviaturas como "S.A." o "S.R.L." y el segmento nunca
    // queda al final del nombre, que siempre cierra con la resolución.
    .replace(/^[-.]+/, '')
    .replace(/-+$/, '')
    .trim();

  const truncated = cleaned.slice(0, MAX_SEGMENT_LENGTH).trim();

  if (!truncated || RESERVED_NAMES.test(truncated)) return '';
  return truncated;
}

/**
 * Recorta sin partir palabras a la mitad.
 *
 * Un corte seco dejaría nombres como "Compañía Minera Antamin"; cortando por
 * el último espacio queda "Compañía Minera…", que se lee mejor.
 */
function shorten(value: string, limit: number): string {
  if (value.length <= limit) return value;

  const cut = value.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');

  return (lastSpace > limit / 2 ? cut.slice(0, lastSpace) : cut).trim();
}

/**
 * Toma la empresa principal del registro.
 *
 * La columna "Administrado" trae una empresa por línea cuando el expediente
 * involucra a varias. Poner todas haría el nombre ilegible, así que se usa la
 * primera y se marca que hay más; el listado completo queda en `documents.json`.
 */
function primaryAdministrado(value: string): string {
  const empresas = value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (empresas.length === 0) return '';

  const principal = shorten(empresas[0], MAX_ADMINISTRADO_LENGTH);
  return empresas.length > 1 ? `${principal} y otros` : principal;
}

/**
 * Construye el nombre con el que se guarda el PDF.
 *
 * Formato: `0042 - Pesquera Diamante S.A. - Resolución 236-2013-OEFA-TFA.pdf`
 *
 * Se busca que el archivo se reconozca sin abrirlo ni consultar el catálogo:
 * quién es el administrado y qué resolución es. El número de expediente se
 * omite del nombre porque es un código interno que no aporta a la lectura;
 * queda en `documents.json` junto al resto de los campos.
 *
 * El correlativo va delante para que el directorio se ordene igual que la
 * tabla del sitio, lo que facilita auditar qué falta, y además garantiza que
 * dos registros distintos nunca colisionen en el mismo archivo.
 *
 * No se usa el nombre que manda el servidor en `Content-Disposition` porque no
 * es único: hay resoluciones distintas que llegan con nombres genéricos y se
 * pisarían entre ellas.
 */
export function buildPdfFilename(record: DocumentRecord): string {
  const numero = String(record.numero).padStart(4, '0');
  const administrado = sanitizeSegment(primaryAdministrado(record.administrado));
  const resolucion = sanitizeSegment(record.resolucion);

  const partes = [numero];
  if (administrado) partes.push(administrado);
  partes.push(resolucion ? `Resolución ${resolucion}` : 'sin resolución');

  return `${partes.join(' - ')}.pdf`;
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
