import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AdGuardStatsSnapshot,
  ContainerInfo,
  DiagnosticCheckResult,
  DiagnosticsReport,
  HomelabConfig,
  HostTelemetry,
  OverviewPayload,
  ServerConfig,
  SyncthingStatsSnapshot,
} from '../shared/types.js';
import type { HttpProbeResult } from '../server/httpProbe.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';
import { MUTATING_COMMAND, isolateSecrets, makeTempDir, sentSshCommands, sshResult } from './transportMocks.js';

// Transports replaced: SSH exec, the Docker Engine client, DNS resolvers and HTTP probes.
// Every classification rule in diagnostics.ts runs for real.
const mocks = vi.hoisted(() => ({
  execSshRaw: vi.fn(),
  resolve4: vi.fn<(server: string, domain: string) => Promise<string[]>>(),
  listContainers: vi.fn<(opts: unknown) => Promise<Array<{ Id: string; Names?: string[] }>>>(),
  inspect: vi.fn<(id: string) => Promise<Record<string, unknown>>>(),
  probeHttpEndpoint: vi.fn(),
}));

vi.mock('../server/sshClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshClient.js')>()),
  execSshRaw: mocks.execSshRaw,
}));

vi.mock('../server/httpProbe.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/httpProbe.js')>()),
  probeHttpEndpoint: mocks.probeHttpEndpoint,
}));

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  class FakeResolver {
    private servers: string[] = [];
    setServers(servers: string[]): void {
      this.servers = servers;
    }
    resolve4(domain: string): Promise<string[]> {
      return mocks.resolve4(this.servers[0], domain);
    }
  }
  return { ...actual, Resolver: FakeResolver, default: { ...actual, Resolver: FakeResolver } };
});

vi.mock('dockerode', () => {
  class FakeDocker {
    listContainers(opts: unknown) {
      return mocks.listContainers(opts);
    }
    getContainer(id: string) {
      return { inspect: () => mocks.inspect(id) };
    }
  }
  return { default: FakeDocker };
});

const { runHomelabDiagnostics, getLatestDiagnosticsReport } = await import('../server/diagnostics.js');

const ADGUARD_PASSWORD = 'adguard-pa55-SECRET';
const SYNCTHING_KEY = 'syncthing-key-SECRET';

const home = makeServerConfig({
  id: 'home',
  name: 'Home',
  hostname: 'home',
  metricsMode: 'ssh-linux',
  tailscaleIp: '100.64.0.20',
  lanIp: '192.168.1.20',
  ssh: { enabled: true, host: '192.0.2.20', username: 'ops' },
  docker: { mode: 'tcp', host: '192.0.2.20', port: 2375 },
});
const cloud = makeServerConfig({
  id: 'cloud',
  name: 'Cloud',
  hostname: 'cloud',
  metricsMode: 'ssh-linux',
  tailscaleIp: '100.64.0.10',
  ssh: { enabled: true, host: '192.0.2.10', username: 'ops', jumpHost: 'bastion' },
  docker: { mode: 'ssh' },
});
const phone = makeServerConfig({
  id: 'phone',
  name: 'Phone',
  hostname: 'phone',
  metricsMode: 'ssh-termux',
  platform: 'edge-android',
  tailscaleIp: '100.64.0.40',
  ssh: { enabled: true, host: '192.0.2.40', username: 'u0_a1' },
});

function makeHost(serverId: string, over: Partial<HostTelemetry> = {}): HostTelemetry {
  return {
    serverId,
    online: true,
    source: 'live',
    lastUpdated: '2025-01-01T00:00:00Z',
    uptime: '3 days',
    cpuPercent: 5,
    memoryUsedGb: 1,
    memoryTotalGb: 4,
    memoryPercent: 25,
    containersRunning: 0,
    containersTotal: 0,
    ...over,
  };
}

function makeOverview(over: Partial<OverviewPayload> = {}): OverviewPayload {
  return {
    mode: 'live',
    timestamp: '2025-01-01T00:00:00Z',
    hosts: {},
    containers: [],
    appHealth: {},
    appInsights: {},
    tailscalePeers: [],
    ...over,
  };
}

function makeContainer(over: Partial<ContainerInfo> & Pick<ContainerInfo, 'name' | 'serverId'>): ContainerInfo {
  return {
    id: over.name,
    image: 'nginx:1',
    state: 'running',
    status: 'Up',
    health: 'none',
    ports: [],
    networks: ['bridge'],
    mounts: [],
    cpuPercent: null,
    memoryUsedMb: null,
    memoryLimitMb: null,
    ...over,
  };
}

function adguard(over: Partial<AdGuardStatsSnapshot>): AdGuardStatsSnapshot {
  return {
    appId: 'adguard',
    serverId: 'home',
    url: 'http://192.0.2.20:3000',
    status: 'ok',
    summary: '1,000 queries · 10% blocked',
    updatedAt: '2025-01-01T00:00:00Z',
    ...over,
  };
}

function syncthing(over: Partial<SyncthingStatsSnapshot>): SyncthingStatsSnapshot {
  return {
    serverId: 'cloud',
    nodeName: 'Cloud',
    status: 'ok',
    summary: '2/2 devices connected',
    connectedDevices: 2,
    totalDevices: 2,
    outOfSyncItems: 0,
    folders: [],
    devices: [],
    updatedAt: '2025-01-01T00:00:00Z',
    ...over,
  };
}

function config(servers: ServerConfig[], over: Partial<HomelabConfig> = {}): HomelabConfig {
  return makeHomelabConfig({ servers, tailscale: { tailnetName: 'tail1234.ts.net', peers: [], routes: [] }, ...over });
}

/** Answers SSH commands by matching a substring of the command per server. */
function sshRoutes(routes: Record<string, Record<string, string | Error | { stdout: string; exitCode: number }>>): void {
  mocks.execSshRaw.mockImplementation(async (server: ServerConfig, command: string) => {
    const perServer = routes[server.id] || {};
    for (const [needle, reply] of Object.entries(perServer)) {
      if (!command.includes(needle)) continue;
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'string') return sshResult(reply);
      return sshResult(reply.stdout, reply.exitCode);
    }
    return sshResult('');
  });
}

function check(report: DiagnosticsReport, id: string): DiagnosticCheckResult {
  const found = report.checks.find((c) => c.id === id);
  expect(found, `check ${id} in ${report.checks.map((c) => c.id).join(', ')}`).toBeDefined();
  return found!;
}

let tmp: { dir: string; cleanup: () => void };

beforeEach(() => {
  tmp = makeTempDir('diagnostics-test-');
  isolateSecrets(tmp.dir, ['ADGUARD_USERNAME', 'ADGUARD_PASSWORD', 'SYNCTHING_API_KEY', 'READ_ONLY']);
  mocks.execSshRaw.mockResolvedValue(sshResult(''));
  mocks.resolve4.mockResolvedValue(['93.184.216.34']);
  mocks.listContainers.mockResolvedValue([]);
  mocks.inspect.mockRejectedValue(new Error('no such container'));
  mocks.probeHttpEndpoint.mockRejectedValue(new Error('unexpected HTTP call'));
});

afterEach(() => {
  const commands = sentSshCommands(mocks.execSshRaw);
  for (const mock of Object.values(mocks)) mock.mockReset();
  vi.unstubAllEnvs();
  tmp.cleanup();
  // "Doctor" diagnostics are documented as non-mutating.
  for (const command of commands) {
    expect(command).not.toMatch(MUTATING_COMMAND);
    expect(command).toMatch(/^(tailscale debug prefs|if command -v dig|docker ps -aq \| xargs -r docker inspect|curl -K -)/);
  }
});

describe('DNS & Tailscale diagnostics', () => {
  it('warns about CorpDNS on the DNS server and resolves all targets from the AdGuard host', async () => {
    sshRoutes({
      home: { 'tailscale debug prefs': '  "CorpDNS": true,\n  "ControlURL": "https://controlplane.tailscale.com"', dig: '93.184.216.34' },
      cloud: { 'tailscale debug prefs': '  "CorpDNS": false,' },
    });
    const report = await runHomelabDiagnostics(
      config([home, cloud, phone]),
      makeOverview({
        hosts: { home: makeHost('home'), cloud: makeHost('cloud') },
        adguard: adguard({ ratelimit: 20, ratelimitWarning: 'Ratelimit is 20/s' }),
        tailscalePeers: [{ hostName: 'home', dnsName: 'home.tail1234.ts.net', tailscaleIp: '100.64.0.20', os: 'linux', online: true }],
      }),
      { category: 'dns-tailscale' },
    );

    expect(check(report, 'dns-corpdns:home')).toMatchObject({
      status: 'warn',
      summary: 'CorpDNS: true on DNS server — risk of Tailscale DNS forwarding loop',
      remediation: 'Run `sudo tailscale set --accept-dns=false` on the DNS server host.',
    });
    expect(check(report, 'dns-corpdns:cloud')).toMatchObject({ status: 'pass', summary: 'CorpDNS: false (DNS loop safe)' });
    // Android/Termux nodes are excluded from the CorpDNS check.
    expect(report.checks.some((c) => c.id === 'dns-corpdns:phone')).toBe(false);

    for (const id of ['magicdns', 'adguard-dns', 'public-failover']) {
      expect(check(report, `dns-resolve:${id}`)).toMatchObject({ status: 'pass', serverId: 'home' });
    }
    expect(check(report, 'dns-resolve:adguard-dns').title).toBe('AdGuard Home DNS (100.64.0.20:53)');
    const digCommands = sentSshCommands(mocks.execSshRaw).filter((c) => c.includes('dig'));
    expect(digCommands).toContainEqual(expect.stringContaining('dig +time=2 +tries=1 +short "home.tail1234.ts.net" "@100.100.100.100"'));
    expect(mocks.resolve4).not.toHaveBeenCalled();

    expect(check(report, 'adguard-ratelimit:home')).toMatchObject({
      status: 'warn',
      summary: 'Ratelimit is 20/s',
      remediation: expect.stringContaining('ratelimit: 0'),
    });
    expect(report.checks.every((c) => c.category === 'dns-tailscale')).toBe(true);
  });

  it('classifies remote resolution failures: MagicDNS warns, AdGuard and failover fail', async () => {
    sshRoutes({
      home: {
        'tailscale debug prefs': '"CorpDNS": true',
        dig: { stdout: ';; connection timed out; no servers could be reached 10.0.0.1', exitCode: 9 },
      },
    });
    const report = await runHomelabDiagnostics(
      config([home]),
      makeOverview({ hosts: { home: makeHost('home') } }),
      { category: 'dns-tailscale' },
    );

    // CorpDNS true on a node that is not the DNS server is client mode, not a loop risk.
    expect(check(report, 'dns-corpdns:home')).toMatchObject({ status: 'pass', summary: 'CorpDNS: true (client DNS mode)' });
    expect(check(report, 'dns-resolve:magicdns')).toMatchObject({ status: 'warn', summary: 'Resolution failed via 100.100.100.100' });
    expect(check(report, 'dns-resolve:adguard-dns')).toMatchObject({
      status: 'fail',
      remediation: expect.stringContaining('port 53'),
    });
    expect(check(report, 'dns-resolve:public-failover').status).toBe('fail');
    // No AdGuard configured: no ratelimit verdict is invented.
    expect(report.checks.some((c) => c.id.startsWith('adguard-ratelimit'))).toBe(false);
  });

  it('falls back to the dashboard resolver when the node has no DNS tool', async () => {
    sshRoutes({ home: { dig: '__NO_DNS_TOOL__' } });
    mocks.resolve4.mockImplementation(async (server) => {
      if (server === '100.100.100.100') throw new Error('queryA ETIMEOUT home');
      return ['93.184.216.34', '93.184.216.35', '93.184.216.36'];
    });
    const report = await runHomelabDiagnostics(
      config([home]),
      makeOverview({ hosts: { home: makeHost('home') } }),
      { category: 'dns-tailscale' },
    );

    expect(check(report, 'dns-corpdns:home')).toMatchObject({ status: 'skipped', summary: 'Could not read tailscale debug prefs on node' });
    expect(check(report, 'dns-resolve:magicdns')).toMatchObject({
      status: 'warn',
      summary: 'Local resolver probe failed: queryA ETIMEOUT home',
    });
    expect(check(report, 'dns-resolve:adguard-dns')).toMatchObject({
      status: 'pass',
      output: 'example.com -> 93.184.216.34, 93.184.216.35',
    });
    expect(mocks.resolve4.mock.calls.map((c) => c[0]).sort()).toEqual(['100.100.100.100', '100.64.0.20', '94.140.14.14']);
  });

  it('refuses to interpolate a hostile MagicDNS name from peer metadata into the remote shell', async () => {
    sshRoutes({ home: { dig: '93.184.216.34' } });
    const report = await runHomelabDiagnostics(
      config([home]),
      makeOverview({
        hosts: { home: makeHost('home') },
        tailscalePeers: [
          { hostName: 'home', dnsName: 'evil.example"; reboot; echo "', tailscaleIp: '100.64.0.20', os: 'linux', online: true },
        ],
      }),
      { category: 'dns-tailscale' },
    );

    expect(check(report, 'dns-resolve:magicdns')).toMatchObject({
      status: 'warn',
      output: 'Skipped: invalid DNS server address or domain',
    });
    expect(sentSshCommands(mocks.execSshRaw).some((c) => c.includes('reboot'))).toBe(false);
    expect(check(report, 'dns-resolve:public-failover').status).toBe('pass');
  });

  it('isolates per-node transport failures into warnings', async () => {
    sshRoutes({ home: { 'tailscale debug prefs': new Error('All configured authentication methods failed') } });
    const noSsh = makeServerConfig({ id: 'nossh', name: 'NoSSH', metricsMode: 'ssh-linux', tailscaleIp: '100.64.0.99' });
    const report = await runHomelabDiagnostics(
      config([home, noSsh]),
      makeOverview({ hosts: { home: makeHost('home', { online: false }) } }),
      { category: 'dns-tailscale' },
    );

    expect(check(report, 'dns-corpdns:home')).toMatchObject({
      status: 'warn',
      summary: 'SSH/local check failed: All configured authentication methods failed',
    });
    expect(check(report, 'dns-corpdns:nossh')).toMatchObject({
      status: 'warn',
      summary: 'SSH/local check failed: No local Linux or SSH transport available for nossh',
    });
    // Host offline: DNS probes run from the dashboard instead of SSH.
    expect(sentSshCommands(mocks.execSshRaw).some((c) => c.includes('dig'))).toBe(false);
    expect(mocks.resolve4).toHaveBeenCalledTimes(3);
  });

  it.each([
    [{ status: 'auth-needed' as const }, 'warn', 'Configure ADGUARD_USERNAME / ADGUARD_PASSWORD to verify ratelimit setting'],
    [{ protectionEnabled: false, ratelimit: 0 }, 'fail', 'AdGuard DNS protection is currently paused/disabled'],
    [{ ratelimit: 0, protectionEnabled: true }, 'pass', 'ratelimit: 0 (Docker NAT safe) · Protection active'],
    [{ ratelimit: 50 }, 'warn', 'ratelimit=50/s'],
    [{ status: 'degraded' as const, summary: 'AdGuard Home API unreachable' }, 'warn', 'AdGuard Home API unreachable'],
  ])('classifies AdGuard state %o as %s', async (state, status, summary) => {
    const report = await runHomelabDiagnostics(
      config([home]),
      makeOverview({ adguard: adguard(state) }),
      { category: 'dns-tailscale' },
    );
    expect(check(report, 'adguard-ratelimit:home')).toMatchObject({ status, summary, serviceId: 'adguard' });
  });
});

describe('Docker & network diagnostics', () => {
  it('flags OOM kills and restart loops from the Docker API', async () => {
    mocks.listContainers.mockResolvedValue([
      { Id: 'a', Names: ['/db'] },
      { Id: 'b', Names: ['/worker'] },
      { Id: 'c', Names: ['/web'] },
      { Id: 'd', Names: ['/vanished'] },
    ]);
    mocks.inspect.mockImplementation(async (id) => {
      if (id === 'a') return { Name: '/db', RestartCount: 0, State: { OOMKilled: true, Restarting: false } };
      if (id === 'b') return { Name: '/worker', RestartCount: 5, State: { OOMKilled: false, Restarting: false } };
      if (id === 'c') return { Name: '/web', RestartCount: 0, State: { OOMKilled: false, Restarting: false } };
      throw new Error('No such container: d');
    });
    const report = await runHomelabDiagnostics(config([home]), makeOverview(), { category: 'docker-network' });

    expect(check(report, 'docker-oom:home')).toMatchObject({
      status: 'fail',
      summary: 'OOMKilled: db · Restarts: worker(5)',
      remediation: expect.stringContaining('docker logs --tail 100'),
    });
    expect(mocks.listContainers).toHaveBeenCalledWith({ all: true });
  });

  it('passes healthy containers and warns on restart loops via read-only SSH inspect', async () => {
    mocks.listContainers.mockResolvedValue([{ Id: 'a', Names: ['/db'] }]);
    mocks.inspect.mockResolvedValue({ RestartCount: 1, State: {} });
    sshRoutes({ cloud: { 'docker inspect': '/web|0|false|false\n/worker|4|false|false\n\n' } });

    const report = await runHomelabDiagnostics(config([home, cloud]), makeOverview(), { category: 'docker-network' });

    expect(check(report, 'docker-oom:home')).toMatchObject({
      status: 'pass',
      summary: '1 containers inspected · 0 OOMKilled · 0 restart loops',
    });
    expect(check(report, 'docker-oom:cloud')).toMatchObject({ status: 'warn', summary: 'Restarts: worker(4)' });
  });

  it('treats a currently restarting container as a failure', async () => {
    sshRoutes({ cloud: { 'docker inspect': '/flappy|1|false|true' } });
    const report = await runHomelabDiagnostics(config([cloud]), makeOverview(), { category: 'docker-network' });
    expect(check(report, 'docker-oom:cloud')).toMatchObject({ status: 'fail', summary: 'Restarts: flappy(1)' });
  });

  it('falls back to SSH when the Docker API is unreachable and skips when nothing answers', async () => {
    mocks.listContainers.mockRejectedValue(new Error('connect ECONNREFUSED 192.0.2.20:2375'));
    sshRoutes({ home: { 'docker inspect': '/db|0|true|false' }, cloud: { 'docker inspect': new Error('timed out') } });

    const report = await runHomelabDiagnostics(config([home, cloud]), makeOverview(), { category: 'docker-network' });

    expect(check(report, 'docker-oom:home')).toMatchObject({ status: 'fail', summary: 'OOMKilled: db' });
    expect(check(report, 'docker-oom:cloud')).toMatchObject({
      status: 'skipped',
      summary: 'Docker inspect data unavailable on node',
    });
  });

  it('grades disk pressure per mount and from the primary disk percentage', async () => {
    const disk = (mountpoint: string, usedPercent: number) => ({
      filesystem: '/dev/sda1',
      mountpoint,
      usedGb: usedPercent,
      totalGb: 100,
      usedPercent,
      health: 'healthy' as const,
    });
    const servers = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => makeServerConfig({ id, name: id.toUpperCase(), metricsMode: 'ssh-linux' }));
    const report = await runHomelabDiagnostics(
      config(servers),
      makeOverview({
        hosts: {
          a: makeHost('a', { disks: [disk('/', 91), disk('/data', 86)] }),
          b: makeHost('b', { disks: [disk('/', 86)] }),
          c: makeHost('c', { disks: [disk('/', 40), disk('/data', 70)] }),
          d: makeHost('d', { diskPercent: 87 }),
          e: makeHost('e', { diskPercent: 95 }),
        },
      }),
      { category: 'docker-network' },
    );

    expect(check(report, 'disk-pressure:a')).toMatchObject({ status: 'fail', summary: 'Critical disk usage: / (91%)' });
    expect(check(report, 'disk-pressure:b')).toMatchObject({ status: 'warn', summary: 'High disk usage: / (86%)' });
    expect(check(report, 'disk-pressure:c')).toMatchObject({
      status: 'pass',
      summary: 'All 2 mount(s) healthy · peak /data at 70%',
    });
    expect(check(report, 'disk-pressure:c').remediation).toBeUndefined();
    expect(check(report, 'disk-pressure:d')).toMatchObject({ status: 'warn', summary: 'Primary storage at 87% used' });
    expect(check(report, 'disk-pressure:e').status).toBe('fail');
    // No telemetry for host f: no disk verdict is invented.
    expect(report.checks.some((c) => c.id === 'disk-pressure:f')).toBe(false);
  });

  it('detects published port conflicts across running containers only', async () => {
    const report = await runHomelabDiagnostics(
      config([home]),
      makeOverview({
        containers: [
          makeContainer({ name: 'web', serverId: 'home', portBindings: [{ ip: '0.0.0.0', publicPort: 8080, privatePort: 80, type: 'tcp' }] }),
          makeContainer({ name: 'web-v6', serverId: 'home', portBindings: [{ ip: '::', publicPort: 8080, privatePort: 80, type: 'tcp' }] }),
          makeContainer({ name: 'local', serverId: 'home', portBindings: [{ ip: '127.0.0.1', publicPort: 8080, privatePort: 80, type: 'tcp' }] }),
          makeContainer({ name: 'old', serverId: 'home', state: 'exited', portBindings: [{ publicPort: 8080, privatePort: 80, type: 'tcp' }] }),
          makeContainer({ name: 'internal', serverId: 'home', portBindings: [{ privatePort: 5432, type: 'tcp' }] }),
        ],
      }),
      { category: 'docker-network' },
    );

    expect(check(report, 'port-conflicts:home')).toMatchObject({
      status: 'warn',
      summary: 'Overlap on 0.0.0.0:8080/tcp (web vs web-v6)',
    });
  });

  it('reports no conflicts when bindings are distinct', async () => {
    const report = await runHomelabDiagnostics(
      config([home]),
      makeOverview({
        containers: [
          makeContainer({ name: 'a', serverId: 'home', portBindings: [{ publicPort: 80, privatePort: 80, type: 'tcp' }] }),
          makeContainer({ name: 'b', serverId: 'home', portBindings: [{ publicPort: 80, privatePort: 80, type: 'udp' }] }),
        ],
      }),
      { category: 'docker-network' },
    );
    expect(check(report, 'port-conflicts:home')).toMatchObject({
      status: 'pass',
      summary: 'No conflicting published container ports (2 running)',
    });
  });
});

describe('Syncthing & edge diagnostics', () => {
  it.each([
    [{ status: 'offline' as const }, 'fail', undefined],
    [{ status: 'auth-needed' as const }, 'warn', 'Set SYNCTHING_API_KEY in Settings -> Integrations & API Keys for folder completion telemetry.'],
    [{ outOfSyncItems: 3 }, 'warn', 'Inspect Syncthing device connectivity on port 22000 across Tailscale peers.'],
    [{ overallCompletionPercent: 99.5 }, 'warn', 'Inspect Syncthing device connectivity on port 22000 across Tailscale peers.'],
    [{ status: 'degraded' as const }, 'warn', undefined],
    [{ overallCompletionPercent: 100 }, 'pass', undefined],
  ])('classifies Syncthing %o as %s', async (state, status, remediation) => {
    const report = await runHomelabDiagnostics(
      config([cloud]),
      makeOverview({ syncthing: syncthing(state) }),
      { category: 'syncthing-edge' },
    );
    const result = check(report, 'syncthing-sync:cloud');
    expect(result.status).toBe(status);
    expect(result.remediation).toBe(remediation);
  });

  it('lists per-folder completion in the detail', async () => {
    const report = await runHomelabDiagnostics(
      config([cloud]),
      makeOverview({
        syncthing: syncthing({
          folders: [
            { id: 'photos', label: 'Photos', state: 'syncing', completionPercent: 42.5, needItems: 12 },
            { id: 'docs', label: 'Docs', state: 'idle', completionPercent: 100 },
          ],
        }),
      }),
      { category: 'syncthing-edge' },
    );
    expect(check(report, 'syncthing-sync:cloud').detail).toBe('Photos: 42.5% (12 pending) · Docs: 100% (0 pending)');
  });

  it.each([
    [{ temperatureC: 43, batteryPercent: 80, batteryStatus: 'Charging' }, 'fail', '80% (Charging) · 43°C'],
    [{ android: { batteryTempC: 39, batteryVoltageMv: 4100 } }, 'warn', 'Unknown · 39°C · 4100mV'],
    [{ batteryPercent: 15, batteryStatus: 'Discharging', temperatureC: 30 }, 'fail', '15% (Discharging) · 30°C'],
    [{ batteryPercent: 15, batteryStatus: 'Charging', temperatureC: 30 }, 'pass', '15% (Charging) · 30°C'],
    [{ online: false, temperatureC: 45 }, 'warn', 'Unknown · 45°C'],
  ])('grades Android battery/thermal telemetry %o as %s', async (telemetry, status, summary) => {
    const report = await runHomelabDiagnostics(
      config([phone]),
      makeOverview({ hosts: { phone: makeHost('phone', telemetry) } }),
      { category: 'syncthing-edge' },
    );
    expect(check(report, 'edge-thermal:phone')).toMatchObject({ status, summary });
  });

  it('reports edge archive health from staging stats and partition usage', async () => {
    const report = await runHomelabDiagnostics(
      config([phone]),
      makeOverview({
        hosts: {
          phone: makeHost('phone', {
            diskPercent: 60,
            android: {
              syncthingRunning: true,
              storage: { stagedFilesCount: 12, stagedSizeMb: 340, healthUrlReachable: false, daysUntilCleanup: 4, nextCleanupIn: '6h' },
            },
          }),
        },
      }),
      { category: 'syncthing-edge' },
    );

    expect(check(report, 'edge-archive:phone')).toMatchObject({
      status: 'warn',
      summary: '12 staged (340 MB) · 60% partition used',
      detail: 'Oldest cleanup in 4d · Next check: 6h',
    });
    // With no Syncthing URL, the edge host's own Syncthing state is summarised.
    expect(check(report, 'syncthing-sync:phone')).toMatchObject({ status: 'pass', summary: 'Edge Syncthing active' });
  });

  it('warns when the edge partition is nearly full and skips hosts without telemetry', async () => {
    const tablet = makeServerConfig({ id: 'tablet', metricsMode: 'ssh-termux' });
    const report = await runHomelabDiagnostics(
      config([phone, tablet]),
      makeOverview({ hosts: { phone: makeHost('phone', { diskPercent: 90, diskUsedGb: 54, diskTotalGb: 60 }) } }),
      { category: 'syncthing-edge' },
    );
    expect(check(report, 'edge-archive:phone')).toMatchObject({ status: 'warn', summary: '/data 54/60 GB (90%)' });
    expect(report.checks.some((c) => c.serverId === 'tablet')).toBe(false);
  });
});

describe('host health diagnostics and report envelope', () => {
  it('maps reachability and service health checks to pass/warn/skipped/fail', async () => {
    const report = await runHomelabDiagnostics(
      config([home, cloud]),
      makeOverview({
        hosts: {
          home: makeHost('home', {
            lastSeen: '2025-01-01T00:00:00Z',
            healthChecks: [
              { id: 'adguard-dns', name: 'AdGuard DNS', status: 'healthy', summary: 'ok' },
              { id: 'nfs', name: 'NFS', status: 'degraded', summary: 'slow', checkedAt: '2024-12-31T00:00:00Z' },
              { id: 'smart', name: 'SMART', status: 'unknown', summary: 'n/a' },
              { id: 'ups', name: 'UPS', status: 'offline', summary: 'no data' },
            ],
          }),
          cloud: makeHost('cloud', { online: false, error: 'SSH timed out after 7000ms' }),
        },
      }),
      { category: 'host-health' },
    );

    expect(check(report, 'host-reachability:home')).toMatchObject({
      status: 'pass',
      summary: 'Online (3 days) · Route: direct',
      detail: 'Last seen: 2025-01-01T00:00:00Z',
    });
    expect(check(report, 'host-reachability:cloud')).toMatchObject({ status: 'fail', summary: 'SSH timed out after 7000ms' });
    expect(
      ['adguard-dns', 'nfs', 'smart', 'ups'].map((id) => check(report, `host-hc:home:${id}`).status),
    ).toEqual(['pass', 'warn', 'skipped', 'fail']);
    expect(check(report, 'host-hc:home:nfs').checkedAt).toBe('2024-12-31T00:00:00Z');
  });

  it('describes the jump route for online hosts and missing telemetry as unreachable', async () => {
    const report = await runHomelabDiagnostics(
      config([cloud, home]),
      makeOverview({ hosts: { cloud: makeHost('cloud') } }),
      { category: 'host-health' },
    );
    expect(check(report, 'host-reachability:cloud').summary).toBe('Online (3 days) · Route: jump:bastion');
    expect(check(report, 'host-reachability:home')).toMatchObject({ status: 'fail', summary: 'Host unreachable' });
  });

  it('scopes per-server checks to the requested server and records the latest report', async () => {
    vi.stubEnv('READ_ONLY', 'true');
    mocks.listContainers.mockResolvedValue([]);
    const report = await runHomelabDiagnostics(
      config([home, cloud]),
      makeOverview({ hosts: { home: makeHost('home'), cloud: makeHost('cloud') } }),
      { serverId: 'cloud' },
    );

    const perServer = report.checks.filter((c) => c.serverId);
    expect(perServer.length).toBeGreaterThan(0);
    expect(perServer.every((c) => c.serverId === 'cloud')).toBe(true);
    expect(report.readOnly).toBe(true);
    expect(report.mode).toBe('live');
    expect(report.runId).toMatch(/^diag-\d+$/);
    const total = report.counts.pass + report.counts.warn + report.counts.fail + report.counts.skipped;
    expect(total).toBe(report.checks.length);
    expect(getLatestDiagnosticsReport()).toBe(report);
  });

  it('never echoes integration credentials into the report', async () => {
    vi.stubEnv('ADGUARD_USERNAME', 'admin');
    vi.stubEnv('ADGUARD_PASSWORD', ADGUARD_PASSWORD);
    vi.stubEnv('SYNCTHING_API_KEY', SYNCTHING_KEY);
    mocks.probeHttpEndpoint.mockImplementation(async (url: string) => {
      if (url.includes('/control/')) return { ok: false, status: 401, latencyMs: 3, bodyText: 'Unauthorized' } as HttpProbeResult;
      if (url.includes('/rest/noauth/health')) return { ok: true, status: 200, latencyMs: 3, bodyText: '{"status":"OK"}' } as HttpProbeResult;
      return { ok: false, status: 403, latencyMs: 3, bodyText: `CSRF error ${SYNCTHING_KEY.length}` } as HttpProbeResult;
    });
    const cfg = config([home, cloud], {
      integrations: { adguardUrl: 'http://192.0.2.20:3000', syncthingUrl: 'http://192.0.2.10:8384' },
    });

    const report = await runHomelabDiagnostics(cfg, makeOverview({ hosts: { home: makeHost('home') } }));

    expect(check(report, 'adguard-ratelimit:home-ts')).toMatchObject({ status: 'warn' });
    expect(check(report, 'syncthing-sync:home')).toMatchObject({
      status: 'warn',
      summary: 'Invalid SYNCTHING_API_KEY (HTTP 403)',
    });
    // Credentials were used on the wire…
    const sentHeaders = mocks.probeHttpEndpoint.mock.calls.map((c) => JSON.stringify(c[1]));
    expect(sentHeaders.some((h) => h.includes(Buffer.from(`admin:${ADGUARD_PASSWORD}`).toString('base64')))).toBe(true);
    expect(sentHeaders.some((h) => h.includes(SYNCTHING_KEY))).toBe(true);
    // …but never surface in the diagnostics output.
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(ADGUARD_PASSWORD);
    expect(serialized).not.toContain(SYNCTHING_KEY);
    expect(serialized).not.toContain(Buffer.from(`admin:${ADGUARD_PASSWORD}`).toString('base64'));
  });
});
