import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptsEncoding, isHashedAsset, precompressedAssets } from '../server/staticAssets.js';

function rawGet(
  port: number,
  urlPath: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on('error', reject);
  });
}

describe('acceptsEncoding', () => {
  it('honours tokens, case and q=0 refusals', () => {
    expect(acceptsEncoding('gzip, deflate, br', 'br')).toBe(true);
    expect(acceptsEncoding('GZIP', 'gzip')).toBe(true);
    expect(acceptsEncoding('br;q=0, gzip', 'br')).toBe(false);
    expect(acceptsEncoding('br;q=0.5', 'br')).toBe(true);
    expect(acceptsEncoding('brotli, xgzip', 'br')).toBe(false);
    expect(acceptsEncoding('brotli, xgzip', 'gzip')).toBe(false);
    expect(acceptsEncoding(undefined, 'gzip')).toBe(false);
  });
});

describe('precompressed static assets', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tht-static-'));
  const clientDist = path.join(root, 'client');
  const source = 'console.log("hello");\n'.repeat(200);
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    fs.mkdirSync(path.join(clientDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(clientDist, 'index.html'), '<!doctype html>');
    const asset = path.join(clientDist, 'assets', 'index-abc123.js');
    fs.writeFileSync(asset, source);
    fs.writeFileSync(`${asset}.br`, zlib.brotliCompressSync(source));
    fs.writeFileSync(`${asset}.gz`, zlib.gzipSync(source));
    fs.writeFileSync(path.join(clientDist, 'assets', 'plain-def456.css'), 'body{}');
    fs.writeFileSync(path.join(root, 'secret.txt'), 'outside the client root');

    const app = express();
    app.use(rateLimit({ windowMs: 60_000, limit: 1000 }));
    app.use(precompressedAssets(clientDist));
    app.use(express.static(clientDist));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('prefers brotli, falls back to gzip, and serves identity when neither is accepted', async () => {
    const br = await rawGet(port, '/assets/index-abc123.js', { 'accept-encoding': 'gzip, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(br.headers['cache-control']).toContain('immutable');
    expect(br.headers.vary).toContain('Accept-Encoding');
    expect(zlib.brotliDecompressSync(br.body).toString()).toBe(source);

    const gz = await rawGet(port, '/assets/index-abc123.js', { 'accept-encoding': 'br;q=0, gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(gz.body).toString()).toBe(source);

    const identity = await rawGet(port, '/assets/index-abc123.js', { 'accept-encoding': 'identity' });
    expect(identity.headers['content-encoding']).toBeUndefined();
    expect(identity.body.toString()).toBe(source);
  });

  it('only serves allowlisted build outputs and never resolves request paths itself', async () => {
    const noVariant = await rawGet(port, '/assets/plain-def456.css', { 'accept-encoding': 'br' });
    expect(noVariant.status).toBe(200);
    expect(noVariant.headers['content-encoding']).toBeUndefined();

    for (const probe of ['/assets/../secret.txt', '/assets/..%2Fsecret.txt', '/assets/%2e%2e/secret.txt']) {
      const res = await rawGet(port, probe, { 'accept-encoding': 'br, gzip' });
      expect(res.headers['content-encoding'], probe).toBeUndefined();
      expect(res.body.toString(), probe).not.toContain('outside the client root');
    }
  });

  it('classifies only files inside assets/ as immutable', () => {
    expect(isHashedAsset(clientDist, path.join(clientDist, 'assets', 'index-abc123.js'))).toBe(true);
    expect(isHashedAsset(clientDist, path.join(clientDist, 'index.html'))).toBe(false);
    expect(isHashedAsset(clientDist, path.join(`${clientDist}-other`, 'assets', 'x.js'))).toBe(false);
  });
});
