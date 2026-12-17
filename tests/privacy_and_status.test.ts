import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, ContainerInfo, SanitizedHomelabConfig } from '../shared/types.js';
import { buildPrivacyRedactor, classifySyntheticIp } from '../client/src/utils/privacy.js';
import {
  formatConnectionPathLabel,
  formatRelativeTimestamp,
  getServiceHealthPresentation,
} from '../client/src/utils/health.js';
import { buildWsUrl } from '../client/src/utils/wsUrl.js';

const privateConfig = {
  brand: { name: 'acme-lab', subtitle: 'x', defaultBackdrop: 'graphite', showMascots: false },
  integrations: {},
  apps: [],
  flows: [],
  servers: [
    {
      id: 'srv-a',
      name: 'garage-box',
      hostname: 'garage-box.internal',
      tailscaleIp: '100.101.102.103',
      lanIp: '192.168.50.7',
      sshUsername: 'jdoe',
      metricsMode: 'ssh-linux',
    },
    {
      id: 'srv-b',
      name: 'pocket-phone',
      hostname: 'pocket-phone',
      tailscaleIp: '100.101.102.104',
      sshUsername: 'u0_a321',
      metricsMode: 'ssh-termux',
    },
  ],
  tailscale: {
    tailnetName: 'tail1234.ts.net',
    peers: [
      { id: 'srv-a', name: 'garage-box', tailscaleIp: '100.101.102.103', os: 'linux', role: 'Server' },
      { id: 'p1', name: 'family-laptop', tailscaleIp: '100.101.102.150', lanIp: '10.0.0.9', os: 'macOS', role: 'Client' },
    ],
    routes: [],
  },
} as unknown as SanitizedHomelabConfig;

describe('Privacy Mode redaction invariants', () => {
  it('maps addresses to documentation ranges deterministically and keeps loopback', () => {
    expect(classifySyntheticIp('127.0.0.1')).toBe('127.0.0.1');
    expect(classifySyntheticIp('::1')).toBe('::1');
    expect(classifySyntheticIp('100.90.1.2')).toMatch(/^100\.64\.0\.\d+$/);
    expect(classifySyntheticIp('192.168.1.20')).toMatch(/^192\.0\.2\.\d+$/);
    expect(classifySyntheticIp('10.4.4.4')).toMatch(/^192\.0\.2\.\d+$/);
    expect(classifySyntheticIp('172.20.0.3')).toMatch(/^192\.0\.2\.\d+$/);
    expect(classifySyntheticIp('172.32.0.3')).toMatch(/^198\.51\.100\.\d+$/);
    expect(classifySyntheticIp('8.8.4.4')).toMatch(/^198\.51\.100\.\d+$/);
    expect(classifySyntheticIp('2a01:4f8::1')).toMatch(/^2001:db8::[0-9a-f]+$/);
    expect(classifySyntheticIp('8.8.4.4')).toBe(classifySyntheticIp('8.8.4.4'));
  });

  it('removes every configured identifier from free text, including terminal prompts', () => {
    const r = buildPrivacyRedactor(privateConfig);
    const esc = String.fromCharCode(27);
    const line = [
      'ssh jdoe@garage-box.internal (100.101.102.103 / 192.168.50.7)',
      `${esc}[01;32mjdoe@garage-box:~$ ls /home/jdoe/projects`,
      'peer family-laptop at 100.101.102.150 lan 10.0.0.9 via garage-box.tail1234.ts.net',
      'termux u0_a321@pocket-phone',
      'brand acme-lab',
    ].join('\n');
    const out = r.redactText(line);
    for (const secret of [
      'jdoe',
      'garage-box',
      '100.101.102.103',
      '192.168.50.7',
      'family-laptop',
      '100.101.102.150',
      '10.0.0.9',
      'tail1234',
      'u0_a321',
      'pocket-phone',
      'acme-lab',
    ]) {
      expect(out, `leaked ${secret}`).not.toContain(secret);
    }
    expect(out).toContain('/home/admin/projects');
    expect(out).toContain(`${esc}[01;32madmin@`);
    expect(out).toContain('.example.ts.net');
  });

  it('assigns stable aliases to hosts, peers and users', () => {
    const r = buildPrivacyRedactor(privateConfig);
    expect(r.redactHostName('srv-a', 'garage-box')).toBe('cloud-arm-01');
    expect(r.redactHostName('srv-b')).toBe('edge-node-02');
    expect(r.redactHostName(undefined, 'family-laptop')).toBe('peer-01');
    expect(r.redactHostName(undefined, 'unknown-thing')).toBe('peer-02');
    expect(r.redactHostName(undefined, 'unknown-thing')).toBe('peer-02');
    expect(r.redactHostName()).toBe('node-01');
    expect(r.redactIp('100.101.102.103')).toBe('100.64.0.10');
    expect(r.redactIp('192.168.50.7')).toBe('192.0.2.10');
    expect(r.redactIp('')).toBe('');
    expect(r.redactUser('jdoe')).toBe('admin');
    expect(r.redactUser('u0_a321')).toBe('edge');
    expect(r.redactUser('someone-else')).toBe('admin');
    expect(r.redactUser()).toBe('admin');
    expect(r.redactRelay('fra')).toBe('rel');
    expect(r.redactRelay()).toBe('');
  });

  it('masks subnets while keeping prefix length and wildcard routes', () => {
    const r = buildPrivacyRedactor(null);
    expect(r.redactNetworkOnly('route 192.168.7.0/24')).toMatch(/^route 192\.0\.2\.0\/24$/);
    expect(r.redactNetworkOnly('host 192.168.7.9/32')).toMatch(/^host 192\.0\.2\.\d+\/32$/);
    expect(r.redactNetworkOnly('exit 0.0.0.0/0 and 127.0.0.1/8')).toBe('exit 0.0.0.0/0 and 127.0.0.1/8');
    expect(r.redactNetworkOnly('v6 fe80:0:0:0:1:2:3:4 and ::1')).toMatch(/^v6 2001:db8::[0-9a-f]+ and ::1$/);
    expect(r.redactNetworkOnly('')).toBe('');
  });

  it('redacts cloud resource identifiers and contact details', () => {
    const r = buildPrivacyRedactor(null);
    expect(r.redactText('arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc')).toBe(
      'arn:aws:service:region:000000000000:redacted',
    );
    expect(r.redactText('projects/my-gcp-proj-42/zones/x')).toBe('projects/redacted-project/zones/x');
    expect(r.redactText('mail ops@personal.example.org')).toBe('mail admin@example.com');
    expect(r.redactText('host box.local user@box.local')).toContain('user@box.local');
    expect(r.redactText('')).toBe('');
  });

  it('redacts nested objects, including identifier-shaped keys, without touching non-strings', () => {
    const r = buildPrivacyRedactor(privateConfig);
    const value = {
      'garage-box': { ip: '100.101.102.103', ports: [22, 443], up: true, note: null },
      '192.168.50.7': ['jdoe@garage-box.internal'],
    };
    const out = r.redactObject(value);
    const serialized = JSON.stringify(out);
    expect(serialized).not.toMatch(/garage-box|100\.101\.102\.103|192\.168\.50\.7|jdoe/);
    expect(serialized).toContain('[22,443]');
    expect(serialized).toContain('"up":true');
    expect(serialized).toContain('"note":null');
  });

  it('never produces navigable links while enabled', () => {
    const r = buildPrivacyRedactor(privateConfig);
    expect(r.enabled).toBe(true);
    expect(r.redactUrl('http://100.101.102.103:8080/admin')).not.toContain('100.101.102.103');
    expect(r.redactPath('/home/jdoe/.ssh')).toBe('/home/admin/.ssh');
    expect(r.redactUrl()).toBe('');
    expect(r.redactPath()).toBe('');
    const extra = vi.fn();
    const props = r.linkProps('http://garage-box.internal', extra);
    expect(props.href).toBe('#redacted');
    expect(props.target).toBeUndefined();
    const event = { preventDefault: vi.fn() } as unknown as Parameters<NonNullable<typeof props.onClick>>[0];
    props.onClick?.(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(extra).toHaveBeenCalledWith(event);
    expect(r.redactBrandSubtitle('anything')).toBe('Mesh Control');
  });
});

describe('Service health presentation', () => {
  const app: AppConfig = {
    id: 'svc',
    name: 'Svc',
    description: 'A service',
    category: 'productivity',
    serverId: 'srv-a',
    url: 'http://127.0.0.1:1',
    icon: 'box',
    accent: 'sky',
  };
  const checkedAt = '2026-01-01T00:00:00Z';

  it('renders each probed state with a non-colour label and a default reason', () => {
    const cases = [
      ['healthy', 'Healthy', 'Reachable · Telemetry OK'],
      ['basic', 'No API', 'HTTP reachable · Optional API key unset'],
      ['degraded', 'Degraded', 'Reachable · Telemetry error'],
      ['unreachable', 'Unreachable', 'Connection failed'],
      ['offline', 'Offline', 'Host offline'],
    ] as const;
    for (const [state, label, reason] of cases) {
      const p = getServiceHealthPresentation(app, { appId: 'svc', state, reachable: null, checkedAt });
      expect([p.state, p.label, p.reason], state).toEqual([state, label, reason]);
    }
    const probed = getServiceHealthPresentation(
      app,
      { appId: 'svc', state: 'healthy', reachable: false, reason: 'HTTP 204', checkedAt },
      undefined,
      undefined,
      false,
    );
    expect([probed.state, probed.reason]).toEqual(['healthy', 'HTTP 204']);
  });

  it('falls back to host and container state before the first probe completes', () => {
    const offline = getServiceHealthPresentation(app, undefined, undefined, undefined, false);
    expect([offline.state, offline.label, offline.reason]).toEqual(['offline', 'Offline', 'Host offline']);
    const container: ContainerInfo = {
      id: 'c',
      name: 'svc',
      serverId: 'srv-a',
      image: 'svc:1',
      state: 'exited',
      status: 'Exited (1) 2 minutes ago',
      health: 'none',
      ports: [],
      networks: [],
      mounts: [],
      cpuPercent: null,
      memoryUsedMb: null,
      memoryLimitMb: null,
    };
    const exited = getServiceHealthPresentation(app, undefined, undefined, container);
    expect([exited.state, exited.reason]).toEqual(['unreachable', 'Exited (1) 2 minutes ago']);
    const running = getServiceHealthPresentation(app, undefined, undefined, { ...container, state: 'running', status: 'Up 3 hours' });
    expect([running.state, running.summary]).toEqual(['basic', 'A service']);
    const unknown = getServiceHealthPresentation(app);
    expect([unknown.state, unknown.reason]).toEqual(['degraded', 'Awaiting probe']);
  });

  it('summarises telemetry metrics for healthy apps and failure reasons for unavailable ones', () => {
    const withInsight: AppConfig = { ...app, insightConfig: { type: 'immich' } };
    const ok = getServiceHealthPresentation(
      withInsight,
      { appId: 'svc', state: 'healthy', reachable: true, statusCode: 200, checkedAt },
      {
        appId: 'svc',
        status: 'ok',
        summary: 'fine',
        metrics: [
          { label: 'Photos', value: '1,204' },
          { label: 'Videos', value: '88' },
          { label: 'Users', value: '3' },
        ],
        updatedAt: checkedAt,
      },
    );
    expect(ok.summary).toBe('1,204 photos · 88 videos');
    const down = getServiceHealthPresentation(withInsight, {
      appId: 'svc',
      state: 'unreachable',
      reachable: false,
      reason: 'ECONNREFUSED',
      checkedAt,
    });
    expect([down.label, down.summary]).toEqual(['Unreachable', 'ECONNREFUSED']);
    const docker = getServiceHealthPresentation(withInsight, {
      appId: 'svc',
      state: 'healthy',
      reachable: null,
      probeSource: 'docker',
      checkedAt,
    });
    expect([docker.reason, docker.summary]).toEqual(['Healthy via Docker', 'A service']);
  });
});

describe('Status label formatting', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('labels every connection path and flags fallbacks', () => {
    expect(formatConnectionPathLabel('direct')).toEqual({ label: 'Direct', isFallback: false });
    expect(formatConnectionPathLabel('lan')).toEqual({ label: 'LAN', isFallback: true });
    expect(formatConnectionPathLabel('local')).toEqual({ label: 'Local', isFallback: false });
    expect(formatConnectionPathLabel('docker-tcp')).toEqual({ label: 'Docker TCP', isFallback: true });
    expect(formatConnectionPathLabel('fallback:beszel')).toEqual({ label: 'Beszel Fallback', isFallback: true });
    expect(formatConnectionPathLabel('jump:bastion')).toEqual({ label: 'Via bastion', isFallback: true });
    expect(formatConnectionPathLabel('custom')).toEqual({ label: 'custom', isFallback: false });
    expect(formatConnectionPathLabel(undefined, 'bastion')).toEqual({ label: 'Jump bastion', isFallback: true });
    expect(formatConnectionPathLabel()).toBeNull();
  });

  it('formats relative timestamps and rejects invalid or future skew', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-10T12:00:00Z'));
    expect(formatRelativeTimestamp()).toBeNull();
    expect(formatRelativeTimestamp('not a date')).toBeNull();
    expect(formatRelativeTimestamp('2026-01-10T12:00:30Z')).toBe('0s ago');
    expect(formatRelativeTimestamp('2026-01-10T11:59:15Z')).toBe('45s ago');
    expect(formatRelativeTimestamp('2026-01-10T11:50:00Z')).toBe('10m ago');
    expect(formatRelativeTimestamp('2026-01-10T07:00:00Z')).toBe('5h ago');
    expect(formatRelativeTimestamp('2026-01-07T12:00:00Z')).toBe('3d ago');
  });

  it('builds same-origin WebSocket URLs that keep the demo sandbox flag and drop empty params', () => {
    vi.stubGlobal('window', { location: { protocol: 'https:', host: 'lab.example:8443', search: '?demo=1' } });
    const url = new URL(buildWsUrl('/ws/logs', { serverId: 'a b', tail: 200, empty: '', missing: undefined }));
    expect(url.protocol).toBe('wss:');
    expect(url.host).toBe('lab.example:8443');
    expect(url.pathname).toBe('/ws/logs');
    expect(url.searchParams.get('demo')).toBe('1');
    expect(url.searchParams.get('serverId')).toBe('a b');
    expect(url.searchParams.get('tail')).toBe('200');
    expect(url.searchParams.has('empty')).toBe(false);
    expect(url.searchParams.has('missing')).toBe(false);

    vi.stubGlobal('window', { location: { protocol: 'http:', host: 'localhost:3000', search: '' } });
    const plain = new URL(buildWsUrl('/ws/terminal', {}));
    expect(plain.protocol).toBe('ws:');
    expect(plain.searchParams.has('demo')).toBe(false);
  });
});
