import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, HomelabConfig } from '../shared/types.js';
import {
  clearAppIconCache,
  detectImageMimeType,
  extractIconCandidates,
  fetchAppIcon,
  MAX_ICON_BYTES,
} from '../server/appIcons.js';
import { createAppRuntime } from '../server/index.js';

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const ICO_VALID = Buffer.from('0000010001001010000001002000010000001600000000', 'hex');
const SVG_SAMPLE = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>', 'utf8');

function httpGet(port: number, urlPath: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on('error', reject);
  });
}

describe('detectImageMimeType', () => {
  it('detects PNG, JPEG, GIF, WebP, ICO, and SVG by magic bytes', () => {
    expect(detectImageMimeType(PNG_1X1)).toBe('image/png');
    expect(detectImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBe('image/jpeg');
    expect(detectImageMimeType(Buffer.from('GIF89a\x01\x00\x01\x00', 'binary'))).toBe('image/gif');
    expect(detectImageMimeType(Buffer.from('RIFF\x10\x00\x00\x00WEBPxxxx', 'binary'))).toBe('image/webp');
    expect(detectImageMimeType(ICO_VALID)).toBe('image/x-icon');
    expect(detectImageMimeType(SVG_SAMPLE)).toBe('image/svg+xml');
    expect(detectImageMimeType(Buffer.from('\uFEFF<?xml version="1.0"?><!-- icon --><svg viewBox="0 0 1 1"></svg>'))).toBe('image/svg+xml');
  });

  it('rejects empty, plain-text, HTML, and malformed ICO payloads', () => {
    expect(detectImageMimeType(Buffer.alloc(0))).toBeNull();
    expect(detectImageMimeType(Buffer.from('favicon disabled'))).toBeNull();
    expect(detectImageMimeType(Buffer.from('<!doctype html><html><svg></svg></html>'))).toBeNull();
    expect(detectImageMimeType(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x00, 0x00]))).toBeNull();
  });
});

describe('extractIconCandidates', () => {
  it('ranks SVG, apple-touch-icon, and larger PNG icons ahead of fallback favicons and ignores cross-host links', () => {
    const html = `
      <link rel="icon" href="/small.ico">
      <link rel="mask-icon" href="/mask.svg" color="#000">
      <link rel="icon" href="https://evil.example/track.png">
      <link rel="icon" type="image/png" sizes="32x32" href="/icon-32.png?v=1&amp;a=2">
      <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
      <link rel="apple-touch-icon" href="/apple.png">
      <link rel="icon" type="image/svg+xml" href="/brand.svg">
    `;
    const candidates = extractIconCandidates(html, 'http://127.0.0.1:8080/app/');
    expect(candidates.slice(0, 5)).toEqual([
      'http://127.0.0.1:8080/brand.svg',
      'http://127.0.0.1:8080/apple.png',
      'http://127.0.0.1:8080/icon-192.png',
      'http://127.0.0.1:8080/icon-32.png?v=1&a=2',
      'http://127.0.0.1:8080/small.ico',
    ]);
    expect(candidates).not.toContain('http://127.0.0.1:8080/mask.svg');
    expect(candidates.some((c) => c.includes('evil.example'))).toBe(false);
    expect(candidates).toContain('http://127.0.0.1:8080/favicon.ico');
  });

  it('preserves inline data:image/svg+xml URIs ahead of network fallbacks', () => {
    const dataUri = `data:image/svg+xml,${encodeURIComponent(SVG_SAMPLE.toString('utf8'))}`;
    const candidates = extractIconCandidates(`<link rel="icon" href="${dataUri}">`, 'http://127.0.0.1:9000/');
    expect(candidates[0]).toBe(dataUri);
  });
});

describe('live app icon fetching and endpoint', () => {
  let upstream: http.Server;
  let upstreamPort = 0;
  let appServer: http.Server;
  let appPort = 0;
  let hits = new Map<string, number>();

  const makeConfig = (demoMode: boolean): HomelabConfig => ({
    brand: { name: 'Test', subtitle: 'Sub', defaultBackdrop: 'graphite', showMascots: false },
    demoMode,
    servers: [],
    apps: [
      {
        id: 'png-app',
        name: 'PNG App',
        description: 'Redirects to login and serves PNG icon',
        category: 'observability',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/png-app/`,
        icon: 'box',
        accent: 'sky',
      },
      {
        id: 'ico-no-ctype',
        name: 'ICO App',
        description: 'Serves ICO with no Content-Type header',
        category: 'photos',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/ico-app/`,
        icon: 'camera',
        accent: 'rose',
      },
      {
        id: 'inline-svg',
        name: 'Inline SVG App',
        description: 'Uses inline data URI icon',
        category: 'network',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/inline-svg/`,
        icon: 'globe',
        accent: 'mint',
      },
      {
        id: 'plain-text-icon',
        name: 'Text Icon App',
        description: 'Returns text/plain on /favicon.ico',
        category: 'network',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/text-app/`,
        icon: 'shield',
        accent: 'amber',
      },
      {
        id: 'oversized-icon',
        name: 'Oversized App',
        description: 'Returns icon larger than 256 KB',
        category: 'media',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/big-app/`,
        icon: 'film',
        accent: 'lavender',
      },
    ],
    flows: [],
    integrations: {},
  });

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      const reqPath = req.url ?? '/';
      hits.set(reqPath, (hits.get(reqPath) ?? 0) + 1);

      if (reqPath === '/png-app/') {
        res.writeHead(302, { Location: '/png-app/login' });
        res.end();
        return;
      }
      if (reqPath === '/png-app/login') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><link rel="apple-touch-icon" href="/assets/app.png"></head></html>');
        return;
      }
      if (reqPath === '/assets/app.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG_1X1);
        return;
      }
      if (reqPath === '/ico-app/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><link rel="icon" href="/ico-app/fav.ico"></head></html>');
        return;
      }
      if (reqPath === '/ico-app/fav.ico') {
        // Deliberately omit Content-Type (matches Immich behavior).
        res.writeHead(200);
        res.end(ICO_VALID);
        return;
      }
      if (reqPath === '/inline-svg/') {
        const uri = `data:image/svg+xml,${encodeURIComponent(SVG_SAMPLE.toString('utf8'))}`;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><head><link rel="icon" type="image/svg+xml" href="${uri}"></head></html>`);
        return;
      }
      if (reqPath === '/big-app/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><link rel="icon" href="/big.png"></head></html>');
        return;
      }
      if (reqPath === '/big.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.concat([PNG_1X1, Buffer.alloc(MAX_ICON_BYTES + 1024)]));
        return;
      }
      if (reqPath === '/cross-redirect/') {
        res.writeHead(302, { Location: 'http://example.invalid/icon.png' });
        res.end();
        return;
      }
      if (reqPath === '/favicon.ico') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('no favicon here!');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    upstream.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => upstream.once('listening', () => resolve()));
    upstreamPort = (upstream.address() as AddressInfo).port;

    const runtime = createAppRuntime({ config: makeConfig(false), configPath: 'test', usingExampleFallback: false });
    appServer = runtime.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => appServer.once('listening', () => resolve()));
    appPort = (appServer.address() as AddressInfo).port;
  });

  beforeEach(() => {
    clearAppIconCache();
    hits = new Map();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  it('serves live icons with canonical headers and caches repeated requests', async () => {
    const first = await httpGet(appPort, '/api/apps/png-app/icon');
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('image/png');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(first.headers['cache-control']).toBe('public, max-age=3600');
    expect(first.body.equals(PNG_1X1)).toBe(true);

    const second = await httpGet(appPort, '/api/apps/png-app/icon');
    expect(second.status).toBe(200);
    expect(hits.get('/assets/app.png')).toBe(1);
  });

  it('sniffs ICO bytes when Content-Type is omitted and supports inline data:image/svg+xml URIs', async () => {
    const ico = await httpGet(appPort, '/api/apps/ico-no-ctype/icon');
    expect(ico.status).toBe(200);
    expect(ico.headers['content-type']).toBe('image/x-icon');
    expect(ico.body.equals(ICO_VALID)).toBe(true);

    const svg = await httpGet(appPort, '/api/apps/inline-svg/icon');
    expect(svg.status).toBe(200);
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.body.toString('utf8')).toContain('<svg');
  });

  it('rejects plain-text favicons, oversized icons, unknown appIds, and demo mode requests', async () => {
    const plain = await httpGet(appPort, '/api/apps/plain-text-icon/icon');
    expect(plain.status).toBe(404);
    expect(plain.headers['cache-control']).toBe('public, max-age=300');

    const big = await httpGet(appPort, '/api/apps/oversized-icon/icon');
    expect(big.status).toBe(404);

    const unknown = await httpGet(appPort, '/api/apps/does-not-exist/icon');
    expect(unknown.status).toBe(404);

    const demo = await httpGet(appPort, '/api/apps/png-app/icon?demo=1');
    expect(demo.status).toBe(404);
    expect(hits.get('/png-app/')).toBeUndefined();
  });

  it('refuses cross-host redirects', async () => {
    const crossApp: AppConfig = {
      id: 'cross',
      name: 'Cross',
      description: 'Cross-host redirect test',
      category: 'network',
      serverId: 'node-1',
      url: `http://127.0.0.1:${upstreamPort}/cross-redirect/`,
      icon: 'globe',
      accent: 'sky',
    };
    const result = await fetchAppIcon(crossApp);
    expect(result).toBeNull();
    // Cross-host redirect aborts immediately without probing fallback favicon paths.
    expect(hits.get('/favicon.ico')).toBeUndefined();
  });
});
