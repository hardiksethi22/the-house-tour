import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig, HomelabConfig } from '../shared/types.js';
import { resolveContainerNetworkMode } from '../client/src/components/ContainerDetailDrawer.js';
import { selectDockApps } from '../client/src/components/OverviewLaunchBoard.js';
import {
  createSessionToken,
  hashPasswordScrypt,
  revokeSessionToken,
  verifySessionToken,
} from '../server/auth.js';
import { evaluateFirewallPosture } from '../server/collectors/securityAudit/firewallCheck.js';
import { validateRegistryTokenRealm } from '../server/imageUpdates.js';
import { createAppRuntime } from '../server/index.js';
import { stripTrailingLogRedirect } from '../server/jobs.js';

function makeApp(id: string, featured = false): AppConfig {
  return {
    id,
    name: id,
    description: id,
    category: 'productivity',
    serverId: 'srv-1',
    url: `http://100.64.0.10:8080/${id}`,
    icon: 'box',
    accent: 'sky',
    featured,
  };
}

describe('audit fix regressions', () => {
  const prevPin = process.env.HOMELAB_TERMINAL_PIN;
  const prevPass = process.env.ADMIN_PASSWORD_HASH;
  const prevSelf = process.env.ALLOW_SELF_CONTROL;

  afterEach(() => {
    if (prevPin === undefined) delete process.env.HOMELAB_TERMINAL_PIN;
    else process.env.HOMELAB_TERMINAL_PIN = prevPin;
    if (prevPass === undefined) delete process.env.ADMIN_PASSWORD_HASH;
    else process.env.ADMIN_PASSWORD_HASH = prevPass;
    if (prevSelf === undefined) delete process.env.ALLOW_SELF_CONTROL;
    else process.env.ALLOW_SELF_CONTROL = prevSelf;
  });

  it('blocks unsafe registry token realm SSRF targets while allowing public HTTPS and same-host private registries', async () => {
    expect(await validateRegistryTokenRealm('http://auth.docker.io/token', 'registry-1.docker.io')).toBeNull();
    expect(await validateRegistryTokenRealm('https://user:pass@auth.docker.io/token', 'registry-1.docker.io')).toBeNull();
    expect(await validateRegistryTokenRealm('https://169.254.169.254/latest/meta-data', 'registry-1.docker.io')).toBeNull();
    expect(await validateRegistryTokenRealm('https://100.100.100.200/opc/v2/instance/', 'registry-1.docker.io')).toBeNull();
    expect(await validateRegistryTokenRealm('https://127.0.0.1:5000/token', 'registry-1.docker.io')).toBeNull();
    expect(await validateRegistryTokenRealm('https://10.0.0.5/token', 'registry-1.docker.io')).toBeNull();

    // Same-host private registry token endpoint stays allowed (non-link-local).
    const sameHost = await validateRegistryTokenRealm('https://127.0.0.1:5000/token', '127.0.0.1:5000');
    expect(sameHost?.href).toBe('https://127.0.0.1:5000/token');
  });

  it('revokes logged-out session tokens while leaving other sessions valid', () => {
    process.env.ADMIN_PASSWORD_HASH = hashPasswordScrypt('secret-pass');
    const t1 = createSessionToken('admin');
    const t2 = createSessionToken('admin');
    expect(verifySessionToken(t1).valid).toBe(true);
    expect(verifySessionToken(t2).valid).toBe(true);

    revokeSessionToken(t1);
    expect(verifySessionToken(t1).valid).toBe(false);
    expect(verifySessionToken(t2).valid).toBe(true);
  });

  it('strips only trailing log redirects without truncating chained cron commands', () => {
    expect(stripTrailingLogRedirect('rsync -a /a /b >> /var/log/sync.log 2>&1')).toBe('rsync -a /a /b');
    expect(stripTrailingLogRedirect('cmd1 >> /tmp/a.log && cmd2')).toBe('cmd1 >> /tmp/a.log && cmd2');
    expect(stripTrailingLogRedirect('echo ok > /tmp/out.log')).toBe('echo ok');
  });

  it('prioritizes featured apps in Quick Dock when no pins exist and prefers explicit networkMode', () => {
    const apps = [makeApp('a'), makeApp('b'), makeApp('c', true), makeApp('d', true)];
    expect(selectDockApps(apps, [], 3).map((a) => a.id)).toEqual(['c', 'd', 'a']);
    expect(selectDockApps(apps, ['b'], 3).map((a) => a.id)).toEqual(['b']);

    expect(
      resolveContainerNetworkMode({
        networkMode: 'host',
        restartPolicy: 'unless-stopped',
        networks: ['bridge'],
      }),
    ).toBe('host');
    expect(
      resolveContainerNetworkMode({
        networkMode: undefined,
        restartPolicy: 'host',
        networks: ['host'],
      }),
    ).toBe('host');
  });

  it('emits :firewall:ipv6-disabled matching the security audit runner check', () => {
    const findings = evaluateFirewallPosture({
      serverId: 'node-1',
      nodeLabel: 'node-1',
      layer: 'home-lan',
      ufwStatusRaw: 'Status: active',
      defaultUfwRaw: 'IPV6=no',
      ip6Raw: '2: eth0 inet6 2001:db8:1::1/64 scope global',
      hasWildcardIpv6Listeners: false,
      checkedAt: new Date().toISOString(),
    });
    expect(findings[0]?.id).toBe('node-1:firewall:ipv6-disabled');
  });

  it('enforces PIN on container/stack/jobs routes, blocks self-stop, and validates login/mode/pin payloads', async () => {
    process.env.HOMELAB_TERMINAL_PIN = '2468';
    process.env.ADMIN_PASSWORD_HASH = hashPasswordScrypt('hunter2');
    delete process.env.ALLOW_SELF_CONTROL;

    const config: HomelabConfig = {
      brand: { name: 'Test', subtitle: 'Sub', defaultBackdrop: 'graphite', showMascots: false },
      demoMode: true,
      servers: [
        {
          id: 'srv-1',
          name: 'Node 1',
          hostname: 'node-1',
          role: 'Docker',
          mascot: 'cloud-chan',
          accent: 'sky',
          os: 'Ubuntu',
          arch: 'x86_64',
          tailscaleIp: '100.64.0.10',
          specs: { cores: 2, cpuModel: 'x86_64', memoryGb: 4 },
          docker: { mode: 'ssh' },
          ssh: { host: '100.64.0.10', port: 22, username: 'ops', enabled: true },
          metricsMode: 'ssh-linux',
        },
      ],
      apps: [],
      flows: [],
      integrations: {},
    };
    const runtime = createAppRuntime({
      config,
      configPath: path.resolve(process.cwd(), 'config/config.example.yaml'),
      usingExampleFallback: false,
    });
    const server = runtime.app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const badLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 123 }),
      });
      expect(badLogin.status).toBe(401);

      const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'hunter2' }),
      });
      expect(login.status).toBe(200);
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

      const badMode = await fetch(`${base}/api/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ demoMode: 'yes' }),
      });
      expect(badMode.status).toBe(400);

      const badPinBody = await fetch(`${base}/api/pin/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ pin: 1234 }),
      });
      expect(badPinBody.status).toBe(400);

      // Missing PIN rejected on jobs logs, jobs script, container control, and stack control.
      expect((await fetch(`${base}/api/jobs/logs?serverId=srv-1&kind=cron&target=abc`, { headers: { Cookie: cookie } })).status).toBe(401);
      expect((await fetch(`${base}/api/jobs/script?serverId=srv-1&path=/tmp/run.sh`, { headers: { Cookie: cookie } })).status).toBe(401);
      expect(
        (
          await fetch(`${base}/api/containers/control`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ targets: [{ serverId: 'srv-1', containerName: 'radarr' }], action: 'stop' }),
          })
        ).status,
      ).toBe(401);

      // Even with valid PIN, stopping the dashboard container itself is blocked.
      const selfStop = await fetch(`${base}/api/containers/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'x-terminal-pin': '2468' },
        body: JSON.stringify({ targets: [{ serverId: 'srv-1', containerName: 'the-house-tour' }], action: 'stop' }),
      });
      expect(selfStop.status).toBe(400);

      const selfStackStop = await fetch(`${base}/api/stacks/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'x-terminal-pin': '2468' },
        body: JSON.stringify({ serverId: 'srv-1', stack: 'the-house-tour', action: 'stop' }),
      });
      expect(selfStackStop.status).toBe(400);

      // Logout revokes the session token immediately.
      await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
      expect((await fetch(`${base}/api/config`, { headers: { Cookie: cookie } })).status).toBe(401);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
