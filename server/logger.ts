/**
 * Minimal structured logger (no dependencies).
 *
 * - `LOG_LEVEL`: `debug` | `info` (default) | `warn` | `error`.
 * - `LOG_FORMAT`: `text` (default, `<ISO time> LEVEL message key=value`) or `json` (one object per line).
 * - `warn`/`error` go to stderr, `debug`/`info` to stdout.
 * - Error values in fields are serialized as `{ name, message }` (plus `stack` when LOG_LEVEL=debug).
 * - Logging never throws.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFormat = 'text' | 'json';
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  /** Fixed threshold. When omitted, LOG_LEVEL is read on every call so a `.env` loaded after import applies. */
  level?: LogLevel;
  /** Fixed format. When omitted, LOG_FORMAT is read on every call. */
  format?: LogFormat;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  now?: () => Date;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function parseLogLevel(raw: string | undefined): LogLevel {
  const value = raw?.trim().toLowerCase() ?? '';
  return Object.hasOwn(LEVEL_RANK, value) ? (value as LogLevel) : 'info';
}

export function parseLogFormat(raw: string | undefined): LogFormat {
  return raw?.trim().toLowerCase() === 'json' ? 'json' : 'text';
}

function serializeError(err: Error, withStack: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = { name: err.name, message: err.message };
  if (withStack && err.stack) out.stack = err.stack;
  return out;
}

function jsonReplacer(withStack: boolean): (key: string, value: unknown) => unknown {
  const seen = new WeakSet<object>();
  return (_key, value) => {
    if (value instanceof Error) return serializeError(value, withStack);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
    }
    return value;
  };
}

function formatTextValue(value: unknown, withStack: boolean): string {
  if (typeof value === 'string') {
    // Quote anything that could be mistaken for a separator or forge a new log line.
    return /^[^\s"=]+$/.test(value) ? value : JSON.stringify(value);
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, jsonReplacer(withStack)) ?? String(value);
  }
  return String(value);
}

function formatText(time: string, level: LogLevel, msg: string, fields: LogFields | undefined, withStack: boolean): string {
  let line = `${time} ${level.toUpperCase().padEnd(5)} ${msg}`;
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      line += ` ${key}=${formatTextValue(value, withStack)}`;
    }
  }
  return line;
}

function formatJson(time: string, level: LogLevel, msg: string, fields: LogFields | undefined, withStack: boolean): string {
  const entry: Record<string, unknown> = { time, level, msg };
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (Object.hasOwn(entry, key)) continue;
      // defineProperty so a `__proto__` field is stored as data, not as the prototype.
      Object.defineProperty(entry, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return JSON.stringify(entry, jsonReplacer(withStack));
}

const writeStdout = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const writeStderr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

export function createLogger(options: LoggerOptions = {}): Logger {
  const emit = (level: LogLevel, msg: string, fields?: LogFields): void => {
    const toStderr = level === 'warn' || level === 'error';
    const write = toStderr ? (options.stderr ?? writeStderr) : (options.stdout ?? writeStdout);
    try {
      const threshold = options.level ?? parseLogLevel(process.env.LOG_LEVEL);
      if (LEVEL_RANK[level] < LEVEL_RANK[threshold]) return;
      const format = options.format ?? parseLogFormat(process.env.LOG_FORMAT);
      const time = (options.now?.() ?? new Date()).toISOString();
      const withStack = threshold === 'debug';
      const text = String(msg);
      write(
        format === 'json'
          ? formatJson(time, level, text, fields, withStack)
          : formatText(time, level, text, fields, withStack),
      );
    } catch {
      // Unserializable fields or a broken clock/sink: fall back to the bare message, and give up quietly.
      try {
        write(`${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${String(msg)}`);
      } catch {
        // Logging must never take the process down.
      }
    }
  };
  return {
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
  };
}

export const logger: Logger = createLogger();
