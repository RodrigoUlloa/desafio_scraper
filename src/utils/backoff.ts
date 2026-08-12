import { HTTP_CONFIG } from '../config';

export interface BackoffOptions {
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
}

const DEFAULT_OPTIONS: BackoffOptions = {
  baseDelayMs: HTTP_CONFIG.baseDelayMs,
  maxDelayMs: HTTP_CONFIG.maxDelayMs,
  jitterRatio: HTTP_CONFIG.jitterRatio,
};

/**
 * Traduce la cabecera `Retry-After` a milisegundos.
 *
 * El RFC permite dos formatos: un número de segundos o una fecha HTTP.
 * Devuelve `null` si la cabecera falta o no se puede interpretar.
 */
export function parseRetryAfter(
  header: string | undefined,
  now: number = Date.now(),
): number | null {
  if (!header) return null;

  const seconds = Number(header.trim());
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }

  const date = Date.parse(header);
  if (Number.isFinite(date)) {
    return Math.max(0, date - now);
  }

  return null;
}

/**
 * Backoff exponencial con jitter.
 *
 * `attempt` empieza en 1, así que la progresión base es 1s, 2s, 4s, 8s...
 * hasta topar en `maxDelayMs`. El jitter agrega entre 0 % y `jitterRatio`
 * del retardo para desincronizar reintentos concurrentes.
 *
 * Si el servidor mandó `Retry-After`, ese valor manda: sabe mejor que
 * nosotros cuánto falta para que se libere la cuota. Igual se recorta a
 * `maxDelayMs` para que un `Retry-After` absurdo no cuelgue el proceso.
 *
 * @param random Inyectable para que los tests sean deterministas.
 */
export function computeBackoffDelay(
  attempt: number,
  retryAfterMs: number | null = null,
  options: Partial<BackoffOptions> = {},
  random: () => number = Math.random,
): number {
  const { baseDelayMs, maxDelayMs, jitterRatio } = { ...DEFAULT_OPTIONS, ...options };

  if (retryAfterMs !== null) {
    return Math.min(retryAfterMs, maxDelayMs);
  }

  const exponential = baseDelayMs * 2 ** (attempt - 1);
  const capped = Math.min(exponential, maxDelayMs);
  const jitter = capped * jitterRatio * random();

  return Math.round(Math.min(capped + jitter, maxDelayMs));
}

/** Pausa la ejecución. Es la única espera del scraper. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
