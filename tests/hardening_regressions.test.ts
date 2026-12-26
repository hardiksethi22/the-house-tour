/**
 * Regression tests for the 2026-12 hardening pass (see SECURITY.md and docs/threat-model.md).
 * Every test here pins a defect that was reproduced before the fix.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Server as SshServer, utils as sshUtils } from 'ssh2';
import { WebSocket } from 'ws';
import type { ServerConfig } from '../shared/types.js';
import { writeFileAtomicSync } from '../server/atomicWrite.js';
import { hashPasswordScrypt, isAllowedHost } from '../server/auth.js';
import {
  createDockerClient,
  getContainerCacheSizes,
  pruneContainerCaches,
  seedContainerCachesForTest,
  withDeadline,
} from '../server/collectors.js';
import { loadHomelabConfig } from '../server/config.js';
import {
  FileExistsError,
  isSensitiveFilename,
  isSftpUnavailableError,
  listLocalDirectory,
  MAX_DIR_ENTRIES,
  NotRegularFileError,
  readLocalFile,
  readLocalRaw,
  SensitiveFileAccessError,
} from '../server/files.js';
import {
  decideTlsFallback,
  isPrivateOrTailnetIp,
  MAX_PROBE_BODY_BYTES,
  probeHttpEndpoint,
  sendsCredentialHeaders,
} from '../server/httpProbe.js';
import { buildContentSecurityPolicy, buildFileDownloadHeaders, fileErrorStatus } from '../server/httpSecurity.js';
import { createAppRuntime, errorMessage } from '../server/index.js';
import {
  closeAllPooledSshClients,
  execSshRaw,
  MAX_SSH_EXEC_STDOUT_BYTES,
  setSshClusterServers,
  withSshSftp,
} from '../server/sshClient.js';
import {
  attachWebSockets,
  createBackpressureGate,
  parseTerminalResize,
  WS_HIGH_WATER_BYTES,
} from '../server/wsHandlers.js';

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

async function withDemoServer(
  env: Record<string, string | undefined>,
  fn: (baseUrl: string, wsBaseUrl: string) => Promise<void>,
): Promise<void> {
  await withEnv(
    { CONFIG_PATH: path.resolve(process.cwd(), 'config/config.example.yaml'), DEMO_MODE: 'true', ...env },
    async () => {
      const { app, telemetry, config } = createAppRuntime(loadHomelabConfig(process.cwd()));
      const server = http.createServer(app);
      attachWebSockets(server, config, telemetry);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      try {
        await fn(`http://127.0.0.1:${addr.port}`, `ws://127.0.0.1:${addr.port}`);
      } finally {
        telemetry.stop();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
}

const localServer: ServerConfig = {
  id: 'local-regression',
  name: 'local-regression',
  hostname: 'local-regression',
  tailscaleIp: '127.0.0.1',
  metricsMode: 'local-linux',
} as ServerConfig;

describe('HTTP security headers and error handling', () => {
  it('sends CSP, framing and sniffing protections and hides x-powered-by', async () => {
    await withDemoServer({}, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/health`);
      expect(res.status).toBe(200);
      const csp = res.headers.get('content-security-policy') || '';
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-powered-by')).toBeNull();
    });
  });

  it('only lists validated Host values in connect-src', () => {
    expect(buildContentSecurityPolicy('dash.example.com:3000')).toContain('wss://dash.example.com:3000');
    const injected = buildContentSecurityPolicy("evil.com; script-src 'unsafe-inline'");
    expect(injected).toContain("script-src 'self';");
    expect(injected).toContain("connect-src 'self';");
    expect(injected).not.toContain('evil.com');
  });

  it('answers malformed JSON, oversized bodies and unknown API routes with JSON, never HTML stack traces', async () => {
    await withDemoServer({}, async (baseUrl) => {
      const malformed = await fetch(`${baseUrl}/api/pin/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"pin":',
      });
      expect(malformed.status).toBe(400);
      expect(malformed.headers.get('content-type')).toContain('application/json');
      const malformedBody = await malformed.text();
      expect(malformedBody).not.toMatch(/at\s+\S+\s+\(|<pre>|SyntaxError/);

      const huge = await fetch(`${baseUrl}/api/pin/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: 'x'.repeat(200 * 1024) }),
      });
      expect(huge.status).toBe(413);
      expect(await huge.json()).toEqual({ error: 'Request body too large' });

      const missing = await fetch(`${baseUrl}/api/definitely-not-a-route`);
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: 'Not found' });
    });
  });

  it('validates request bodies for secrets and diagnostics before acting', async () => {
    await withDemoServer({}, async (baseUrl) => {
      const badSecret = await fetch(`${baseUrl}/api/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ IMMICH_API_KEY: { $ne: '' } }),
      });
      expect(badSecret.status).toBe(400);

      const badDiag = await fetch(`${baseUrl}/api/diagnostics/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: 'host-health; rm -rf /', serverId: '../etc' }),
      });
      expect(badDiag.status).toBe(400);

      const okDiag = await fetch(`${baseUrl}/api/diagnostics/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: 'host-health' }),
      });
      expect(okDiag.status).toBe(200);
    });
  });

  it('rejects global poll-interval changes in READ_ONLY mode', async () => {
    await withDemoServer({ READ_ONLY: 'true' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/poll-interval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intervalMs: 3000 }),
      });
      expect(res.status).toBe(403);
    });
  });

  it('turns handler failures into bounded JSON errors instead of crashing the request', async () => {
    await withDemoServer({}, async (baseUrl) => {
      for (const route of ['read', 'download']) {
        const res = await fetch(
          `${baseUrl}/api/files/${route}?serverId=cloud-node&path=${encodeURIComponent('/definitely/missing.txt')}`,
        );
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(600);
        expect(res.headers.get('content-type')).toContain('application/json');
        const body = (await res.json()) as { error?: string };
        expect(typeof body.error).toBe('string');
        expect(body.error).not.toMatch(/call stack|RangeError/i);
        expect(body.error!.length).toBeLessThanOrEqual(501);
      }
    });
  });

  it('caps error detail returned to clients', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain')).toBe('plain');
    const long = errorMessage(new Error('x'.repeat(5000)));
    expect(long.length).toBe(501);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('Remote file content cannot execute in the dashboard origin (SEC-15)', () => {
  it('forces HTML and SVG to download with a sandbox CSP, even when inline is requested', () => {
    for (const [name, mime] of [
      ['page.html', 'text/html'],
      ['logo.svg', 'image/svg+xml'],
      ['doc.xhtml', 'application/xhtml+xml'],
    ]) {
      const headers = buildFileDownloadHeaders(name, mime, true);
      expect(headers['Content-Type']).toBe('application/octet-stream');
      expect(headers['Content-Disposition']).toMatch(/^attachment;/);
      expect(headers['Content-Security-Policy']).toContain('sandbox');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
    }
  });

  it('allows raster images inline for preview only when requested', () => {
    expect(buildFileDownloadHeaders('a.png', 'image/png', true)['Content-Disposition']).toMatch(/^inline;/);
    expect(buildFileDownloadHeaders('a.png', 'image/png', true)['Content-Type']).toBe('image/png');
    expect(buildFileDownloadHeaders('a.png', 'image/png', false)['Content-Disposition']).toMatch(/^attachment;/);
  });

  it('strips header-splitting characters from the download filename', () => {
    const disposition = buildFileDownloadHeaders('a"b\r\nSet-Cookie: x=1.txt', 'text/plain', false)[
      'Content-Disposition'
    ];
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(disposition).toContain('filename="a_b__Set-Cookie: x=1.txt"');
  });

  it('maps file errors to meaningful HTTP status codes', () => {
    expect(fileErrorStatus(new SensitiveFileAccessError('/x/.env'))).toBe(403);
    expect(fileErrorStatus(new NotRegularFileError('/dev/zero'))).toBe(400);
    expect(fileErrorStatus(new FileExistsError('/srv/a.txt'))).toBe(409);
    expect(fileErrorStatus(new Error('Path not found: /nope'))).toBe(404);
    expect(fileErrorStatus(new Error('SSH connection refused'))).toBe(502);
  });
});

describe('Local filesystem boundaries', () => {
  it.skipIf(process.platform === 'win32')('rejects FIFOs promptly instead of blocking a worker thread', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-fifo-'));
    try {
      const fifo = path.join(tmpDir, 'pipe');
      const made = spawnSync('mkfifo', [fifo]);
      if (made.status !== 0) return;
      const started = Date.now();
      await expect(readLocalFile(localServer, '/pipe', tmpDir)).rejects.toBeInstanceOf(NotRegularFileError);
      await expect(readLocalRaw(localServer, '/pipe', tmpDir)).rejects.toBeInstanceOf(NotRegularFileError);
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('flags additional credential stores as sensitive', () => {
    for (const p of [
      '/home/u/.netrc',
      '/home/u/.pgpass',
      '/home/u/.git-credentials',
      '/home/u/.aws/credentials',
      '/var/lib/tailscale/tailscaled.state',
      '/etc/ssh/ssh_host_ed25519_key',
      '/home/u/.kube/config',
      '/home/u/.docker/config.json',
      '/proc/self/environ',
      '/proc/1234/environ',
    ]) {
      expect(isSensitiveFilename(p), p).toBe(true);
    }
    for (const p of ['/etc/ssh/ssh_host_ed25519_key.pub', '/home/u/notes.txt', '/home/u/.config/app.yaml']) {
      expect(isSensitiveFilename(p), p).toBe(false);
    }
  });

  it('caps directory listings and reports truncation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-bigdir-'));
    try {
      const dir = path.join(tmpDir, 'big');
      fs.mkdirSync(dir);
      for (let i = 0; i < MAX_DIR_ENTRIES + 25; i++) fs.writeFileSync(path.join(dir, `f${i}`), '');
      const res = await listLocalDirectory(localServer, '/big', tmpDir);
      expect(res.entries.length).toBe(MAX_DIR_ENTRIES);
      expect(res.truncated).toBe(true);
      expect(res.totalEntries).toBe(MAX_DIR_ENTRIES + 25);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('only falls back from SFTP to exec when SFTP itself is unavailable', () => {
    expect(isSftpUnavailableError(new Error('Unable to start subsystem: sftp'))).toBe(true);
    expect(isSftpUnavailableError(new Error('SFTP operation timed out after 7500ms on x'))).toBe(false);
    expect(isSftpUnavailableError(new SensitiveFileAccessError('/x/.env'))).toBe(false);
    expect(isSftpUnavailableError(new NotRegularFileError('/dev/zero'))).toBe(false);
    expect(isSftpUnavailableError(new Error('Permission denied'))).toBe(false);
  });
});

describe('WebSocket robustness', () => {
  it('survives a malformed frame instead of crashing the process', async () => {
    await withDemoServer({}, async (baseUrl, wsBaseUrl) => {
      const closed = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`);
        ws.on('open', () => {
          // FIN + reserved opcode 0x3, masked, zero-length payload
          (ws as unknown as { _socket: net.Socket })._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
        });
        ws.on('close', (code) => resolve(code));
        ws.on('error', () => {});
        setTimeout(() => reject(new Error('socket did not close')), 5000);
      });
      expect(closed).toBeGreaterThanOrEqual(1000);
      const health = await fetch(`${baseUrl}/api/health`);
      expect(health.status).toBe(200);
    });
  });

  it('closes connections that send oversized frames (1009) and keeps serving', async () => {
    await withDemoServer({}, async (baseUrl, wsBaseUrl) => {
      const code = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`);
        ws.on('open', () => ws.send('x'.repeat(512 * 1024)));
        ws.on('close', (c) => resolve(c));
        ws.on('error', () => {});
        setTimeout(() => reject(new Error('socket did not close')), 5000);
      });
      expect(code).toBe(1009);
      expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
    });
  });

  it('validates terminal resize dimensions', () => {
    expect(parseTerminalResize({ cols: 120, rows: 40 })).toEqual({ cols: 120, rows: 40 });
    expect(parseTerminalResize({ cols: 1e9, rows: 40 })).toBeNull();
    expect(parseTerminalResize({ cols: -5, rows: 40 })).toBeNull();
    expect(parseTerminalResize({ cols: '80', rows: 24.5 })).toBeNull();
    expect(parseTerminalResize({})).toBeNull();
  });

  it('pauses the upstream stream while the client is not draining and resumes afterwards', async () => {
    const fakeWs = { bufferedAmount: 0, readyState: 1, OPEN: 1 };
    let paused = 0;
    let resumed = 0;
    const gate = createBackpressureGate(fakeWs as unknown as WebSocket, {
      pause: () => paused++,
      resume: () => resumed++,
    });
    gate.afterSend();
    expect(paused).toBe(0);
    fakeWs.bufferedAmount = WS_HIGH_WATER_BYTES + 1;
    gate.afterSend();
    gate.afterSend();
    expect(paused).toBe(1);
    fakeWs.bufferedAmount = 0;
    await new Promise((r) => setTimeout(r, 120));
    expect(resumed).toBe(1);
    gate.dispose();
  });
});

describe('Host header validation (DNS rebinding)', () => {
  const req = (host: string) => ({ headers: { host }, socket: {} }) as unknown as IncomingMessage;

  it('enforces ALLOWED_HOSTS in password mode once configured', async () => {
    await withEnv(
      { ADMIN_PASSWORD_HASH: hashPasswordScrypt('pw'), TRUST_PROXY_AUTH: undefined, ALLOWED_HOSTS: 'dash.example.com' },
      () => {
        expect(isAllowedHost(req('dash.example.com'))).toBe(true);
        expect(isAllowedHost(req('rebind.attacker.example'))).toBe(false);
      },
    );
  });

  it('keeps accepting any Host in password mode when ALLOWED_HOSTS is unset (backward compatible)', async () => {
    await withEnv(
      { ADMIN_PASSWORD_HASH: hashPasswordScrypt('pw'), TRUST_PROXY_AUTH: undefined, ALLOWED_HOSTS: undefined },
      () => {
        expect(isAllowedHost(req('anything.example'))).toBe(true);
      },
    );
  });
});

describe('Outbound HTTP probes (SEC-2)', () => {
  it('classifies private, tailnet and public addresses', () => {
    for (const ip of ['10.0.0.1', '172.16.5.4', '192.168.1.1', '127.0.0.1', '100.101.102.103', '169.254.1.1', '::1', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:192.168.0.2']) {
      expect(isPrivateOrTailnetIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '100.128.0.1', '172.32.0.1', '2606:4700::1111', '::ffff:1.1.1.1']) {
      expect(isPrivateOrTailnetIp(ip), ip).toBe(false);
    }
  });

  it('never sends credentials over an unverified TLS connection to a public address', () => {
    const publicAddr = [{ address: '203.0.113.10', family: 4 }];
    expect(decideTlsFallback(publicAddr, { 'X-API-Key': 'k' }).allowed).toBe(false);
    expect(decideTlsFallback(publicAddr, { Authorization: 'Basic x' }).allowed).toBe(false);
    expect(decideTlsFallback(publicAddr, { 'Content-Type': 'application/json' }, { hasBody: true }).allowed).toBe(false);
    expect(decideTlsFallback(publicAddr, {}).allowed).toBe(true);
    expect(decideTlsFallback(publicAddr, { Accept: 'application/json' }).allowed).toBe(true);
    // Split-horizon answers with any public address are treated as public.
    expect(
      decideTlsFallback([{ address: '192.168.1.5', family: 4 }, { address: '203.0.113.10', family: 4 }], {
        'X-API-Key': 'k',
      }).allowed,
    ).toBe(false);
    expect(sendsCredentialHeaders({ Cookie: 'a=b' })).toBe(true);
  });

  it('pins the connection to the validated private address', () => {
    const decision = decideTlsFallback([{ address: '192.168.1.5', family: 4 }], { 'X-API-Key': 'k' });
    expect(decision).toEqual({ allowed: true, pinnedAddress: { address: '192.168.1.5', family: 4 } });
  });

  it('bounds response bodies and keeps the timeout armed while reading', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/big') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(Buffer.alloc(2 * 1024 * 1024, 0x61));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      const drip = setInterval(() => res.write('a'), 100);
      res.on('close', () => clearInterval(drip));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as net.AddressInfo;
    try {
      const big = await probeHttpEndpoint(`http://127.0.0.1:${port}/big`, { readBody: true, timeoutMs: 3000 });
      expect(big.ok).toBe(true);
      expect(big.bodyText?.length).toBe(MAX_PROBE_BODY_BYTES);

      const started = Date.now();
      const slow = await probeHttpEndpoint(`http://127.0.0.1:${port}/drip`, { readBody: true, timeoutMs: 600 });
      expect(slow.ok).toBe(false);
      expect(Date.now() - started).toBeLessThan(2500);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Collector failure isolation', () => {
  it('fails a Docker call to an endpoint that accepts but never answers instead of hanging', async () => {
    const sockets = new Set<net.Socket>();
    const blackhole = net.createServer((s) => sockets.add(s));
    await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', () => resolve()));
    const { port } = blackhole.address() as net.AddressInfo;
    try {
      const docker = createDockerClient({
        id: 'blackhole',
        name: 'blackhole',
        hostname: 'blackhole',
        metricsMode: 'ssh-linux',
        docker: { mode: 'tcp', host: '127.0.0.1', port },
      } as ServerConfig);
      expect(docker).not.toBeNull();
      const started = Date.now();
      await expect(docker!.listContainers()).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(8000);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => blackhole.close(() => resolve()));
    }
  }, 15_000);

  it('substitutes a fallback when a task exceeds its deadline', async () => {
    const never = new Promise<string>(() => {});
    await expect(withDeadline(never, 30, () => 'fallback')).resolves.toBe('fallback');
    await expect(withDeadline(Promise.resolve('fast'), 1000, () => 'fallback')).resolves.toBe('fast');
  });

  it('prunes per-container caches for containers that no longer exist', () => {
    pruneContainerCaches(new Set());
    const keep = 'a'.repeat(64);
    const gone = 'b'.repeat(64);
    seedContainerCachesForTest([keep, gone]);
    expect(getContainerCacheSizes()).toEqual({ cpuSamples: 2, envPorts: 2 });
    pruneContainerCaches(new Set([keep.slice(0, 12)]));
    expect(getContainerCacheSizes()).toEqual({ cpuSamples: 1, envPorts: 1 });
    pruneContainerCaches(new Set());
  });
});

describe('Atomic persistence', () => {
  it('replaces files atomically with 0600 permissions and leaves no temp files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-atomic-'));
    try {
      const target = path.join(dir, 'secrets.json');
      writeFileAtomicSync(target, '{"a":1}');
      writeFileAtomicSync(target, '{"a":2}');
      expect(fs.readFileSync(target, 'utf8')).toBe('{"a":2}');
      if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(0o600);
      expect(fs.readdirSync(dir)).toEqual(['secrets.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'does not replace a file the operator made read-only',
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-atomic-ro-'));
      try {
        const target = path.join(dir, 'secrets.json');
        fs.writeFileSync(target, '{"managed":true}');
        fs.chmodSync(target, 0o444);
        expect(() => writeFileAtomicSync(target, '{}')).toThrow(/EACCES|permission/i);
        expect(fs.readFileSync(target, 'utf8')).toBe('{"managed":true}');
        expect(fs.readdirSync(dir)).toEqual(['secrets.json']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('falls back to an in-place write for single-file bind mounts and cleans up the temp file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-atomic-bind-'));
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
    });
    try {
      const target = path.join(dir, 'config.yaml');
      fs.writeFileSync(target, 'old');
      writeFileAtomicSync(target, 'new');
      expect(rename).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(target, 'utf8')).toBe('new');
      expect(fs.readdirSync(dir)).toEqual(['config.yaml']);
    } finally {
      rename.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the previous file and removes the temp file when the write fails', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-atomic-fail-'));
    const fsync = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    try {
      const target = path.join(dir, 'secrets.json');
      fs.writeFileSync(target, '{"previous":true}');
      expect(() => writeFileAtomicSync(target, '{"next":true}')).toThrow(/ENOSPC/);
      expect(fs.readFileSync(target, 'utf8')).toBe('{"previous":true}');
      expect(fs.readdirSync(dir)).toEqual(['secrets.json']);
    } finally {
      fsync.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

function generateEd25519() {
  for (let i = 0; i < 10; i++) {
    const kp = sshUtils.generateKeyPairSync('ed25519');
    if (!(sshUtils.parseKey(kp.private) instanceof Error)) return kp;
  }
  throw new Error('could not generate ed25519 key');
}

describe('SSH resource bounds', () => {
  it('caps exec stdout and releases SFTP channels on the pooled connection', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'htt-ssh-')));
    const hostKey = generateEd25519();
    const clientKey = generateEd25519();
    const clientKeyPath = path.join(dir, 'id_test');
    fs.writeFileSync(clientKeyPath, clientKey.private, { mode: 0o600 });

    let openSftpChannels = 0;
    let peakSftpChannels = 0;
    const sshServer = new SshServer({ hostKeys: [hostKey.private] }, (client) => {
      client.on('error', () => {});
      client.on('authentication', (ctx) => ctx.accept());
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('sftp', (acceptSftp) => {
            const sftp = acceptSftp();
            openSftpChannels += 1;
            peakSftpChannels = Math.max(peakSftpChannels, openSftpChannels);
            sftp.on('close', () => {
              openSftpChannels -= 1;
            });
          });
          session.on('exec', (acceptExec, _reject, info) => {
            const stream = acceptExec();
            if (info.command === 'flood') {
              const chunk = Buffer.alloc(1024 * 1024, 0x61);
              let sent = 0;
              const pump = () => {
                while (sent < MAX_SSH_EXEC_STDOUT_BYTES + 4 * 1024 * 1024) {
                  sent += chunk.length;
                  if (!stream.write(chunk)) {
                    stream.once('drain', pump);
                    return;
                  }
                }
                stream.exit(0);
                stream.end();
              };
              stream.on('error', () => {});
              pump();
              return;
            }
            stream.write('ok\n');
            stream.exit(0);
            stream.end();
          });
        });
      });
    });
    await new Promise<void>((resolve) => sshServer.listen(0, '127.0.0.1', () => resolve()));
    const { port } = sshServer.address() as net.AddressInfo;
    const parsed = sshUtils.parseKey(hostKey.private);
    if (parsed instanceof Error) throw parsed;
    const knownHosts = path.join(dir, 'known_hosts');
    const pub = parsed.getPublicSSH();
    const keyType = pub.subarray(4, 4 + pub.readUInt32BE(0)).toString('utf8');
    fs.writeFileSync(knownHosts, `[127.0.0.1]:${port} ${keyType} ${pub.toString('base64')}\n`);

    const node = {
      id: 'ssh-bounds',
      name: 'ssh-bounds',
      hostname: 'ssh-bounds',
      tailscaleIp: '127.0.0.1',
      metricsMode: 'ssh-linux',
      ssh: { enabled: true, host: '127.0.0.1', port, username: 'ops', privateKeyPath: clientKeyPath },
    } as ServerConfig;
    setSshClusterServers([node]);

    try {
      await withEnv({ HOMELAB_KNOWN_HOSTS: knownHosts, SSH_STRICT_HOST_KEY: undefined }, async () => {
        for (let i = 0; i < 12; i++) {
          await withSshSftp(node, async () => 'done');
        }
        const deadline = Date.now() + 3000;
        while (openSftpChannels > 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(openSftpChannels).toBe(0);
        expect(peakSftpChannels).toBe(1);

        await expect(execSshRaw(node, 'flood', { timeoutMs: 30_000 })).rejects.toThrow(/exceeded/);
        const ok = await execSshRaw(node, 'echo', { timeoutMs: 5000 });
        expect(ok.stdout.toString('utf8')).toBe('ok\n');
      });
    } finally {
      closeAllPooledSshClients();
      await new Promise<void>((resolve) => sshServer.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
