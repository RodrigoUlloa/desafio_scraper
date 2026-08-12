import * as cheerio from 'cheerio';

/**
 * Utilidades de parsing genéricas de JSF/PrimeFaces.
 *
 * Nada aquí conoce a OEFA: son las piezas que necesita cualquier vista
 * construida con Mojarra + PrimeFaces.
 */

/**
 * El ViewState puede llegar de dos formas y hay que soportar ambas:
 * como input oculto en el HTML completo, o como `<update>` dentro de la
 * respuesta parcial AJAX. Cada respuesta trae uno nuevo y el siguiente
 * POST debe usarlo, o el servidor descarta la acción en silencio.
 */
const VIEW_STATE_IN_PARTIAL =
  /<update id="[^"]*javax\.faces\.ViewState[^"]*"><!\[CDATA\[([\s\S]*?)]]><\/update>/;
const VIEW_STATE_IN_HTML =
  /name="javax\.faces\.ViewState"[^>]*value="([^"]*)"/;

export function extractViewState(payload: string): string {
  const fromPartial = VIEW_STATE_IN_PARTIAL.exec(payload);
  if (fromPartial) return fromPartial[1];

  const fromHtml = VIEW_STATE_IN_HTML.exec(payload);
  if (fromHtml) return fromHtml[1];

  throw new Error(
    'No se encontró javax.faces.ViewState en la respuesta. ' +
      'La sesión pudo expirar o la vista del sitio cambió.',
  );
}

/**
 * Devuelve el contenido de un `<update id="...">` de una respuesta parcial.
 *
 * Se usa expresión regular en lugar de un parser XML porque el payload mezcla
 * XML con bloques CDATA que contienen HTML sin escapar. Un parser XML estricto
 * exige des-anidar el CDATA de todos modos, y CDATA no puede contener `]]>`,
 * así que el corte es inequívoco.
 */
export function extractPartialUpdate(xml: string, updateId: string): string | null {
  const pattern = new RegExp(
    `<update id="${escapeRegExp(updateId)}"><!\\[CDATA\\[([\\s\\S]*?)]]></update>`,
  );
  return pattern.exec(xml)?.[1] ?? null;
}

/**
 * Recoge todos los campos del formulario con sus valores actuales.
 *
 * JSF trata cada POST como el envío completo del formulario: un campo que no
 * viaja se interpreta como vacío. Por eso se leen del HTML en vez de
 * escribirse a mano, y así los ids autogenerados (`j_idt21`, `j_idt25`...)
 * dejan de ser constantes frágiles: si el sitio los renumera, se recogen igual.
 */
export function extractFormFields(html: string, formId: string): Record<string, string> {
  const $ = cheerio.load(html);
  const form = $(`form#${escapeCssId(formId)}`);

  if (form.length === 0) {
    throw new Error(`No se encontró el formulario "${formId}" en la respuesta.`);
  }

  const fields: Record<string, string> = {};

  form.find('input[name]').each((_, element) => {
    const input = $(element);
    const name = input.attr('name');
    const type = (input.attr('type') ?? 'text').toLowerCase();

    if (!name || name === 'javax.faces.ViewState') return;
    // Los botones solo viajan cuando son el origen de la acción, y eso lo
    // decide quien construye el postback.
    if (['submit', 'button', 'image', 'reset'].includes(type)) return;
    // Casillas y radios sin marcar no se envían.
    if (['checkbox', 'radio'].includes(type) && input.attr('checked') === undefined) return;

    fields[name] = input.attr('value') ?? '';
  });

  form.find('select[name]').each((_, element) => {
    const select = $(element);
    const name = select.attr('name');
    if (!name) return;

    const selected = select.find('option[selected]').first();
    // Sin opción marcada, el navegador envía la primera de la lista.
    const option = selected.length > 0 ? selected : select.find('option').first();
    fields[name] = option.attr('value') ?? '';
  });

  return fields;
}

/**
 * Lee el total de registros del widget DataTable.
 *
 * PrimeFaces serializa la configuración del componente en un script inline
 * (`PrimeFaces.cw("DataTable", ..., {paginator:{rowCount:1753,...}})`).
 * Es la única fuente del total: el paginador visible solo muestra la plantilla.
 */
export function extractRowCount(payload: string): number | null {
  const match = /rowCount:\s*(\d+)/.exec(payload);
  return match ? Number(match[1]) : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Los ids de JSF llevan `:`, que en un selector CSS hay que escapar. */
function escapeCssId(value: string): string {
  return value.replace(/:/g, '\\:');
}
