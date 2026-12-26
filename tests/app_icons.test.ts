import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, HomelabConfig, ServerConfig } from '../shared/types.js';
import {
  clearAppIconCache,
  detectImageMimeType,
  extractIconCandidates,
  extractManifestIconCandidates,
  extractManifestUrl,
  fetchAppIcon,
  MAX_ICON_BYTES,
  parseCurlHttpResponse,
} from '../server/appIcons.js';
import { createAppRuntime } from '../server/index.js';
import * as sshClient from '../server/sshClient.js';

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
    expect(
      detectImageMimeType(
        Buffer.from(
          '<?xml version="1.0" standalone="no"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 20010904//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd">\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
        ),
      ),
    ).toBe('image/svg+xml');
  });

  it('rejects empty, plain-text, HTML, DTD-entity SVG, and malformed ICO payloads', () => {
    expect(detectImageMimeType(Buffer.alloc(0))).toBeNull();
    expect(detectImageMimeType(Buffer.from('favicon disabled'))).toBeNull();
    expect(detectImageMimeType(Buffer.from('<!doctype html><html><svg></svg></html>'))).toBeNull();
    expect(detectImageMimeType(Buffer.from('<!DOCTYPE svg [<!ENTITY xxe "bad">]><svg></svg>'))).toBeNull();
    expect(detectImageMimeType(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x00, 0x00]))).toBeNull();
  });
});

describe('extractIconCandidates and manifest helpers', () => {
  it('ranks SVG, apple-touch-icon, and larger PNG icons ahead of fallback favicons and enforces same-origin', () => {
    const html = `
      <link rel="icon" href="/small.ico">
      <link rel="mask-icon" href="/mask.svg" color="#000">
      <link rel="icon" href="https://evil.example/track.png">
      <link rel="icon" href="http://127.0.0.1:9999/other-port.png">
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
    expect(candidates.some((c) => c.includes(':9999/'))).toBe(false);
    // Subpath fallbacks precede root fallbacks.
    expect(candidates.indexOf('http://127.0.0.1:8080/app/favicon.ico')).toBeLessThan(
      candidates.indexOf('http://127.0.0.1:8080/favicon.ico'),
    );
  });

  it('preserves inline data:image/svg+xml URIs ahead of network fallbacks', () => {
    const dataUri = `data:image/svg+xml,${encodeURIComponent(SVG_SAMPLE.toString('utf8'))}`;
    const candidates = extractIconCandidates(`<link rel="icon" href="${dataUri}">`, 'http://127.0.0.1:9000/');
    expect(candidates[0]).toBe(dataUri);
  });

  it('extracts same-origin manifest URLs and ranks manifest icon candidates', () => {
    expect(extractManifestUrl('<link rel="manifest" href="/app/site.webmanifest">', 'http://127.0.0.1:8080/app/')).toBe(
      'http://127.0.0.1:8080/app/site.webmanifest',
    );
    expect(extractManifestUrl('<link rel="manifest" href="http://127.0.0.1:9090/site.webmanifest">', 'http://127.0.0.1:8080/app/')).toBeNull();

    const parsed = extractManifestIconCandidates(
      JSON.stringify({
        icons: [
          { src: '/icons/mask.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/logo.svg', sizes: 'any', type: 'image/svg+xml' },
          { src: 'http://127.0.0.1:9090/evil.png', sizes: '512x512', type: 'image/png' },
        ],
      }),
      'http://127.0.0.1:8080/app/site.webmanifest',
    );
    expect(parsed.map((p) => p.url)).toEqual([
      'http://127.0.0.1:8080/icons/mask.png',
      'http://127.0.0.1:8080/icons/logo.svg',
    ]);
    expect(parsed[1].score).toBeGreaterThan(parsed[0].score);
  });
});

describe('live app icon fetching and endpoint', () => {
  let upstream: http.Server;
  let upstreamPort = 0;
  let appServer: http.Server;
  let appPort = 0;
  let hits = new Map<string, number>();
  let cacheDir = '';
  let serveCacheTestUp = true;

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
        id: 'manifest-app',
        name: 'Manifest App',
        description: 'Exposes SVG icon only in manifest.json',
        category: 'productivity',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/manifest-app/`,
        icon: 'box',
        accent: 'sky',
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
      {
        id: 'disk-cached-app',
        name: 'Disk Cached App',
        description: 'Persists fetched icon on disk for stopped fallback',
        category: 'productivity',
        serverId: 'node-1',
        url: `http://127.0.0.1:${upstreamPort}/disk-app/`,
        icon: 'box',
        accent: 'mint',
      },
    ],
    flows: [],
    integrations: {},
  });

  beforeAll(async () => {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tht-icon-cache-'));
    process.env.ICON_CACHE_DIR = cacheDir;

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
      if (reqPath === '/manifest-app/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><link rel="manifest" href="/manifest-app/manifest.json"></head></html>');
        return;
      }
      if (reqPath === '/manifest-app/manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/manifest+json' });
        res.end(JSON.stringify({ icons: [{ src: '/manifest-app/logo.svg', type: 'image/svg+xml', sizes: 'any' }] }));
        return;
      }
      if (reqPath === '/manifest-app/logo.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(SVG_SAMPLE);
        return;
      }
      if (reqPath === '/disk-app/') {
        if (!serveCacheTestUp) {
          res.socket?.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><link rel="icon" type="image/png" href="/disk-app/icon.png"></head></html>');
        return;
      }
      if (reqPath === '/disk-app/icon.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG_1X1);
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
      if (reqPath === '/cross-port-redirect/') {
        res.writeHead(302, { Location: `http://127.0.0.1:${appPort}/api/health` });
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
    clearAppIconCache({ clearDisk: true });
    hits = new Map();
    serveCacheTestUp = true;
  });

  afterAll(async () => {
    clearAppIconCache({ clearDisk: true });
    delete process.env.ICON_CACHE_DIR;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  it('serves live icons with canonical private headers and caches repeated requests', async () => {
    const first = await httpGet(appPort, '/api/apps/png-app/icon');
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('image/png');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(first.headers['cache-control']).toBe('private, max-age=3600');
    expect(first.body.equals(PNG_1X1)).toBe(true);

    const second = await httpGet(appPort, '/api/apps/png-app/icon');
    expect(second.status).toBe(200);
    expect(hits.get('/assets/app.png')).toBe(1);
  });

  it('sniffs ICO bytes when Content-Type is omitted, supports inline SVG URIs, and reads Web App Manifests', async () => {
    const ico = await httpGet(appPort, '/api/apps/ico-no-ctype/icon');
    expect(ico.status).toBe(200);
    expect(ico.headers['content-type']).toBe('image/x-icon');
    expect(ico.body.equals(ICO_VALID)).toBe(true);

    const svg = await httpGet(appPort, '/api/apps/inline-svg/icon');
    expect(svg.status).toBe(200);
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.body.toString('utf8')).toContain('<svg');

    const manifestIcon = await httpGet(appPort, '/api/apps/manifest-app/icon');
    expect(manifestIcon.status).toBe(200);
    expect(manifestIcon.headers['content-type']).toBe('image/svg+xml');
    expect(manifestIcon.body.toString('utf8')).toContain('<svg');
  });

  it('persists live icons to disk so they keep serving after memory clear and app outage', async () => {
    const first = await httpGet(appPort, '/api/apps/disk-cached-app/icon');
    expect(first.status).toBe(200);
    expect(first.body.equals(PNG_1X1)).toBe(true);

    clearAppIconCache();
    serveCacheTestUp = false;

    const afterRestart = await httpGet(appPort, '/api/apps/disk-cached-app/icon');
    expect(afterRestart.status).toBe(200);
    expect(afterRestart.body.equals(PNG_1X1)).toBe(true);
    // Served from disk cache without needing to re-hit the stopped upstream.
    expect(hits.get('/disk-app/')).toBe(1);
  });

  it('rejects plain-text favicons, oversized icons, unknown appIds, and demo mode requests with no-store on 404', async () => {
    const plain = await httpGet(appPort, '/api/apps/plain-text-icon/icon');
    expect(plain.status).toBe(404);
    expect(plain.headers['cache-control']).toBe('no-store');

    const big = await httpGet(appPort, '/api/apps/oversized-icon/icon');
    expect(big.status).toBe(404);
    expect(big.headers['cache-control']).toBe('no-store');

    const unknown = await httpGet(appPort, '/api/apps/does-not-exist/icon');
    expect(unknown.status).toBe(404);
    expect(unknown.headers['cache-control']).toBe('no-store');

    const demo = await httpGet(appPort, '/api/apps/png-app/icon?demo=1');
    expect(demo.status).toBe(404);
    expect(hits.get('/png-app/')).toBeUndefined();
  });

  it('refuses cross-host and cross-port redirects', async () => {
    const crossHostApp: AppConfig = {
      id: 'cross',
      name: 'Cross',
      description: 'Cross-host redirect test',
      category: 'network',
      serverId: 'node-1',
      url: `http://127.0.0.1:${upstreamPort}/cross-redirect/`,
      icon: 'globe',
      accent: 'sky',
    };
    expect(await fetchAppIcon(crossHostApp)).toBeNull();
    expect(hits.get('/favicon.ico')).toBeUndefined();

    const crossPortApp: AppConfig = {
      id: 'cross-port',
      name: 'Cross Port',
      description: 'Cross-port redirect test',
      category: 'network',
      serverId: 'node-1',
      url: `http://127.0.0.1:${upstreamPort}/cross-port-redirect/`,
      icon: 'globe',
      accent: 'sky',
    };
    expect(await fetchAppIcon(crossPortApp)).toBeNull();
  });
});

describe('parseCurlHttpResponse and SSH loopback fallback', () => {
  let cacheDir = '';

  beforeAll(() => {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tht-icon-ssh-test-'));
    process.env.ICON_CACHE_DIR = cacheDir;
  });

  beforeEach(() => {
    clearAppIconCache({ clearDisk: true });
    vi.restoreAllMocks();
  });

  afterAll(() => {
    clearAppIconCache({ clearDisk: true });
    delete process.env.ICON_CACHE_DIR;
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });

  it('skips 1xx headers, preserves binary payloads, and enforces maxBytes', () => {
    const raw = Buffer.concat([
      Buffer.from('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n', 'latin1'),
      PNG_1X1,
    ]);
    const parsed = parseCurlHttpResponse(raw, 1024);
    expect(parsed?.ok).toBe(true);
    expect(parsed?.status).toBe(200);
    expect(parsed?.headers instanceof Headers ? parsed.headers.get('content-type') : undefined).toBe('image/png');
    expect(parsed?.data.equals(PNG_1X1)).toBe(true);

    expect(parseCurlHttpResponse(raw, PNG_1X1.length - 1)).toBeNull();
  });

  it('falls back to SSH loopback curl for matching server hosts and skips unrelated hosts', async () => {
    const server: ServerConfig = {
      id: 'home-ts',
      name: 'home-ts',
      hostname: 'sethihomeserver',
      role: 'media',
      mascot: 'home-kun',
      accent: 'peach',
      os: 'Ubuntu',
      arch: 'x86_64',
      tailscaleIp: '100.68.44.107',
      specs: { cores: 4, cpuModel: 'x86', memoryGb: 8 },
      docker: { mode: 'ssh' },
      metricsMode: 'ssh-linux',
      ssh: { enabled: true, host: '100.68.44.107', port: 22, username: 'ubuntu' },
    };
    const frigateSvg =
      '<?xml version="1.0" standalone="no"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 20010904//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd">\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>';
    const spy = vi.spyOn(sshClient, 'execSshRaw').mockImplementation(async (_srv, _cmd, opts) => {
      const stdin = String(opts?.stdinData ?? '');
      if (stdin.includes('url = "http://127.0.0.1:5000/"')) {
        return {
          stdout: Buffer.from(
            'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">',
            'utf8',
          ),
          stderr: '',
          exitCode: 0,
        };
      }
      if (stdin.includes('url = "http://127.0.0.1:5000/assets/favicon.svg"')) {
        return {
          stdout: Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: image/svg+xml\r\n\r\n${frigateSvg}`, 'utf8'),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: Buffer.alloc(0), stderr: '', exitCode: 7 };
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('connect timeout'));
    const frigateApp: AppConfig = {
      id: 'auto-home-ts-frigate',
      name: 'frigate',
      description: 'NVR',
      category: 'observability',
      serverId: 'home-ts',
      url: 'http://100.68.44.107:5000/',
      containerName: 'frigate',
      icon: 'camera',
      accent: 'sky',
    };

    const asset = await fetchAppIcon(frigateApp, server);
    expect(asset?.contentType).toBe('image/svg+xml');
    expect(asset?.data.toString('utf8')).toContain('<svg');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalled();

    spy.mockClear();
    const externalApp: AppConfig = {
      ...frigateApp,
      id: 'unrelated-ext',
      url: 'http://198.51.100.42:5000/',
    };
    expect(await fetchAppIcon(externalApp, server)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});
