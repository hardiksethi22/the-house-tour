import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, logger, parseLogFormat, parseLogLevel, type LoggerOptions } from '../server/logger.js';

const FIXED_NOW = new Date('2026-12-17T12:00:00.000Z');

function capture(options: LoggerOptions = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const log = createLogger({
    now: () => FIXED_NOW,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    ...options,
  });
  return { log, out, err };
}

const ENV_KEYS = ['LOG_LEVEL', 'LOG_FORMAT'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.restoreAllMocks();
});

describe('logger configuration parsing', () => {
  it('defaults to info/text and ignores unknown values', () => {
    expect(parseLogLevel(undefined)).toBe('info');
    expect(parseLogLevel('verbose')).toBe('info');
    expect(parseLogLevel('toString')).toBe('info');
    expect(parseLogLevel(' WARN ')).toBe('warn');
    expect(parseLogFormat(undefined)).toBe('text');
    expect(parseLogFormat('yaml')).toBe('text');
    expect(parseLogFormat('JSON')).toBe('json');
  });
});

describe('level threshold', () => {
  it('drops messages below the configured level', () => {
    const { log, out, err } = capture({ level: 'warn' });
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(out).toEqual([]);
    expect(err).toHaveLength(2);
    expect(err[0]).toContain('WARN  w');
    expect(err[1]).toContain('ERROR e');
  });

  it('defaults to info, so debug is suppressed', () => {
    delete process.env.LOG_LEVEL;
    const { log, out } = capture();
    log.debug('hidden');
    log.info('shown');
    expect(out).toEqual(['2026-12-17T12:00:00.000Z INFO  shown']);
  });

  it('reads LOG_LEVEL at call time', () => {
    const { log, out } = capture();
    process.env.LOG_LEVEL = 'error';
    log.info('suppressed');
    process.env.LOG_LEVEL = 'debug';
    log.debug('now visible');
    expect(out).toEqual(['2026-12-17T12:00:00.000Z DEBUG now visible']);
  });
});

describe('text format', () => {
  it('renders `<time> LEVEL message key=value` on one line', () => {
    const { log, out } = capture({ format: 'text' });
    log.info('listening', { port: 3000, demo: false, host: '127.0.0.1', note: null, skipped: undefined });
    expect(out).toEqual(['2026-12-17T12:00:00.000Z INFO  listening port=3000 demo=false host=127.0.0.1 note=null']);
  });

  it('quotes field values that contain spaces, quotes, `=` or newlines', () => {
    const { log, out } = capture({ format: 'text' });
    log.info('m', { a: 'two words', b: 'x=y', c: 'line\nforged', d: '', e: { nested: [1, 2] } });
    expect(out[0]).toBe(
      '2026-12-17T12:00:00.000Z INFO  m a="two words" b="x=y" c="line\\nforged" d="" e={"nested":[1,2]}',
    );
  });

  it('keeps multi-line messages intact for operator-facing startup errors', () => {
    const { log, err } = capture({ format: 'text' });
    log.error('Invalid configuration:\n  - services.0.url: bad');
    expect(err[0]).toBe('2026-12-17T12:00:00.000Z ERROR Invalid configuration:\n  - services.0.url: bad');
  });
});

describe('json format', () => {
  it('emits one JSON object per line with time, level, msg and fields', () => {
    const { log, out, err } = capture({ format: 'json' });
    log.info('hello', { port: 3000, tags: ['a'] });
    log.warn('careful');
    expect(out).toHaveLength(1);
    expect(out[0]).not.toContain('\n');
    expect(JSON.parse(out[0])).toEqual({
      time: '2026-12-17T12:00:00.000Z',
      level: 'info',
      msg: 'hello',
      port: 3000,
      tags: ['a'],
    });
    expect(JSON.parse(err[0])).toEqual({ time: '2026-12-17T12:00:00.000Z', level: 'warn', msg: 'careful' });
  });

  it('escapes newlines in messages and does not let fields override reserved keys', () => {
    const { log, out } = capture({ format: 'json' });
    log.info('a\nb', { msg: 'spoofed', level: 'error', time: 'never', extra: 1 });
    expect(out[0].split('\n')).toHaveLength(1);
    expect(JSON.parse(out[0])).toEqual({ time: '2026-12-17T12:00:00.000Z', level: 'info', msg: 'a\nb', extra: 1 });
  });

  it('honours LOG_FORMAT=json from the environment', () => {
    process.env.LOG_FORMAT = 'json';
    const { log, out } = capture();
    log.info('env');
    expect(JSON.parse(out[0])).toMatchObject({ level: 'info', msg: 'env' });
  });
});

describe('error serialization', () => {
  it('serializes Error values as {name,message} without a stack by default', () => {
    const { log, err } = capture({ format: 'json', level: 'info' });
    log.error('failed', { err: new TypeError('boom') });
    expect(JSON.parse(err[0]).err).toEqual({ name: 'TypeError', message: 'boom' });
  });

  it('serializes nested errors and includes the stack only at debug level', () => {
    const { log, err } = capture({ format: 'json', level: 'debug' });
    log.error('failed', { context: { cause: new Error('inner') } });
    const parsed = JSON.parse(err[0]);
    expect(parsed.context.cause).toMatchObject({ name: 'Error', message: 'inner' });
    expect(parsed.context.cause.stack).toContain('Error: inner');
  });

  it('renders errors as compact JSON in text format', () => {
    const { log, err } = capture({ format: 'text', level: 'info' });
    log.warn('failed', { err: new RangeError('out of range') });
    expect(err[0]).toBe('2026-12-17T12:00:00.000Z WARN  failed err={"name":"RangeError","message":"out of range"}');
  });
});

describe('stream routing', () => {
  it('sends debug/info to stdout and warn/error to stderr by default', () => {
    process.env.LOG_LEVEL = 'debug';
    delete process.env.LOG_FORMAT;
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    const outLines = stdout.mock.calls.map((c) => String(c[0]));
    const errLines = stderr.mock.calls.map((c) => String(c[0]));
    expect(outLines).toHaveLength(2);
    expect(outLines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\S+Z DEBUG d\n$/);
    expect(outLines[1]).toMatch(/ INFO {2}i\n$/);
    expect(errLines).toHaveLength(2);
    expect(errLines[0]).toMatch(/ WARN {2}w\n$/);
    expect(errLines[1]).toMatch(/ ERROR e\n$/);
  });
});

describe('never throws', () => {
  it('survives circular references, bigint and throwing getters', () => {
    const { log, out } = capture({ format: 'json' });
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    expect(() => log.info('circular', { circular, big: 10n })).not.toThrow();
    expect(JSON.parse(out[0])).toMatchObject({ circular: { name: 'loop', self: '[Circular]' }, big: '10' });

    const hostile = {
      get boom(): string {
        throw new Error('getter exploded');
      },
    };
    expect(() => log.info('hostile', { hostile })).not.toThrow();
    expect(out[1]).toContain('INFO  hostile');
  });

  it('swallows sink and clock failures', () => {
    const throwingSink = createLogger({
      level: 'debug',
      stdout: () => {
        throw new Error('EPIPE');
      },
      stderr: () => {
        throw new Error('EPIPE');
      },
    });
    expect(() => throwingSink.info('x')).not.toThrow();
    expect(() => throwingSink.error('x')).not.toThrow();

    const lines: string[] = [];
    const badClock = createLogger({ level: 'info', now: () => new Date(Number.NaN), stdout: (l) => lines.push(l) });
    expect(() => badClock.info('still logged')).not.toThrow();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('INFO  still logged');
  });
});
