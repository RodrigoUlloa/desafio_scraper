import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DATATABLE_ID, FORM_ID, RESULTS_CONTAINER_ID } from '../src/config';
import {
  extractFormFields,
  extractPartialUpdate,
  extractRowCount,
  extractViewState,
} from '../src/parsers/jsf.parser';
import { parseDocumentRows } from '../src/parsers/oefa.parser';
import {
  buildPdfFilename,
  parseContentDispositionFilename,
  sanitizeSegment,
} from '../src/utils/filename';
import type { DocumentRecord } from '../src/types';

/**
 * Los fixtures son respuestas reales capturadas del sitio, no HTML inventado.
 * Así los tests fallan si OEFA cambia la vista, que es exactamente la señal
 * que interesa, y corren sin tocar la red.
 */
const fixture = (name: string): string =>
  readFileSync(join(process.cwd(), 'tests', 'fixtures', name), 'utf-8');

const initialPage = fixture('initial-page.html');
const searchResponse = fixture('search-response.xml');
/** Respuesta de paginar a la segunda página: llega como `<tr>` sueltos. */
const pageResponse = fixture('page-response.xml');

describe('extractViewState', () => {
  it('lo encuentra en el input oculto del HTML completo', () => {
    expect(extractViewState(initialPage)).toMatch(/^[A-Za-z0-9+/=]+$/);
  });

  it('lo encuentra en el bloque <update> de una respuesta parcial', () => {
    expect(extractViewState(searchResponse).length).toBeGreaterThan(20);
  });

  it('avisa en lugar de devolver vacío cuando no está', () => {
    expect(() => extractViewState('<html></html>')).toThrow(/ViewState/);
  });

  it('encadena un ViewState distinto en cada respuesta', () => {
    expect(extractViewState(initialPage)).not.toBe(extractViewState(searchResponse));
  });
});

describe('extractFormFields', () => {
  const fields = extractFormFields(initialPage, FORM_ID);

  it('recoge los campos de texto y el select de sector', () => {
    expect(fields).toHaveProperty(`${FORM_ID}:txtNroexp`, '');
    expect(fields).toHaveProperty(`${FORM_ID}:idsector`, '');
  });

  it('incluye el campo marcador que JSF usa para identificar el formulario', () => {
    expect(fields).toHaveProperty(FORM_ID, FORM_ID);
  });

  it('deja fuera el ViewState, que se gestiona aparte', () => {
    expect(fields).not.toHaveProperty('javax.faces.ViewState');
  });

  it('falla de forma explícita si el formulario ya no existe', () => {
    expect(() => extractFormFields('<html></html>', FORM_ID)).toThrow(/formulario/);
  });
});

describe('extractRowCount', () => {
  it('lee el total declarado por el paginador tras buscar', () => {
    expect(extractRowCount(searchResponse)).toBe(1753);
  });

  it('devuelve 0 en la vista inicial, que llega sin resultados', () => {
    expect(extractRowCount(initialPage)).toBe(0);
  });
});

describe('parseDocumentRows', () => {
  const fragment = extractPartialUpdate(searchResponse, RESULTS_CONTAINER_ID);
  const records = parseDocumentRows(fragment ?? '');

  it('extrae el bloque de resultados de la respuesta parcial', () => {
    expect(fragment).not.toBeNull();
  });

  it('devuelve las 10 filas de la primera página', () => {
    expect(records).toHaveLength(10);
  });

  it('mapea cada columna a su campo', () => {
    expect(records[0]).toMatchObject({
      numero: 1,
      rowIndex: 0,
      expediente: '891-08-PRODUCE/DIGSECOVI-Dsvs',
      unidadFiscalizable: 'Planta Playa Lado Norte Puerto Malabrigo',
      sector: 'Pesquería',
      resolucion: '264-2012-OEFA/TFA',
    });
  });

  it('conserva los administrados múltiples en líneas separadas', () => {
    expect(records[0].administrado.split('\n')).toEqual([
      'Corporación del Mar S.A.',
      'Austral Group S.A.A.',
    ]);
  });

  it('extrae el uuid y el id del enlace de descarga del onclick', () => {
    expect(records[0].uuid).toBe('153a6d2a-cbed-40ef-b8ef-cd2272b19867');
    expect(records[0].downloadLinkId).toBe(`${FORM_ID}:dt:0:j_idt63`);
  });

  it('numera las filas de forma correlativa', () => {
    expect(records.map((row) => row.numero)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('no revienta con un fragmento sin filas', () => {
    expect(parseDocumentRows('<table><tbody></tbody></table>')).toEqual([]);
  });
});

/**
 * La paginación no devuelve una tabla, devuelve `<tr>` sueltos. Las reglas de
 * parsing de HTML5 descartan una fila fuera de contexto de tabla, así que sin
 * envolverla el parser devolvía cero filas sin lanzar ningún error.
 */
describe('parseDocumentRows con el fragmento de paginación', () => {
  const fragment = extractPartialUpdate(pageResponse, DATATABLE_ID);
  const records = parseDocumentRows(fragment ?? '');

  it('el fragmento son filas sueltas, no una tabla', () => {
    expect(fragment?.trimStart().startsWith('<tr')).toBe(true);
  });

  it('devuelve las 10 filas de la segunda página', () => {
    expect(records).toHaveLength(10);
  });

  it('conserva el índice absoluto de fila, que es el que usa el enlace', () => {
    expect(records[0].rowIndex).toBe(10);
    expect(records[0].numero).toBe(11);
    expect(records[0].downloadLinkId).toBe(`${FORM_ID}:dt:10:j_idt63`);
  });

  it('extrae los datos del documento', () => {
    expect(records[0]).toMatchObject({
      expediente: '657-2011-PRODUCE/DIGSECOVI-Dsvs',
      administrado: 'Instituto Tecnológico de la Producción',
      resolucion: '236-2013-OEFA/TFA',
    });
  });
});

describe('nombres de archivo', () => {
  it('neutraliza las barras que traen los expedientes', () => {
    expect(sanitizeSegment('891-08-PRODUCE/DIGSECOVI-Dsvs')).toBe(
      '891-08-PRODUCE-DIGSECOVI-Dsvs',
    );
  });

  it('colapsa los espacios y recorta los extremos', () => {
    expect(sanitizeSegment('  Res   007-2016  ')).toBe('Res 007-2016');
  });

  it('conserva acentos y el símbolo de grado', () => {
    expect(sanitizeSegment('Resolución N° 128-2018')).toBe('Resolución N° 128-2018');
  });

  it('devuelve vacío cuando no queda nada utilizable', () => {
    expect(sanitizeSegment('///')).toBe('');
  });

  it('nombra el PDF con el administrado y la resolución', () => {
    const record = {
      numero: 42,
      administrado: 'Pesquera Diamante S.A.',
      resolucion: '236-2013-OEFA/TFA',
    } as DocumentRecord;

    expect(buildPdfFilename(record)).toBe(
      '0042 - Pesquera Diamante S.A. - Resolución 236-2013-OEFA-TFA.pdf',
    );
  });

  it('marca "y otros" cuando el expediente tiene varios administrados', () => {
    const record = {
      numero: 1,
      administrado: 'Corporación del Mar S.A.\nAustral Group S.A.A.',
      resolucion: '264-2012-OEFA/TFA',
    } as DocumentRecord;

    expect(buildPdfFilename(record)).toBe(
      '0001 - Corporación del Mar S.A. y otros - Resolución 264-2012-OEFA-TFA.pdf',
    );
  });

  it('recorta las razones sociales largas sin partir palabras', () => {
    const record = {
      numero: 7,
      administrado:
        'Compañía Minera Antamina Sociedad Anónima Cerrada de Responsabilidad Limitada',
      resolucion: '019-2015-OEFA/TFA',
    } as DocumentRecord;

    // El corte cae en el último espacio antes del tope, nunca a media palabra.
    expect(buildPdfFilename(record)).toBe(
      '0007 - Compañía Minera Antamina Sociedad Anónima Cerrada de - Resolución 019-2015-OEFA-TFA.pdf',
    );
  });

  it('omite el segmento del administrado si no hay dato', () => {
    const record = {
      numero: 3,
      administrado: '',
      resolucion: '007-2016-OEFA/TFA',
    } as DocumentRecord;

    expect(buildPdfFilename(record)).toBe('0003 - Resolución 007-2016-OEFA-TFA.pdf');
  });

  it('mantiene un nombre válido aunque falte la resolución', () => {
    const record = {
      numero: 9,
      administrado: 'Minera Yanacocha S.R.L.',
      resolucion: '',
    } as DocumentRecord;

    expect(buildPdfFilename(record)).toBe(
      '0009 - Minera Yanacocha S.R.L. - sin resolución.pdf',
    );
  });

  it('lee el nombre original del Content-Disposition', () => {
    expect(
      parseContentDispositionFilename('attachment;filename="RTFA N° 264-2012.pdf"'),
    ).toBe('RTFA N° 264-2012.pdf');
  });

  it('prioriza el formato extendido del RFC 5987', () => {
    expect(
      parseContentDispositionFilename(
        "attachment; filename=\"fallback.pdf\"; filename*=UTF-8''Resoluci%C3%B3n.pdf",
      ),
    ).toBe('Resolución.pdf');
  });

  it('devuelve null cuando la cabecera no viene', () => {
    expect(parseContentDispositionFilename(undefined)).toBeNull();
  });
});
