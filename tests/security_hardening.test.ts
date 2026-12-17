import http, { type IncomingMessage } from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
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
