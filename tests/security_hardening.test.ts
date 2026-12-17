import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Server as SshServer, utils as sshUtils } from 'ssh2';
import { WebSocket } from 'ws';
import type { ServerConfig } from '../shared/types.js';
import {
  evaluateRequestAuth,
  extractProxyUser,
  getBindHost,
  getTrustedProxyIps,
  hashPasswordScrypt,
  isTrustedProxyRemoteAddress,
  SESSION_COOKIE_NAME,
  validateStartupSecurity,
} from '../server/auth.js';
import { loadHomelabConfig } from '../server/config.js';
import { createAppRuntime } from '../server/index.js';
import { AuthRateLimiter, DEFAULT_RATE_LIMIT_WINDOW_MS } from '../server/rateLimit.js';
import {
  closeAllPooledSshClients,
  execSshCommand,
  setSshClusterServers,
  verifySshHostKey,
} from '../server/sshClient.js';
import { attachWebSockets } from '../server/wsHandlers.js';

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

async function startTestServer(
  envOverrides: Record<string, string | undefined>,
  fn: (baseUrl: string, wsBaseUrl: string) => Promise<void>,
): Promise<void> {
  await withEnv(
    {
      CONFIG_PATH: path.resolve(process.cwd(), 'config/config.example.yaml'),
      DEMO_MODE: 'true',
      ...envOverrides,
    },
    async () => {
      const loaded = loadHomelabConfig(process.cwd());
      const { app, telemetry, config } = createAppRuntime(loaded);
      const server = http.createServer(app);
      attachWebSockets(server, config, telemetry);

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

      try {
        await fn(baseUrl, wsBaseUrl);
      } finally {
        telemetry.stop();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
}

describe('Phase 1 Security Hardening — Finding 1: Proxy Header Spoofing & Bind Host', () => {
  it('ignores proxy identity headers when remoteAddress is not in TRUSTED_PROXY_IPS (even with X-Forwarded-For)', () => {
    return withEnv(
      { TRUST_PROXY_AUTH: 'true', TRUSTED_PROXY_IPS: '127.0.0.1,::1' },
      () => {
        const spoofedReq = {
          headers: {
            'remote-user': 'attacker',
            'tailscale-user-login': 'attacker@evil.ts.net',
            'x-forwarded-user': 'admin',
            'x-forwarded-for': '127.0.0.1',
          },
          socket: { remoteAddress: '::ffff:198.51.100.77' },
        } as unknown as IncomingMessage;

        expect(extractProxyUser(spoofedReq)).toBeUndefined();
        expect(evaluateRequestAuth(spoofedReq).authenticated).toBe(false);

        const mappedLoopbackReq = {
          headers: { 'remote-user': 'ops' },
          socket: { remoteAddress: '::ffff:127.0.0.1' },
        } as unknown as IncomingMessage;

        expect(extractProxyUser(mappedLoopbackReq)).toBe('ops');
        expect(evaluateRequestAuth(mappedLoopbackReq)).toMatchObject({
          authenticated: true,
          mode: 'proxy',
          user: 'ops',
        });

        expect(getBindHost()).toBe('127.0.0.1');
        expect(getTrustedProxyIps()).toEqual(['127.0.0.1', '::1']);
      },
    );
  });

  it('defaults HOST to 127.0.0.1 and normalizes ::ffff: and CIDR entries in TRUSTED_PROXY_IPS', async () => {
    await withEnv({ HOST: undefined, TRUSTED_PROXY_IPS: '::ffff:10.88.0.1,100.64.0.0/10' }, () => {
      expect(getBindHost()).toBe('127.0.0.1');
      expect(isTrustedProxyRemoteAddress('::ffff:10.88.0.1')).toBe(true);
      expect(isTrustedProxyRemoteAddress('100.85.121.99')).toBe(true);
      expect(isTrustedProxyRemoteAddress('198.51.100.2')).toBe(false);
    });
    await withEnv({ HOST: '100.85.121.99' }, () => {
      expect(getBindHost()).toBe('100.85.121.99');
    });
  });

  it('rejects spoofed proxy headers over HTTP and /ws/ssh when connecting IP is untrusted, while keeping password fallback', async () => {
    const hash = hashPasswordScrypt('super-secret-pass');
    await startTestServer(
      {
        TRUST_PROXY_AUTH: 'true',
        TRUSTED_PROXY_IPS: '10.99.99.99', // 127.0.0.1 test client is NOT in trusted proxies
        ADMIN_PASSWORD_HASH: hash,
      },
      async (baseUrl, wsBaseUrl) => {
        const spoofedHttp = await fetch(`${baseUrl}/api/config`, {
          headers: {
            'Remote-User': 'spoofed-admin',
            'Tailscale-User-Login': 'spoofed@example.ts.net',
            'X-Forwarded-User': 'spoofed',
            'X-Forwarded-For': '10.99.99.99',
          },
        });
        expect(spoofedHttp.status).toBe(401);

        const spoofedWsStatus = await new Promise<number | null>((resolve) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws/ssh?serverId=cloud-node`, {
            headers: {
              'Remote-User': 'spoofed-admin',
              'X-Forwarded-For': '10.99.99.99',
            },
          });
          ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? null));
          ws.on('open', () => {
            ws.close();
            resolve(200);
          });
          ws.on('error', () => resolve(null));
        });
        expect(spoofedWsStatus).toBe(401);

        // Password fallback must still allow legitimate login & session cookie
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'super-secret-pass' }),
        });
        expect(loginRes.status).toBe(200);
        const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
        expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);

        const cfgRes = await fetch(`${baseUrl}/api/config`, { headers: { Cookie: cookie } });
        expect(cfgRes.status).toBe(200);
      },
    );
  });
});

describe('Phase 1 Security Hardening — Finding 2: Insecure Defaults & /api/mode Lock', () => {
  it('blocks POST /api/mode when READ_ONLY=true', async () => {
    await startTestServer(
      { READ_ONLY: 'true', DEMO_MODE: 'true' },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/mode`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ demoMode: false }),
        });
        expect(res.status).toBe(403);

        const cfgRes = await fetch(`${baseUrl}/api/config`);
        const cfg = (await cfgRes.json()) as { demoMode: boolean };
        expect(cfg.demoMode).toBe(true);
      },
    );
  });

  it('blocks switching demo -> live via POST /api/mode when HOST is non-loopback and auth is off', async () => {
    await startTestServer(
      {
        HOST: '0.0.0.0',
        DEMO_MODE: 'true',
        TRUST_PROXY_AUTH: undefined,
        ADMIN_PASSWORD_HASH: undefined,
        ALLOW_INSECURE_NO_AUTH: undefined,
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/mode`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ demoMode: false }),
        });
        expect(res.status).toBe(403);

        const health = await fetch(`${baseUrl}/api/health`);
        const body = (await health.json()) as { demoMode: boolean };
        expect(body.demoMode).toBe(true);
      },
    );
  });

  it('refuses non-loopback startup without auth (even when READ_ONLY=true), exempts DEMO_MODE, and warns on ALLOW_INSECURE_NO_AUTH', async () => {
    await withEnv(
      {
        TRUST_PROXY_AUTH: undefined,
        ADMIN_PASSWORD_HASH: undefined,
        READ_ONLY: 'true',
        ALLOW_INSECURE_NO_AUTH: undefined,
      },
      () => {
        expect(() => validateStartupSecurity({ bindHost: '0.0.0.0', demoMode: false })).toThrow(
          /Refusing to start/i,
        );
        expect(() => validateStartupSecurity({ bindHost: '100.85.121.99', demoMode: false })).toThrow(
          /READ_ONLY=true is NOT a substitute/i,
        );
        expect(() => validateStartupSecurity({ bindHost: '127.0.0.1', demoMode: false })).not.toThrow();
        const demoRes = validateStartupSecurity({ bindHost: '0.0.0.0', demoMode: true });
        expect(demoRes.warning).toContain('DEMO_MODE');
      },
    );

    await withEnv(
      {
        TRUST_PROXY_AUTH: undefined,
        ADMIN_PASSWORD_HASH: undefined,
        ALLOW_INSECURE_NO_AUTH: 'true',
      },
      () => {
        const res = validateStartupSecurity({ bindHost: '0.0.0.0', demoMode: false });
        expect(res.warning).toContain('ALLOW_INSECURE_NO_AUTH=true');
      },
    );
  });
});

function rawHttpRequest(
  baseUrl: string,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString('utf8');
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function probeWsStatus(wsUrl: string, headers: Record<string, string>): Promise<number | null> {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl, { headers });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? null));
    ws.on('open', () => {
      ws.close();
      resolve(200);
    });
    ws.on('error', () => resolve(null));
  });
}

describe('Phase 1 Security Hardening — Finding 3: Origin, Host & DNS Rebinding Protection', () => {
  it('rejects WebSocket upgrade when Origin hostname matches Host but Origin port differs', async () => {
    await startTestServer(
      { TRUST_PROXY_AUTH: undefined, ADMIN_PASSWORD_HASH: undefined, DEMO_MODE: 'true' },
      async (baseUrl, wsBaseUrl) => {
        const port = new URL(baseUrl).port;
        const wrongPortStatus = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: 'http://127.0.0.1:9999' },
        );
        expect(wrongPortStatus).toBe(403);

        const exactPortStatus = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: `http://127.0.0.1:${port}` },
        );
        expect(exactPortStatus).toBe(200);
      },
    );
  });

  it('blocks foreign Host + matching Origin (DNS rebinding) when auth is off unless in ALLOWED_HOSTS', async () => {
    await startTestServer(
      {
        TRUST_PROXY_AUTH: undefined,
        ADMIN_PASSWORD_HASH: undefined,
        ALLOWED_HOSTS: undefined,
        DEMO_MODE: 'true',
      },
      async (baseUrl, wsBaseUrl) => {
        const port = new URL(baseUrl).port;
        const rebindHost = `evil.attacker.example:${port}`;
        const rebindOrigin = `http://${rebindHost}`;

        const httpGetRes = await rawHttpRequest(baseUrl, 'GET', '/api/config', {
          Host: rebindHost,
          Origin: rebindOrigin,
        });
        expect(httpGetRes.status).toBe(403);

        const httpPostRes = await rawHttpRequest(
          baseUrl,
          'POST',
          '/api/mode',
          { Host: rebindHost, Origin: rebindOrigin, 'Content-Type': 'application/json' },
          JSON.stringify({ demoMode: true }),
        );
        expect(httpPostRes.status).toBe(403);

        const wsRes = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Host: rebindHost, Origin: rebindOrigin },
        );
        expect(wsRes).toBe(403);
      },
    );

    await startTestServer(
      {
        TRUST_PROXY_AUTH: undefined,
        ADMIN_PASSWORD_HASH: undefined,
        ALLOWED_HOSTS: 'my-homelab.local',
        DEMO_MODE: 'true',
      },
      async (baseUrl, wsBaseUrl) => {
        const port = new URL(baseUrl).port;
        const allowedHost = `my-homelab.local:${port}`;
        const allowedOrigin = `http://${allowedHost}`;

        const httpRes = await rawHttpRequest(baseUrl, 'GET', '/api/config', {
          Host: allowedHost,
        });
        expect(httpRes.status).toBe(200);

        const wsRes = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Host: allowedHost, Origin: allowedOrigin },
        );
        expect(wsRes).toBe(200);

        const localhostRes = await rawHttpRequest(baseUrl, 'GET', '/api/config', {
          Host: `localhost:${port}`,
        });
        expect(localhostRes.status).toBe(200);
      },
    );
  });

  it('enforces Origin check on non-GET HTTP requests including /api/files/upload and /api/auth/login', async () => {
    const hash = hashPasswordScrypt('test-secret');
    await startTestServer(
      { ADMIN_PASSWORD_HASH: hash, DEMO_MODE: 'true' },
      async (baseUrl) => {
        const badLogin = await rawHttpRequest(
          baseUrl,
          'POST',
          '/api/auth/login',
          { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
          JSON.stringify({ password: 'test-secret' }),
        );
        expect(badLogin.status).toBe(403);

        const wrongPortLogin = await rawHttpRequest(
          baseUrl,
          'POST',
          '/api/auth/login',
          { Origin: 'http://127.0.0.1:9999', 'Content-Type': 'application/json' },
          JSON.stringify({ password: 'test-secret' }),
        );
        expect(wrongPortLogin.status).toBe(403);

        // Even before auth/pin checks, non-GET upload with foreign Origin must be rejected
        const badUpload = await rawHttpRequest(
          baseUrl,
          'POST',
          '/api/files/upload?serverId=cloud-node&path=/tmp&filename=x.txt',
          { Origin: 'http://127.0.0.1:9999', 'Content-Type': 'text/plain' },
          'hello',
        );
        expect(badUpload.status).toBe(403);
      },
    );
  });

  it('requires exact origin entries in ALLOWED_ORIGINS and supports Vite dev proxy Host forwarding', async () => {
    await startTestServer(
      {
        ADMIN_PASSWORD_HASH: undefined,
        TRUST_PROXY_AUTH: undefined,
        ALLOWED_ORIGINS: 'https://dash.example.com:8443,dash.example.com',
        DEMO_MODE: 'true',
      },
      async (baseUrl, wsBaseUrl) => {
        const exactOk = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: 'https://dash.example.com:8443' },
        );
        expect(exactOk).toBe(200);

        const hostnameOnlyMustNotMatch = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: 'http://dash.example.com:9000' },
        );
        expect(hostnameOnlyMustNotMatch).toBe(403);

        const wrongScheme = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: 'http://dash.example.com:8443' },
        );
        expect(wrongScheme).toBe(403);

        const wrongPort = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: 'https://dash.example.com:9000' },
        );
        expect(wrongPort).toBe(403);

        const missingPort = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Origin: 'https://dash.example.com' },
        );
        expect(missingPort).toBe(403);

        // Simulated Vite dev proxy (changeOrigin: false preserves Host: localhost:5173 + Origin: http://localhost:5173)
        const vitePost = await rawHttpRequest(
          baseUrl,
          'POST',
          '/api/mode',
          { Host: 'localhost:5173', Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
          JSON.stringify({ demoMode: true }),
        );
        expect(vitePost.status).toBe(200);

        const viteWs = await probeWsStatus(
          `${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`,
          { Host: 'localhost:5173', Origin: 'http://localhost:5173' },
        );
        expect(viteWs).toBe(200);
      },
    );
  });
});

function formatKnownHostEntryPublicPart(privateKeyPem: string): {
  keyType: string;
  base64Key: string;
  fingerprint: string;
} {
  const parsed = sshUtils.parseKey(privateKeyPem);
  if (parsed instanceof Error) {
    throw parsed;
  }
  const pubBuf = parsed.getPublicSSH();
  const typeLen = pubBuf.readUInt32BE(0);
  const keyType = pubBuf.subarray(4, 4 + typeLen).toString('utf8');
  const fingerprint = `SHA256:${crypto.createHash('sha256').update(pubBuf).digest('base64').replace(/=+$/, '')}`;
  return {
    keyType,
    base64Key: pubBuf.toString('base64'),
    fingerprint,
  };
}

function makeHashedKnownHostPattern(plainHostPattern: string): string {
  const salt = crypto.randomBytes(20);
  const hmac = crypto.createHmac('sha1', salt).update(plainHostPattern, 'utf8').digest();
  return `|1|${salt.toString('base64')}|${hmac.toString('base64')}`;
}

async function startMockSshServer(
  hostPrivateKeyPem: string,
  options?: { forwardOverrides?: Record<string, { host: string; port: number }> },
): Promise<{ host: string; port: number; close: () => Promise<void> }> {
  const activeSockets = new Set<net.Socket>();
  const sshServer = new SshServer({ hostKeys: [hostPrivateKeyPem] }, (client) => {
    client.on('error', () => {
      // Ignore client-side handshake/disconnect errors in mock SSH server
    });
    client.on('authentication', (ctx) => {
      ctx.accept();
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (acceptExec) => {
          const stream = acceptExec();
          stream.write('ok-ssh\n');
          stream.exit(0);
          stream.end();
        });
      });
      client.on('tcpip', (accept, reject, info) => {
        const mapped = options?.forwardOverrides?.[info.destIP] ?? {
          host: info.destIP,
          port: info.destPort,
        };
        const upstream = net.connect(mapped.port, mapped.host, () => {
          activeSockets.add(upstream);
          const channel = accept();
          channel.pipe(upstream);
          upstream.pipe(channel);
          upstream.on('close', () => {
            activeSockets.delete(upstream);
            try {
              channel.close();
            } catch {
              // ignore
            }
          });
          channel.on('close', () => {
            upstream.destroy();
          });
        });
        upstream.on('error', () => {
          try {
            reject();
          } catch {
            // ignore
          }
        });
      });
    });
  });

  await new Promise<void>((resolve) => sshServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = sshServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected TCP address for mock SSH server');

  return {
    host: '127.0.0.1',
    port: addr.port,
    close: async () => {
      for (const s of activeSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => sshServer.close(() => resolve()));
    },
  };
}

let sshTestCounter = 0;
function makeSshServerConfig(
  overrides: Partial<ServerConfig['ssh']> & { id?: string; jumpHost?: string },
): ServerConfig {
  const id = overrides.id ?? `ssh-test-${++sshTestCounter}`;
  return {
    id,
    name: id,
    hostname: id,
    tailscaleIp: overrides.host || '127.0.0.1',
    metricsMode: 'ssh-linux',
    ssh: {
      enabled: true,
      host: overrides.host || '127.0.0.1',
      port: overrides.port ?? 22,
      username: overrides.username || 'ops',
      privateKeyPath: overrides.privateKeyPath,
      jumpHost: overrides.jumpHost,
    },
  };
}

describe('Phase 1 Security Hardening — Finding 4: SSH Host Key Verification (known_hosts)', () => {
  it('rejects unknown and mismatched SSH host keys with SHA256 fingerprint and remediation instructions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-known-hosts-'));
    const clientKeys = sshUtils.generateKeyPairSync('ed25519');
    const hostKeysA = sshUtils.generateKeyPairSync('ed25519');
    const hostKeysB = sshUtils.generateKeyPairSync('ed25519');
    const clientKeyPath = path.join(tmpDir, 'id_ed25519');
    const knownHostsPath = path.join(tmpDir, 'known_hosts');
    fs.writeFileSync(clientKeyPath, clientKeys.private, { mode: 0o600 });
    fs.writeFileSync(knownHostsPath, '');

    const pubA = formatKnownHostEntryPublicPart(hostKeysA.private);
    const pubB = formatKnownHostEntryPublicPart(hostKeysB.private);
    const srv = await startMockSshServer(hostKeysA.private);

    try {
      await withEnv(
        {
          HOMELAB_KNOWN_HOSTS: knownHostsPath,
          HOMELAB_SSH_KEY: undefined,
          SSH_STRICT_HOST_KEY: undefined,
        },
        async () => {
          // 1. Unknown key must fail and display SHA256 fingerprint + instructions
          const unknownCfg = makeSshServerConfig({
            host: srv.host,
            port: srv.port,
            privateKeyPath: clientKeyPath,
          });
          let unknownErrMsg = '';
          try {
            await execSshCommand(unknownCfg, 'echo hi');
          } catch (err) {
            unknownErrMsg = err instanceof Error ? err.message : String(err);
          }
          expect(unknownErrMsg).toContain(pubA.fingerprint);
          expect(unknownErrMsg.toLowerCase()).toMatch(/known_hosts|ssh-keyscan/);

          // 2. Changed/mismatched key (known_hosts has keyB for [host]:port, server presents keyA) must fail loudly
          fs.writeFileSync(knownHostsPath, `[127.0.0.1]:${srv.port} ${pubB.keyType} ${pubB.base64Key}\n`);
          closeAllPooledSshClients();
          const changedCfg = makeSshServerConfig({
            host: srv.host,
            port: srv.port,
            privateKeyPath: clientKeyPath,
          });
          let changedErrMsg = '';
          try {
            await execSshCommand(changedCfg, 'echo hi');
          } catch (err) {
            changedErrMsg = err instanceof Error ? err.message : String(err);
          }
          expect(changedErrMsg).toContain(pubA.fingerprint);
          expect(changedErrMsg.toLowerCase()).toMatch(/mismatch|changed|ssh-keygen/);
        },
      );
    } finally {
      closeAllPooledSshClients();
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('accepts matching [host]:port and hashed |1|salt|hmac known_hosts entries, and honors SSH_STRICT_HOST_KEY=false', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-known-hosts-ok-'));
    const clientKeys = sshUtils.generateKeyPairSync('ed25519');
    const hostKeys = sshUtils.generateKeyPairSync('ed25519');
    const clientKeyPath = path.join(tmpDir, 'id_ed25519');
    const knownHostsPath = path.join(tmpDir, 'known_hosts');
    fs.writeFileSync(clientKeyPath, clientKeys.private, { mode: 0o600 });

    const pub = formatKnownHostEntryPublicPart(hostKeys.private);
    const srv = await startMockSshServer(hostKeys.private);
    const hostPortPattern = `[127.0.0.1]:${srv.port}`;

    try {
      // Plain [host]:port entry
      fs.writeFileSync(knownHostsPath, `${hostPortPattern} ${pub.keyType} ${pub.base64Key}\n`);
      await withEnv(
        { HOMELAB_KNOWN_HOSTS: knownHostsPath, SSH_STRICT_HOST_KEY: undefined },
        async () => {
          const cfg = makeSshServerConfig({
            host: srv.host,
            port: srv.port,
            privateKeyPath: clientKeyPath,
          });
          const out = await execSshCommand(cfg, 'echo hi');
          expect(out.trim()).toBe('ok-ssh');
        },
      );
      closeAllPooledSshClients();

      // Hashed |1|salt|hmac entry for [host]:port
      const hashedPattern = makeHashedKnownHostPattern(hostPortPattern);
      fs.writeFileSync(knownHostsPath, `${hashedPattern} ${pub.keyType} ${pub.base64Key}\n`);
      await withEnv(
        { HOMELAB_KNOWN_HOSTS: knownHostsPath, SSH_STRICT_HOST_KEY: undefined },
        async () => {
          const cfg = makeSshServerConfig({
            host: srv.host,
            port: srv.port,
            privateKeyPath: clientKeyPath,
          });
          const out = await execSshCommand(cfg, 'echo hi');
          expect(out.trim()).toBe('ok-ssh');
        },
      );
      closeAllPooledSshClients();

      // Explicit SSH_STRICT_HOST_KEY=false opt-out with empty known_hosts
      fs.writeFileSync(knownHostsPath, '');
      await withEnv(
        { HOMELAB_KNOWN_HOSTS: knownHostsPath, SSH_STRICT_HOST_KEY: 'false' },
        async () => {
          const cfg = makeSshServerConfig({
            host: srv.host,
            port: srv.port,
            privateKeyPath: clientKeyPath,
          });
          const out = await execSshCommand(cfg, 'echo hi');
          expect(out.trim()).toBe('ok-ssh');
        },
      );
    } finally {
      closeAllPooledSshClients();
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('verifies host keys across ProxyJump tunnels (both jump host and target host)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-known-hosts-jump-'));
    const clientKeys = sshUtils.generateKeyPairSync('ed25519');
    const jumpHostKeys = sshUtils.generateKeyPairSync('ed25519');
    const targetHostKeys = sshUtils.generateKeyPairSync('ed25519');
    const clientKeyPath = path.join(tmpDir, 'id_ed25519');
    const knownHostsPath = path.join(tmpDir, 'known_hosts');
    fs.writeFileSync(clientKeyPath, clientKeys.private, { mode: 0o600 });

    const jumpPub = formatKnownHostEntryPublicPart(jumpHostKeys.private);
    const targetPub = formatKnownHostEntryPublicPart(targetHostKeys.private);

    const targetSrv = await startMockSshServer(targetHostKeys.private);
    // Reserve target-internal hostname that resolves locally via jumpServer forwardOverrides
    const targetAliasHost = 'target.invalid';
    const jumpSrv = await startMockSshServer(jumpHostKeys.private, {
      forwardOverrides: {
        [targetAliasHost]: { host: '127.0.0.1', port: targetSrv.port },
      },
    });

    const jumpCfg = makeSshServerConfig({
      id: `jump-node-${++sshTestCounter}`,
      host: '127.0.0.1',
      port: jumpSrv.port,
      privateKeyPath: clientKeyPath,
    });
    const targetCfg = makeSshServerConfig({
      id: `target-node-${++sshTestCounter}`,
      host: targetAliasHost,
      port: targetSrv.port,
      privateKeyPath: clientKeyPath,
      jumpHost: jumpCfg.id,
    });

    try {
      setSshClusterServers([jumpCfg, targetCfg]);

      // 1. Trust ONLY jump host -> target host behind ProxyJump must STILL be rejected with target fingerprint
      fs.writeFileSync(knownHostsPath, `[127.0.0.1]:${jumpSrv.port} ${jumpPub.keyType} ${jumpPub.base64Key}\n`);
      await withEnv(
        { HOMELAB_KNOWN_HOSTS: knownHostsPath, SSH_STRICT_HOST_KEY: undefined },
        async () => {
          let errMsg = '';
          try {
            await execSshCommand(targetCfg, 'echo jump-test');
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
          }
          expect(errMsg).toContain(targetPub.fingerprint);
          expect(errMsg.toLowerCase()).toMatch(/known_hosts|ssh-keyscan/);
        },
      );
      closeAllPooledSshClients();

      // 2. Trust BOTH jump host and target host -> ProxyJump succeeds!
      fs.writeFileSync(
        knownHostsPath,
        [
          `[127.0.0.1]:${jumpSrv.port} ${jumpPub.keyType} ${jumpPub.base64Key}`,
          `[${targetAliasHost}]:${targetSrv.port} ${targetPub.keyType} ${targetPub.base64Key}`,
        ].join('\n') + '\n',
      );
      await withEnv(
        { HOMELAB_KNOWN_HOSTS: knownHostsPath, SSH_STRICT_HOST_KEY: undefined },
        async () => {
          const out = await execSshCommand(targetCfg, 'echo jump-test');
          expect(out.trim()).toBe('ok-ssh');
        },
      );
    } finally {
      closeAllPooledSshClients();
      setSshClusterServers([]);
      await jumpSrv.close();
      await targetSrv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('distinguishes port 22 bare hosts from non-22 [host]:port entries and blocks @revoked keys', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-kh-unit-'));
    const hostKeys = sshUtils.generateKeyPairSync('ed25519');
    const parsed = sshUtils.parseKey(hostKeys.private);
    if (parsed instanceof Error) throw parsed;
    const keyBuf = parsed.getPublicSSH();
    const pub = formatKnownHostEntryPublicPart(hostKeys.private);
    const khPath = path.join(tmpDir, 'known_hosts');

    try {
      fs.writeFileSync(
        khPath,
        [
          `10.0.0.5 ${pub.keyType} ${pub.base64Key}`,
          `@revoked 10.0.0.99 ${pub.keyType} ${pub.base64Key}`,
        ].join('\n') + '\n',
      );

      expect(verifySshHostKey('10.0.0.5', 22, keyBuf, [khPath]).trusted).toBe(true);
      expect(verifySshHostKey('10.0.0.5', 2222, keyBuf, [khPath]).trusted).toBe(false);
      const revokedRes = verifySshHostKey('10.0.0.99', 22, keyBuf, [khPath]);
      expect(revokedRes.trusted).toBe(false);
      if (!revokedRes.trusted) {
        expect(revokedRes.error.reason).toBe('revoked');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Phase 1 Security Hardening — Finding 5: Per-IP Auth & Terminal PIN Rate Limiting', () => {
  it('locks /api/auth/login after 5 failures per IP within 15 minutes (429) and ignores X-Forwarded-For spoofing', async () => {
    const hash = hashPasswordScrypt('correct-password');
    await startTestServer(
      { ADMIN_PASSWORD_HASH: hash, DEMO_MODE: 'true' },
      async (baseUrl) => {
        for (let attempt = 1; attempt <= 5; attempt++) {
          const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': `203.0.113.${attempt}`,
            },
            body: JSON.stringify({ password: 'wrong-password' }),
          });
          expect(res.status).toBe(401);
        }

        // 6th attempt even with correct password and spoofed X-Forwarded-For must be rate limited (429)
        const lockedRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.99',
          },
          body: JSON.stringify({ password: 'correct-password' }),
        });
        expect(lockedRes.status).toBe(429);
        expect(Number(lockedRes.headers.get('retry-after'))).toBeGreaterThan(0);
      },
    );
  });

  it('shares PIN rate limiting across /api/pin/verify, /api/files/*, and /ws/ssh (5 failures -> 429 / close)', async () => {
    await startTestServer(
      { HOMELAB_TERMINAL_PIN: '9988', DEMO_MODE: 'true' },
      async (baseUrl, wsBaseUrl) => {
        // 2 failures on /api/pin/verify
        for (let i = 0; i < 2; i++) {
          const verifyRes = await fetch(`${baseUrl}/api/pin/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin: '0000' }),
          });
          expect(verifyRes.status).toBe(200);
          expect((await verifyRes.json()) as { valid: boolean }).toEqual({ valid: false });
        }

        // 2 failures on file routes (/api/files/list and /api/files/read)
        const listFail = await fetch(`${baseUrl}/api/files/list?serverId=cloud-node`, {
          headers: { 'X-Terminal-Pin': '0000' },
        });
        expect(listFail.status).toBe(401);

        const readFail = await fetch(`${baseUrl}/api/files/read?serverId=cloud-node&path=/etc/hostname`, {
          headers: { 'X-Terminal-Pin': '0000' },
        });
        expect(readFail.status).toBe(401);

        // 5th failure on /ws/ssh closes with 1008
        const wsFifthCode = await new Promise<number>((resolve, reject) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws/ssh?serverId=cloud-node&pin=0000`);
          ws.on('close', (code) => resolve(code));
          ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
          ws.on('error', reject);
        });
        expect(wsFifthCode).toBe(1008);

        // 6th attempt must be rate-limited across ALL PIN surfaces (even with correct PIN!)
        const lockedVerify = await fetch(`${baseUrl}/api/pin/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: '9988' }),
        });
        expect(lockedVerify.status).toBe(429);

        const lockedFile = await fetch(`${baseUrl}/api/files/list?serverId=cloud-node`, {
          headers: { 'X-Terminal-Pin': '9988' },
        });
        expect(lockedFile.status).toBe(429);

        const lockedWsStatus = await probeWsStatus(`${wsBaseUrl}/ws/ssh?serverId=cloud-node&pin=9988`, {});
        expect(lockedWsStatus).toBe(429);
      },
    );
  });

  it('expires failures after 15 minutes and resets failure count on successful verification', () => {
    let clock = 1_000_000;
    const limiter = new AuthRateLimiter({ now: () => clock });
    const ip = '100.85.121.99';

    for (let i = 0; i < 4; i++) {
      expect(limiter.recordFailure('pin', ip).limited).toBe(false);
    }
    expect(limiter.check('pin', ip).limited).toBe(false);
    // 5th failure locks the bucket
    const locked = limiter.recordFailure('pin', ip);
    expect(locked.limited).toBe(true);
    expect(locked.retryAfterSeconds).toBe(Math.ceil(DEFAULT_RATE_LIMIT_WINDOW_MS / 1000));

    // After 15 minutes elapse, the limit expires
    clock += DEFAULT_RATE_LIMIT_WINDOW_MS;
    expect(limiter.check('pin', ip).limited).toBe(false);

    // 3 failures followed by reset clears the counter
    limiter.recordFailure('login', ip);
    limiter.recordFailure('login', ip);
    limiter.recordFailure('login', ip);
    limiter.reset('login', ip);
    expect(limiter.check('login', ip).remaining).toBe(5);
  });
});
