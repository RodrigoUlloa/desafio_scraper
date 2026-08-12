import { describe, expect, it } from 'vitest';

import { computeBackoffDelay, parseRetryAfter } from '../src/utils/backoff';
import { isRetryable } from '../src/services/http.service';

/**
 * El manejo del 429 es el requisito central del desafío, así que la política
 * de reintentos se prueba de forma aislada y determinista: el generador
 * aleatorio se inyecta para que el jitter no vuelva los tests inestables.
 */

const noJitter = () => 0;
const fullJitter = () => 1;

describe('computeBackoffDelay', () => {
  it('duplica la espera en cada intento', () => {
    expect(computeBackoffDelay(1, null, {}, noJitter)).toBe(1_000);
    expect(computeBackoffDelay(2, null, {}, noJitter)).toBe(2_000);
    expect(computeBackoffDelay(3, null, {}, noJitter)).toBe(4_000);
    expect(computeBackoffDelay(4, null, {}, noJitter)).toBe(8_000);
  });

  it('nunca supera el techo configurado', () => {
    expect(computeBackoffDelay(20, null, {}, fullJitter)).toBe(60_000);
  });

  it('agrega jitter dentro de la proporción indicada', () => {
    // 1000 ms de base + 30 % de jitter con random() = 1.
    expect(computeBackoffDelay(1, null, {}, fullJitter)).toBe(1_300);
  });

  it('respeta Retry-After por encima del cálculo exponencial', () => {
    expect(computeBackoffDelay(1, 5_000, {}, noJitter)).toBe(5_000);
  });

  it('recorta un Retry-After desmedido al techo', () => {
    expect(computeBackoffDelay(1, 3_600_000, {}, noJitter)).toBe(60_000);
  });
});

describe('parseRetryAfter', () => {
  it('interpreta el formato en segundos', () => {
    expect(parseRetryAfter('30')).toBe(30_000);
  });

  it('interpreta el formato de fecha HTTP', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now)).toBe(10_000);
  });

  it('nunca devuelve una espera negativa si la fecha ya pasó', () => {
    const now = Date.parse('2026-01-01T00:01:00Z');
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:00 GMT', now)).toBe(0);
  });

  it('devuelve null cuando la cabecera falta o es basura', () => {
    expect(parseRetryAfter(undefined)).toBeNull();
    expect(parseRetryAfter('cuando quieras')).toBeNull();
  });
});

/** Simula un error de axios sin necesidad de levantar un servidor. */
function axiosErrorWith(extra: Record<string, unknown>): Error {
  return Object.assign(new Error('fallo simulado'), { isAxiosError: true }, extra);
}

describe('isRetryable', () => {
  it('reintenta ante 429', () => {
    expect(isRetryable(axiosErrorWith({ response: { status: 429 } }))).toBe(true);
  });

  it('reintenta ante errores 5xx transitorios', () => {
    expect(isRetryable(axiosErrorWith({ response: { status: 503 } }))).toBe(true);
  });

  it('no reintenta ante errores del cliente que no se arreglan esperando', () => {
    expect(isRetryable(axiosErrorWith({ response: { status: 404 } }))).toBe(false);
    expect(isRetryable(axiosErrorWith({ response: { status: 400 } }))).toBe(false);
  });

  it('reintenta ante cortes de red', () => {
    expect(isRetryable(axiosErrorWith({ code: 'ECONNRESET' }))).toBe(true);
    expect(isRetryable(axiosErrorWith({ code: 'ETIMEDOUT' }))).toBe(true);
  });

  it('ignora errores que no vienen de axios', () => {
    expect(isRetryable(new Error('error cualquiera'))).toBe(false);
  });
});
