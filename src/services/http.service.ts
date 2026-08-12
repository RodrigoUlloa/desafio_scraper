import axios, { AxiosError, AxiosInstance, AxiosResponse } from 'axios';
import { Readable } from 'node:stream';

import {
  BASE_URL,
  HTTP_CONFIG,
  RETRYABLE_ERROR_CODES,
  RETRYABLE_STATUS_CODES,
  USER_AGENT,
} from '../config';
import { computeBackoffDelay, parseRetryAfter, sleep } from '../utils/backoff';
import { logger } from '../utils/logger';

export interface PostOptions {
  /** Marca la petición como AJAX parcial de JSF (`Faces-Request: partial/ajax`). */
  ajax?: boolean;
  /** `stream` para los PDFs; `text` (por defecto) para HTML y XML. */
  responseType?: 'text' | 'stream';
}

/**
 * Cliente HTTP con sesión, cortesía y reintentos.
 *
 * Concentra aquí tres preocupaciones que de otro modo se filtrarían a cada
 * llamada: mantener la cookie `JSESSIONID`, espaciar las peticiones y
 * reintentar con backoff exponencial ante 429 y errores transitorios.
 */
export class HttpService {
  private readonly client: AxiosInstance;
  /**
   * Cookies de la sesión.
   *
   * El sitio usa una sola cookie (`JSESSIONID`) sobre un único dominio, así
   * que un `Map` con dos interceptores resuelve el caso completo. Traer
   * `tough-cookie` + `axios-cookiejar-support` agregaría dos dependencias
   * para gestionar dominios, paths y expiraciones que aquí no existen.
   */
  private readonly cookies = new Map<string, string>();
  private lastRequestAt = 0;

  constructor() {
    this.client = axios.create({
      timeout: HTTP_CONFIG.timeoutMs,
      maxRedirects: 5,
      // El servidor responde 200 incluso cuando la vista JSF expiró, así que
      // el manejo de "respuesta inesperada" vive en la capa de negocio.
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'es-PE,es;q=0.9',
      },
      // Sin esto axios intenta parsear el HTML como JSON.
      responseType: 'text',
      transformResponse: [(data) => data],
    });

    this.client.interceptors.request.use((config) => {
      if (this.cookies.size > 0) {
        config.headers.set('Cookie', this.serializeCookies());
      }
      return config;
    });

    this.client.interceptors.response.use(
      (response) => {
        this.storeCookies(response);
        return response;
      },
      (error: AxiosError) => {
        if (error.response) this.storeCookies(error.response);
        return Promise.reject(error);
      },
    );
  }

  /** GET de la vista inicial. */
  async get(url: string = BASE_URL): Promise<AxiosResponse<string>> {
    return this.request<string>({ method: 'GET', url });
  }

  /** POST de formulario, que es como se navega cualquier cosa en JSF. */
  async postForm<T = string>(
    params: Record<string, string>,
    options: PostOptions = {},
    url: string = BASE_URL,
  ): Promise<AxiosResponse<T>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      // JSF valida el Referer para aceptar el postback.
      Referer: url,
    };

    if (options.ajax) {
      headers['Faces-Request'] = 'partial/ajax';
      headers['X-Requested-With'] = 'XMLHttpRequest';
      headers.Accept = 'application/xml, text/xml, */*; q=0.01';
    }

    return this.request<T>({
      method: 'POST',
      url,
      headers,
      data: new URLSearchParams(params).toString(),
      responseType: options.responseType ?? 'text',
    });
  }

  /**
   * Ejecuta una petición aplicando cortesía y reintentos.
   *
   * Reintenta ante 429 y otros códigos transitorios; ante cualquier otro
   * error propaga de inmediato, porque insistir en un 404 solo gasta tiempo.
   */
  private async request<T>(config: Parameters<AxiosInstance['request']>[0]): Promise<AxiosResponse<T>> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= HTTP_CONFIG.maxAttempts; attempt += 1) {
      await this.waitForPolitenessWindow();

      try {
        return (await this.client.request(config)) as AxiosResponse<T>;
      } catch (error) {
        lastError = error;

        const retryable = isRetryable(error);
        const isLastAttempt = attempt === HTTP_CONFIG.maxAttempts;

        if (!retryable || isLastAttempt) {
          throw normalizeError(error, attempt);
        }

        const status = (error as AxiosError).response?.status;
        const retryAfterMs = parseRetryAfter(
          (error as AxiosError).response?.headers?.['retry-after'] as string | undefined,
        );
        const delay = computeBackoffDelay(attempt, retryAfterMs);

        logger.warn(
          `${status ?? (error as NodeJS.ErrnoException).code ?? 'error'} en ${config.url} ` +
            `— intento ${attempt}/${HTTP_CONFIG.maxAttempts}, reintento en ${delay} ms` +
            (retryAfterMs !== null ? ' (Retry-After del servidor)' : ''),
        );

        // Un stream de error abierto mantiene viva la conexión.
        destroyStreamIfAny(error);
        await sleep(delay);
      }
    }

    throw normalizeError(lastError, HTTP_CONFIG.maxAttempts);
  }

  /** Garantiza una pausa mínima entre peticiones consecutivas. */
  private async waitForPolitenessWindow(): Promise<void> {
    const elapsed = Date.now() - this.lastRequestAt;
    const remaining = HTTP_CONFIG.politenessDelayMs - elapsed;

    if (this.lastRequestAt > 0 && remaining > 0) {
      await sleep(remaining);
    }
    this.lastRequestAt = Date.now();
  }

  private storeCookies(response: AxiosResponse): void {
    const setCookie = response.headers['set-cookie'];
    if (!setCookie) return;

    for (const raw of setCookie) {
      const [pair] = raw.split(';');
      const separator = pair.indexOf('=');
      if (separator === -1) continue;

      this.cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
    }
  }

  private serializeCookies(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

/** Un error merece reintento si es de red o si el estado es transitorio. */
export function isRetryable(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;

  if (error.response) {
    return RETRYABLE_STATUS_CODES.includes(error.response.status);
  }

  // Sin respuesta: timeout o fallo de red.
  return error.code === undefined || RETRYABLE_ERROR_CODES.includes(error.code);
}

/** Convierte el error de axios en algo legible en los logs y en `failed.json`. */
function normalizeError(error: unknown, attempts: number): Error {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const detail = status ? `HTTP ${status}` : (error.code ?? 'error de red');
    return new Error(`${detail} tras ${attempts} intento(s): ${error.message}`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

function destroyStreamIfAny(error: unknown): void {
  const data = axios.isAxiosError(error) ? error.response?.data : undefined;
  if (data instanceof Readable) data.destroy();
}
