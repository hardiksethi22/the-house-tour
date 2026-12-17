import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadHomelabConfig } from '../server/config.js';
import { createAppRuntime } from '../server/index.js';
import type { TelemetryService } from '../server/collectors.js';

let server: http.Server;
let telemetry: TelemetryService;
let port: number;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const [k, v] of Object.entries({
    CONFIG_PATH: path.resolve('config/config.example.yaml'),
    DEMO_MODE: 'true',
  })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const runtime = createAppRuntime(loadHomelabConfig(process.cwd()));
  telemetry = runtime.telemetry;
  server = http.createServer(runtime.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  telemetry.stop();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function get(
  urlPath: string,
  acceptEncoding?: string,
): Promise<{ res: http.IncomingMessage; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const headers = acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {};
    http
      .get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
      })
      .on('error', reject);
  });
}

/** Opens an SSE stream and resolves with the first complete event and the wire bytes it took. */
function firstEvent(
  urlPath: string,
  acceptEncoding?: string,
): Promise<{ res: http.IncomingMessage; event: string; wireBytes: number; ms: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const headers = acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {};
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      let wireBytes = 0;
      let text = '';
      res.on('data', (c: Buffer) => (wireBytes += c.length));
      const decoded = res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip()) : res;
      decoded.on('data', (c: Buffer) => {
        text += c.toString();
        const end = text.indexOf('\n\n');
        if (end !== -1 && text.startsWith('data: ')) {
          req.destroy();
          resolve({ res, event: text.slice(0, end), wireBytes, ms: Date.now() - started });
        }
      });
      decoded.on('error', () => {});
    });
    req.on('error', (err) => {
      if (!req.destroyed) reject(err);
    });
    setTimeout(() => {
      req.destroy();
      reject(new Error(`no SSE event from ${urlPath} within 5s`));
    }, 5000).unref();
  });
}

describe('API response compression', () => {
  it('gzips large JSON for clients that accept it and varies on Accept-Encoding', async () => {
    const plain = await get('/api/overview');
    expect(plain.res.headers['content-encoding']).toBeUndefined();
    const plainJson = JSON.parse(plain.body.toString()) as { hosts: Record<string, unknown> };
    expect(Object.keys(plainJson.hosts).length).toBeGreaterThan(0);

    const gz = await get('/api/overview', 'gzip, deflate, br');
    expect(gz.res.headers['content-encoding']).toBe('gzip');
    expect(gz.res.headers['content-type']).toContain('application/json');
    expect(gz.res.headers.vary).toMatch(/Accept-Encoding/i);
    const decoded = JSON.parse(zlib.gunzipSync(gz.body).toString()) as { hosts: Record<string, unknown> };
    expect(Object.keys(decoded.hosts)).toEqual(Object.keys(plainJson.hosts));
    expect(gz.body.length).toBeLessThan(plain.body.length / 3);
  });

  it('leaves small responses and gzip-refusing clients uncompressed', async () => {
    const health = await get('/api/health', 'gzip');
    expect(health.res.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(health.body.toString())).toMatchObject({ ok: true });

    const refused = await get('/api/overview', 'gzip;q=0, identity');
    expect(refused.res.headers['content-encoding']).toBeUndefined();
    expect(() => JSON.parse(refused.body.toString())).not.toThrow();
  });

  it('keeps JSON error bodies readable when compressed or not', async () => {
    const missing = await get('/api/not-a-route', 'gzip');
    expect(missing.res.statusCode).toBe(404);
    expect(JSON.parse(missing.body.toString())).toEqual({ error: 'Not found' });
  });
});

describe('event streams', () => {
  it('delivers each overview event immediately when gzip-compressed', async () => {
    const gz = await firstEvent('/api/stream', 'gzip, deflate, br');
    expect(gz.res.headers['content-type']).toBe('text/event-stream');
    expect(gz.res.headers['content-encoding']).toBe('gzip');
    expect(gz.res.headers['cache-control']).toContain('no-transform');
    expect(gz.res.headers['x-accel-buffering']).toBe('no');
    expect(gz.ms).toBeLessThan(3000);
    const payload = JSON.parse(gz.event.slice('data: '.length)) as { hosts: Record<string, unknown> };
    expect(Object.keys(payload.hosts).length).toBeGreaterThan(0);
    expect(gz.wireBytes).toBeLessThan(Buffer.byteLength(gz.event) / 3);
  });

  it('streams plain text to clients without gzip', async () => {
    const plain = await firstEvent('/api/stream');
    expect(plain.res.headers['content-encoding']).toBeUndefined();
    expect(() => JSON.parse(plain.event.slice('data: '.length))).not.toThrow();
  });

  it('compresses the Tailmesh stream without delaying the first snapshot', async () => {
    const gz = await firstEvent('/api/tailmesh/stream', 'gzip');
    expect(gz.res.headers['content-encoding']).toBe('gzip');
    expect(gz.ms).toBeLessThan(3000);
    expect(() => JSON.parse(gz.event.slice('data: '.length))).not.toThrow();
  });
});
