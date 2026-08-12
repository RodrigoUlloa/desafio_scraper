/**
 * Logger mínimo con marca de tiempo y nivel.
 *
 * Una corrida completa son ~1750 documentos y varias horas: sin timestamps
 * es imposible saber dónde se quedó pegado o cuánto costó un backoff.
 * No se usa una librería porque esto es todo lo que hace falta.
 */

type Level = 'info' | 'warn' | 'error' | 'debug';

const COLORS: Record<Level, string> = {
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  debug: '\x1b[90m',
};
const RESET = '\x1b[0m';

/** `DEBUG=1 npm run scrape` activa las trazas finas. */
const debugEnabled = process.env.DEBUG === '1' || process.env.DEBUG === 'true';

function emit(level: Level, message: string): void {
  if (level === 'debug' && !debugEnabled) return;

  const time = new Date().toISOString().slice(11, 19);
  const tag = `${COLORS[level]}${level.toUpperCase().padEnd(5)}${RESET}`;
  const line = `${time} ${tag} ${message}`;

  if (level === 'error') console.error(line);
  else console.log(line);
}

export const logger = {
  info: (message: string) => emit('info', message),
  warn: (message: string) => emit('warn', message),
  error: (message: string) => emit('error', message),
  debug: (message: string) => emit('debug', message),
};
