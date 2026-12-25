import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomelabConfig, ServerConfig, TailmeshSnapshot } from '../shared/types.js';
import type { HttpProbeResult } from '../server/httpProbe.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';
import { execFileError, isolateSecrets, makeTempDir, sentSshCommands, sshResult } from './transportMocks.js';

// Only the transports are replaced: the local `tailscale` binary, SSH exec and the HTTPS client
// used for the Tailscale REST API. Parsing, topology building and policy evaluation run for real.
const mocks = vi.hoisted(() => ({
  execSshRaw: vi.fn(),
  execFileAsync: vi.fn<(cmd: string, args: string[], opts?: unknown) => Promise<{ stdout: string; stderr: string }>>(),
  probeHttpEndpoint: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const execFile = Object.assign(
    () => {
      throw new Error('callback-style execFile is not mocked');
    },
    { [promisify.custom]: mocks.execFileAsync },
  );
  return { ...actual, execFile, default: { ...actual, execFile } };
});

vi.mock('../server/sshClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshClient.js')>()),
  execSshRaw: mocks.execSshRaw,
}));

vi.mock('../server/httpProbe.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/httpProbe.js')>()),
  probeHttpEndpoint: mocks.probeHttpEndpoint,
}));

const tailmesh = await import('../server/collectors/tailmesh/collector.js');
const {
  clearTailmeshCaches,
  collectTailmeshSnapshot,
  determinePeerZone,
  getLatestIsolationProbeResults,
  parseTailscalePingOutput,
  pingAllTailmeshPeers,
  pingTailmeshPeer,
  recordIsolationProbeResults,
} = tailmesh;

const API_KEY = 'test-tailscale-token-do-not-leak';

const cloud: ServerConfig = makeServerConfig({
  id: 'cloud-arm',
  name: 'cloud-arm',
  hostname: 'cloud-arm',
  metricsMode: 'ssh-linux',
  tailscaleIp: '100.64.0.10',
  ssh: { enabled: true, host: '192.0.2.10', username: 'ops' },
});
const nas: ServerConfig = makeServerConfig({
  id: 'home-nas',
  name: 'home-nas',
  hostname: 'home-nas',
  metricsMode: 'ssh-linux',
  tailscaleIp: '100.64.0.20',
  lanIp: '192.168.1.20',
  ssh: { enabled: true, host: '192.0.2.20', username: 'ops' },
});

function statusJson(overrides: { peers?: Record<string, Record<string, unknown>> } = {}): string {
  return JSON.stringify({
    Self: {
      HostName: 'cloud-arm',
      DNSName: 'cloud-arm.tail1234.ts.net.',
      TailscaleIPs: ['100.64.0.10', 'fd7a:115c:a1e0::a'],
      OS: 'linux',
      Online: true,
      Tags: ['tag:cloud'],
    },
    Peer: overrides.peers ?? {
      'nodekey:nas': {
        HostName: 'home-nas',
        DNSName: 'home-nas.tail1234.ts.net.',
        TailscaleIPs: ['100.64.0.20'],
        OS: 'linux',
        Online: true,
        CurAddr: '203.0.113.20:41641',
        Relay: 'fra',
        Tags: ['tag:nas'],
        PrimaryRoutes: ['192.168.1.0/24'],
        AllowedIPs: ['100.64.0.20/32', '192.168.1.0/24', '10.10.0.0/24'],
        KeyExpiry: '2030-01-01T00:00:00Z',
      },
      'nodekey:laptop': {
        HostName: 'laptop',
        DNSName: 'laptop.tail1234.ts.net.',
        TailscaleIPs: ['100.64.0.30'],
        OS: 'macOS',
        Online: true,
        Relay: 'bom',
        UserID: 7,
        KeyExpiry: '0001-01-01T00:00:00Z',
      },
      'nodekey:phone': {
        HostName: 'old-phone',
        DNSName: 'old-phone.tail1234.ts.net.',
        TailscaleIPs: ['100.64.0.40'],
        OS: 'android',
        Online: false,
        Relay: 'bom',
        LastSeen: '2024-01-01T00:00:00Z',
      },
    },
    User: { '7': { LoginName: 'admin@example.com' } },
  });
}

function makeConfig(tailscale: Partial<NonNullable<HomelabConfig['tailscale']>> = {}): HomelabConfig {
  return makeHomelabConfig({
    servers: [cloud, nas],
    tailscale: { tailnetName: 'tail1234.ts.net', peers: [], routes: [], ...tailscale },
  });
}

function probeResult(status: number, bodyText?: string): HttpProbeResult {
  return { ok: status >= 200 && status < 300, status, latencyMs: 5, bodyText } as HttpProbeResult;
}

/** Local CLI answers `status` with the given JSON and `ping` with per-IP output. */
function localCli(status: string, pings: Record<string, string | Error> = {}): void {
  mocks.execFileAsync.mockImplementation(async (_cmd, args) => {
    if (args[0] === 'status') return { stdout: status, stderr: '' };
    if (args[0] === 'ping') {
      const ip = args[args.length - 1];
      const out = pings[ip];
      if (out instanceof Error) throw out;
      if (typeof out === 'string') return { stdout: out, stderr: '' };
      throw execFileError('ping failed', { code: 1, stdout: '', stderr: 'timeout' });
    }
    throw execFileError(`unexpected tailscale args ${args.join(' ')}`);
  });
}

function peerById(snapshot: TailmeshSnapshot, id: string) {
  const peer = snapshot.peers.find((p) => p.id === id);
  expect(peer, `peer ${id}`).toBeDefined();
  return peer!;
}

let tmp: { dir: string; cleanup: () => void };

beforeEach(() => {
  clearTailmeshCaches();
  tmp = makeTempDir('tailmesh-test-');
  isolateSecrets(tmp.dir, ['TAILSCALE_API_KEY']);
  mocks.execFileAsync.mockRejectedValue(execFileError('spawn tailscale ENOENT'));
  mocks.execSshRaw.mockRejectedValue(new Error('connect ECONNREFUSED 192.0.2.10:22'));
  mocks.probeHttpEndpoint.mockRejectedValue(new Error('unexpected HTTP call'));
});

afterEach(() => {
  const sshCommands = sentSshCommands(mocks.execSshRaw);
  const localCalls = mocks.execFileAsync.mock.calls.map((call) => [call[0], call[1][0]]);
  mocks.execSshRaw.mockReset();
  mocks.execFileAsync.mockReset();
  mocks.probeHttpEndpoint.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  tmp.cleanup();

  // The topology collector is read-only: the only commands it may send are status and ping.
  for (const command of sshCommands) {
    expect(command).toMatch(
      /^(tailscale status --json|timeout 5 tailscale ping -c 3 --timeout 1500ms [0-9a-f.:]+|for ip in [0-9a-f.: ]+; do .*tailscale ping .* & done; wait)$/,
    );
  }
  for (const [cmd, sub] of localCalls) {
    expect(cmd).toBe('tailscale');
    expect(['status', 'ping']).toContain(sub);
  }
});

describe('tailmesh snapshot from the local tailscale CLI', () => {
  it('builds peers, zones, transport and subnet edges from `tailscale status --json`', async () => {
    localCli(statusJson());
    const snap = await collectTailmeshSnapshot(makeConfig(), true);

    expect(snap.source).toBe('local-cli');
    expect(snap.warnings).toEqual([]);
    expect(snap.tailnetName).toBe('tail1234.ts.net');
    expect(mocks.execSshRaw).not.toHaveBeenCalled();

    const self = peerById(snap, 'cloud-arm');
    expect(snap.self?.id).toBe('cloud-arm');
    expect(self).toMatchObject({ connectionType: 'self', zone: 'cloud-edge', nodeId: 'cloud-arm', online: true });
    expect(self.tailscaleIps).toEqual(['100.64.0.10', 'fd7a:115c:a1e0::a']);

    const nasPeer = peerById(snap, 'home-nas');
    expect(nasPeer).toMatchObject({
      connectionType: 'direct',
      curAddr: '203.0.113.20:41641',
      zone: 'homeserver',
      keyExpiry: '2030-01-01T00:00:00Z',
      approvedRoutes: ['192.168.1.0/24'],
    });
    // Host routes and the tailnet CGNAT range are never presented as LAN subnets.
    expect(nasPeer.advertisedRoutes).toEqual(['192.168.1.0/24', '10.10.0.0/24']);

    const laptop = peerById(snap, 'laptop');
    expect(laptop).toMatchObject({
      connectionType: 'derp',
      relay: 'bom',
      zone: 'admin',
      userLogin: 'admin@example.com',
      expiryDisabled: true,
    });
    expect(laptop.keyExpiry).toBeUndefined();

    const phone = peerById(snap, 'old-phone');
    expect(phone).toMatchObject({ connectionType: 'offline', online: false });
    expect(phone.curAddr).toBeUndefined();

    const transport = snap.edges.filter((e) => e.kind === 'transport');
    expect(transport.map((e) => [e.id, e.label])).toEqual([
      ['transport:cloud-arm->home-nas', 'Direct'],
      ['transport:cloud-arm->laptop', 'DERP:bom'],
    ]);

    expect(snap.subnetZones.map((z) => [z.cidr, z.approved, z.routerNodeId])).toEqual([
      ['192.168.1.0/24', true, 'home-nas'],
      ['10.10.0.0/24', false, 'home-nas'],
    ]);
    const subnetEdges = snap.edges.filter((e) => e.kind === 'subnet');
    expect(subnetEdges.map((e) => [e.label, e.allowed])).toEqual([
      ['Subnet 192.168.1.0/24', true],
      ['Pending 10.10.0.0/24', false],
    ]);
  });

  it('never claims allow or deny between peers when no policy is loaded', async () => {
    localCli(statusJson());
    const snap = await collectTailmeshSnapshot(makeConfig(), true);

    expect(snap.policySummary).toMatchObject({ loaded: false, source: 'none', rules: [] });
    const accesses = snap.reachabilityMatrix.cells.flat().map((c) => c.access);
    expect(new Set(accesses)).toEqual(new Set(['self', 'unknown']));
    expect(snap.edges.some((e) => e.kind === 'policy')).toBe(false);
  });

  it('sanitizes hostile host names into safe, unique peer ids and drops reserved routes', async () => {
    localCli(
      statusJson({
        peers: {
          a: {
            HostName: '../../etc;rm -rf /',
            TailscaleIPs: ['100.64.0.50'],
            Online: true,
            CurAddr: '198.51.100.1:41641',
            PrimaryRoutes: ['0.0.0.0/0', '100.64.0.0/10', '127.0.0.0/8', 'not-a-cidr', 'fe80::/64'],
          },
          b: { HostName: '../../etc;rm -rf /', TailscaleIPs: ['100.64.0.51'], Online: true },
          c: { HostName: '<script>', TailscaleIPs: ['100.64.0.52'], Online: true },
        },
      }),
    );
    const snap = await collectTailmeshSnapshot(makeConfig(), true);

    const ids = snap.peers.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['etc-rm--rf', 'etc-rm--rf-2', 'script']));
    for (const id of ids) expect(id).toMatch(/^[a-z0-9_-]+$/);
    // Only the configured NAS LAN is a subnet: default, CGNAT, loopback, link-local and junk routes are dropped.
    expect(snap.subnetZones.map((z) => z.routerPeerId)).toEqual(['home-nas']);
    expect(peerById(snap, 'etc-rm--rf')).toMatchObject({ zone: 'admin', advertisedRoutes: [], approvedRoutes: [] });
  });

  it('adds configured peers and servers missing from live status as offline (not guessed online)', async () => {
    localCli(
      statusJson({
        peers: {},
      }),
    );
    const config = makeConfig({
      peers: [{ id: 'pi-hole', name: 'pi-hole', tailscaleIp: '100.64.0.60', os: 'linux', role: 'DNS', exposedPorts: ['53/udp'] }],
    });
    const snap = await collectTailmeshSnapshot(config, true);

    expect(snap.source).toBe('local-cli');
    expect(peerById(snap, 'pi-hole')).toMatchObject({
      online: false,
      connectionType: 'offline',
      exposedPorts: ['53/udp'],
      zone: 'admin',
    });
    const nasPeer = peerById(snap, 'home-nas');
    expect(nasPeer).toMatchObject({ online: false, connectionType: 'offline', zone: 'homeserver' });
    expect(nasPeer.advertisedRoutes).toEqual(['192.168.1.0/24']);
    expect(snap.edges.filter((e) => e.kind === 'transport')).toEqual([]);
  });

  it('serves a cached snapshot inside the TTL and refreshes after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-01T00:00:00Z'));
    localCli(statusJson());
    const config = makeConfig();

    const first = await collectTailmeshSnapshot(config);
    const second = await collectTailmeshSnapshot(config);
    expect(second).toBe(first);
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2025-01-01T00:00:02Z'));
    const third = await collectTailmeshSnapshot(config);
    expect(third).not.toBe(first);
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(2);
  });
});

describe('tailmesh live source fallbacks', () => {
  it('honours an explicit SSH sourceNodeId before the local CLI', async () => {
    mocks.execSshRaw.mockResolvedValue(sshResult(statusJson()));
    const snap = await collectTailmeshSnapshot(makeConfig({ sourceNodeId: 'cloud-arm' }), true);

    expect(snap.source).toBe('ssh-cli');
    expect(mocks.execSshRaw).toHaveBeenCalledTimes(1);
    expect(mocks.execSshRaw.mock.calls[0][0]).toMatchObject({ id: 'cloud-arm' });
    expect(mocks.execFileAsync).not.toHaveBeenCalled();
    expect(snap.self?.id).toBe('cloud-arm');
  });

  it('treats malformed CLI output and SSH failures as isolated warnings and falls back to config', async () => {
    mocks.execFileAsync.mockResolvedValue({ stdout: '<html>not json</html>', stderr: '' });
    mocks.execSshRaw.mockRejectedValue(new Error('All configured authentication methods failed'));

    const snap = await collectTailmeshSnapshot(makeConfig(), true);

    expect(snap.source).toBe('config-fallback');
    expect(snap.warnings).toEqual([
      'SSH Tailscale collection via cloud-arm failed: All configured authentication methods failed',
      'Using configured Tailscale peers fallback (live tailscale CLI / API unavailable).',
    ]);
    // In config-fallback mode configured nodes are assumed reachable so the map is still usable.
    expect(snap.peers.map((p) => [p.id, p.online, p.connectionType])).toEqual([
      ['cloud-arm', true, 'direct'],
      ['home-nas', true, 'direct'],
    ]);
    expect(probeCallCount()).toBe(0);
  });

  it('reports a non-ENOENT local CLI failure and an empty remote status distinctly', async () => {
    mocks.execFileAsync.mockRejectedValue(execFileError('daemon not running', { code: 1 }));
    mocks.execSshRaw.mockResolvedValue(sshResult('{}'));

    const snap = await collectTailmeshSnapshot(makeConfig(), true);

    expect(snap.source).toBe('config-fallback');
    expect(snap.warnings).toContain(
      'Local tailscale CLI unavailable or daemon not running; checking remote SSH fallback.',
    );
    expect(snap.warnings).toContain('Remote tailscale CLI on cloud-arm returned no peers.');
  });

  it('surfaces a rejected Tailscale API key (HTTP 401) without leaking it', async () => {
    vi.stubEnv('TAILSCALE_API_KEY', API_KEY);
    mocks.probeHttpEndpoint.mockResolvedValue(probeResult(401, '{"message":"API token invalid"}'));

    const snap = await collectTailmeshSnapshot(makeConfig({ tailnet: 'example.com' }), true);

    expect(snap.source).toBe('config-fallback');
    expect(snap.warnings).toContain('Tailscale API /devices returned HTTP 401.');
    expect(JSON.stringify(snap)).not.toContain(API_KEY);

    const [url, opts] = mocks.probeHttpEndpoint.mock.calls[0] as [string, { headers: Record<string, string>; allowSelfSignedFallback: boolean }];
    expect(url).toBe('https://api.tailscale.com/api/v2/tailnet/example.com/devices?fields=all');
    expect(opts.allowSelfSignedFallback).toBe(false);
    expect(opts.headers.Authorization).toBe(`Bearer ${API_KEY}`);
  });

  it('uses Tailscale API devices when CLI and SSH are unavailable', async () => {
    vi.stubEnv('TAILSCALE_API_KEY', API_KEY);
    mocks.probeHttpEndpoint.mockResolvedValue(
      probeResult(
        200,
        JSON.stringify({
          devices: [
            {
              hostname: 'home-nas',
              name: 'home-nas.tail1234.ts.net',
              addresses: ['100.64.0.20', 'fd7a:115c:a1e0::20'],
              os: 'linux',
              connectedToControl: true,
              tags: ['tag:nas'],
              advertisedRoutes: ['192.168.1.0/24', '10.20.0.0/24'],
              enabledRoutes: ['192.168.1.0/24'],
            },
            { hostname: 'tablet', addresses: ['100.64.0.70'], lastSeen: '2001-01-01T00:00:00Z' },
          ],
        }),
      ),
    );

    const snap = await collectTailmeshSnapshot(makeConfig({ tailnet: 'example.com' }), true);

    expect(snap.source).toBe('tailscale-api');
    expect(peerById(snap, 'home-nas')).toMatchObject({ online: true, zone: 'homeserver', approvedRoutes: ['192.168.1.0/24'] });
    expect(peerById(snap, 'tablet')).toMatchObject({ online: false, connectionType: 'offline' });
    expect(snap.subnetZones.map((z) => [z.cidr, z.approved])).toEqual([
      ['192.168.1.0/24', true],
      ['10.20.0.0/24', false],
    ]);
  });

  it('turns a malformed Tailscale API body into a warning instead of a crash', async () => {
    vi.stubEnv('TAILSCALE_API_KEY', API_KEY);
    mocks.probeHttpEndpoint.mockResolvedValue(probeResult(200, '{"devices": [truncated'));

    const snap = await collectTailmeshSnapshot(makeConfig({ tailnet: 'example.com' }), true);

    expect(snap.source).toBe('config-fallback');
    expect(snap.warnings.some((w) => w.startsWith('Tailscale API query failed:'))).toBe(true);
  });
});

function probeCallCount(): number {
  return mocks.probeHttpEndpoint.mock.calls.length;
}

const POLICY = `{
  // HuJSON with comments and trailing commas
  "groups": { "group:admins": ["admin@example.com"], },
  "tagOwners": { "tag:cloud": ["group:admins"], "tag:nas": ["group:admins"], "tag:unused": ["group:admins"] },
  "acls": [
    { "action": "accept", "src": ["group:admins"], "dst": ["*:*"] },
  ],
  "grants": [
    { "src": ["tag:cloud"], "dst": ["tag:nas"], "ip": ["tcp:22", "tcp:443"] },
    { "src": ["tag:nas"], "dst": ["tag:cloud"], "ip": ["tcp:8443"], "srcPosture": ["posture:latest"] },
  ],
}`;

describe('tailmesh policy interpretation', () => {
  function writePolicy(contents: string): void {
    fs.mkdirSync(path.join(tmp.dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmp.dir, 'config', 'policy.hujson'), contents);
    vi.spyOn(process, 'cwd').mockReturnValue(tmp.dir);
  }

  it('evaluates a local HuJSON policy into scoped, full and conditional access', async () => {
    writePolicy(POLICY);
    localCli(statusJson());
    const snap = await collectTailmeshSnapshot(
      makeConfig({ policySource: 'local-file', policyPath: 'config/policy.hujson' }),
      true,
    );

    expect(snap.policySummary).toMatchObject({
      loaded: true,
      source: 'local-file',
      aclsCount: 1,
      grantsCount: 2,
      groupsCount: 1,
      tagOwnersCount: 3,
    });
    expect(snap.policySummary.error).toBeUndefined();
    expect(snap.policySummary.warnings.map((w) => w.id)).toContain('unused-tag:tag:unused');

    const ids = snap.reachabilityMatrix.peerIds;
    const cell = (src: string, dst: string) => snap.reachabilityMatrix.cells[ids.indexOf(src)][ids.indexOf(dst)];

    expect(cell('cloud-arm', 'home-nas')).toMatchObject({ access: 'scoped', ports: ['22', '443'], ruleTypes: ['grant'] });
    expect(cell('cloud-arm', 'home-nas').conditional).toBeUndefined();
    expect(cell('laptop', 'old-phone')).toMatchObject({ access: 'full', ruleTypes: ['acl'] });
    expect(cell('cloud-arm', 'laptop').access).toBe('denied');

    // Posture-gated access cannot be confirmed from the policy file alone.
    expect(cell('home-nas', 'cloud-arm')).toMatchObject({
      access: 'scoped',
      conditional: true,
      conditions: ['Requires device posture posture:latest'],
    });
    const conditionalEdge = snap.edges.find((e) => e.id === 'policy:home-nas->cloud-arm');
    expect(conditionalEdge).toMatchObject({ kind: 'policy', conditional: true, label: ':8443', ruleType: 'grant' });
    expect(snap.edges.find((e) => e.id === 'policy:cloud-arm->home-nas')?.label).toBe(':22, :443');

    // With a policy loaded, raw transport edges are replaced by policy edges.
    expect(snap.edges.some((e) => e.kind === 'transport')).toBe(false);
  });

  it('refuses a policy path outside config/data and keeps the topology usable', async () => {
    writePolicy(POLICY);
    localCli(statusJson());
    const snap = await collectTailmeshSnapshot(
      makeConfig({ policySource: 'local-file', policyPath: '../../etc/passwd' }),
      true,
    );

    expect(snap.policySummary.loaded).toBe(false);
    expect(snap.policySummary.error).toBe('Path traversal ("..") is not permitted');
    expect(snap.warnings).toContain('Policy load error: Path traversal ("..") is not permitted');
    expect(snap.edges.filter((e) => e.kind === 'transport')).toHaveLength(2);
  });

  it('reports an unparseable local policy instead of guessing access', async () => {
    writePolicy('{ "acls": [ { "src": ["*"], ');
    localCli(statusJson());
    const snap = await collectTailmeshSnapshot(
      makeConfig({ policySource: 'local-file', policyPath: 'config/policy.hujson' }),
      true,
    );

    expect(snap.policySummary.loaded).toBe(false);
    expect(snap.policySummary.error).toBeTruthy();
    expect(new Set(snap.reachabilityMatrix.cells.flat().map((c) => c.access))).toEqual(new Set(['self', 'unknown']));
  });

  it('requires an API key and tailnet for the tailscale-api policy source', async () => {
    localCli(statusJson());
    const snap = await collectTailmeshSnapshot(makeConfig({ policySource: 'tailscale-api' }), true);

    expect(snap.policySummary).toMatchObject({ loaded: false, source: 'tailscale-api' });
    expect(snap.policySummary.error).toBe(
      'TAILSCALE_API_KEY and tailscale.tailnet are required for tailscale-api policySource.',
    );
    expect(mocks.probeHttpEndpoint).not.toHaveBeenCalled();
  });

  it('reports an expired API key (HTTP 403) on the ACL endpoint without leaking the key', async () => {
    vi.stubEnv('TAILSCALE_API_KEY', API_KEY);
    localCli(statusJson());
    mocks.probeHttpEndpoint.mockResolvedValue(probeResult(403, 'forbidden'));

    const snap = await collectTailmeshSnapshot(
      makeConfig({ policySource: 'tailscale-api', tailnet: 'example.com' }),
      true,
    );

    expect(snap.policySummary.error).toBe('Tailscale API /acl returned HTTP 403');
    expect(snap.warnings).toContain('Policy load error: Tailscale API /acl returned HTTP 403');
    expect(JSON.stringify(snap)).not.toContain(API_KEY);
    expect(mocks.probeHttpEndpoint.mock.calls[0][0]).toBe('https://api.tailscale.com/api/v2/tailnet/example.com/acl');
  });

  it('loads the policy from the Tailscale API and handles transport errors', async () => {
    vi.stubEnv('TAILSCALE_API_KEY', API_KEY);
    localCli(statusJson());
    mocks.probeHttpEndpoint.mockResolvedValueOnce(probeResult(200, POLICY));
    const ok = await collectTailmeshSnapshot(makeConfig({ policySource: 'tailscale-api', tailnet: 'example.com' }), true);
    expect(ok.policySummary).toMatchObject({ loaded: true, source: 'tailscale-api', grantsCount: 2 });

    mocks.probeHttpEndpoint.mockRejectedValueOnce(new Error('The operation was aborted due to timeout'));
    const failed = await collectTailmeshSnapshot(makeConfig({ policySource: 'tailscale-api', tailnet: 'example.com' }), true);
    expect(failed.policySummary.error).toBe('The operation was aborted due to timeout');
  });
});

describe('tailmesh isolation assertions', () => {
  const isolation = [
    {
      id: 'cloud-to-nas-lan-ssh',
      name: 'Cloud cannot SSH the NAS LAN',
      fromNodeId: 'cloud-arm',
      targetHost: '192.168.1.20',
      port: 22,
      expect: 'blocked' as const,
    },
    {
      id: 'nas-to-cloud-https',
      name: 'NAS reaches cloud HTTPS',
      fromNodeId: 'home-nas',
      targetHost: '100.64.0.10',
      port: 443,
      expect: 'allowed' as const,
      description: 'Backups upload',
    },
    { id: 'ghost', name: 'Unknown node', fromNodeId: 'nope', targetHost: '100.64.0.10', port: 1, expect: 'blocked' as const },
  ];

  it('marks expected isolation as unverified until a probe result is recorded', async () => {
    localCli(statusJson());
    const config = makeConfig({ expectedIsolation: isolation });
    const snap = await collectTailmeshSnapshot(config, true);

    expect(snap.isolationChecks.map((c) => [c.id, c.status])).toEqual([
      ['cloud-to-nas-lan-ssh', 'unverified'],
      ['nas-to-cloud-https', 'unverified'],
      ['ghost', 'unverified'],
    ]);
    const blocked = snap.edges.find((e) => e.id === 'iso:cloud-to-nas-lan-ssh');
    expect(blocked).toMatchObject({
      kind: 'isolation-blocked',
      allowed: false,
      isolationStatus: 'unverified',
      targetPeerId: 'subnet:home-nas:192.168.1.0/24',
      label: 'Blocked: :22',
    });
    expect(snap.edges.find((e) => e.id === 'iso:nas-to-cloud-https')).toMatchObject({
      kind: 'isolation-allowed',
      allowed: true,
      targetPeerId: 'cloud-arm',
      description: 'Backups upload',
    });
    // A rule from an unknown node cannot be drawn and must not be invented.
    expect(snap.edges.some((e) => e.id === 'iso:ghost')).toBe(false);

    recordIsolationProbeResults([
      { ...isolation[0], status: 'fail', detail: 'Port 22 answered', checkedAt: '2025-01-01T00:00:00Z' },
    ]);
    expect(getLatestIsolationProbeResults().get('cloud-to-nas-lan-ssh')?.status).toBe('fail');
    const after = await collectTailmeshSnapshot(config, true);
    expect(after.edges.find((e) => e.id === 'iso:cloud-to-nas-lan-ssh')?.isolationStatus).toBe('fail');
    expect(after.isolationChecks[0]).toMatchObject({ status: 'fail', detail: 'Port 22 answered' });
  });
});

describe('determinePeerZone', () => {
  it('classifies peers from tags, routes and configured servers', () => {
    const live = (tags: string[]) => ({ hostName: 'x', dnsName: 'x', tailscaleIp: '100.64.0.1', os: 'linux', online: true, tags });
    expect(determinePeerZone(live(['tag:vault']), undefined, [], [])).toBe('homeserver');
    expect(determinePeerZone(live([]), undefined, [], ['10.0.0.0/24'])).toBe('homeserver');
    expect(determinePeerZone(live(['tag:oci']), undefined, [], [])).toBe('cloud-edge');
    expect(determinePeerZone(live([]), nas, [], [])).toBe('homeserver');
    expect(
      determinePeerZone(live([]), makeServerConfig({ id: 'phone', metricsMode: 'ssh-termux' }), [], []),
    ).toBe('cloud-edge');
    expect(determinePeerZone(live(['tag:laptop']), undefined, [], [])).toBe('admin');
    expect(determinePeerZone(undefined, undefined, [], [])).toBe('admin');
  });
});

describe('parseTailscalePingOutput', () => {
  it('parses a direct path with an averaged RTT', () => {
    const res = parseTailscalePingOutput(
      [
        'pong from home-nas (100.64.0.20) via 203.0.113.20:41641 in 12.4ms',
        'pong from home-nas (100.64.0.20) via 203.0.113.20:41641 in 13.6ms',
      ].join('\n'),
      '100.64.0.20',
      'cloud-arm',
    );
    expect(res).toMatchObject({
      reachable: true,
      connectionType: 'direct',
      endpoint: '203.0.113.20:41641',
      latencyMs: 13,
      fromNodeId: 'cloud-arm',
    });
    expect(res.error).toBeUndefined();
  });

  it('uses the final hop: a DERP -> direct upgrade reports direct latency only', () => {
    const res = parseTailscalePingOutput(
      [
        'pong from laptop (100.64.0.30) via DERP(bom) in 120ms',
        'pong from laptop (100.64.0.30) via 198.51.100.7:41641 in 0.02s',
      ].join('\r\n'),
      '100.64.0.30',
    );
    expect(res).toMatchObject({ connectionType: 'direct', endpoint: '198.51.100.7:41641', latencyMs: 20 });
    expect(res.samples).toEqual([
      { latencyMs: 120, via: 'DERP(bom)' },
      { latencyMs: 20, via: '198.51.100.7:41641' },
    ]);
  });

  it('reports a DERP relay and converts microsecond units', () => {
    const res = parseTailscalePingOutput('pong from x (100.64.0.30) via DERP(fra) in 1500µs', '100.64.0.30');
    expect(res).toMatchObject({ connectionType: 'derp', relay: 'fra', latencyMs: 1.5 });
    expect(res.endpoint).toBeUndefined();
  });

  it('recognises the local node', () => {
    expect(parseTailscalePingOutput('100.64.0.10 is local Tailscale IP', '100.64.0.10')).toMatchObject({
      reachable: true,
      connectionType: 'local',
    });
  });

  it('reports timeouts and garbage as unreachable with an explanation', () => {
    for (const raw of ['', 'timeout waiting for ping reply', 'pong from evil via $(reboot) in NaNms']) {
      const res = parseTailscalePingOutput(raw, '100.64.0.99');
      expect(res).toMatchObject({
        reachable: false,
        connectionType: 'unreachable',
        error: 'Peer did not respond to tailscale ping within timeout',
      });
      expect(res.latencyMs).toBeUndefined();
    }
  });
});

describe('pingTailmeshPeer', () => {
  it('rejects a non-IP target before running anything', async () => {
    await expect(pingTailmeshPeer(makeConfig(), { targetIp: '100.64.0.20; reboot' })).rejects.toThrow();
    expect(mocks.execFileAsync).not.toHaveBeenCalled();
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });

  it('rejects an unknown source node', async () => {
    await expect(pingTailmeshPeer(makeConfig(), { targetIp: '100.64.0.20', fromNodeId: 'ghost' })).rejects.toThrow(
      'Unknown fromNodeId: ghost',
    );
  });

  it('pings via the local CLI and the fresh probe overrides the reported DERP path', async () => {
    localCli(statusJson(), {
      '100.64.0.30': 'pong from laptop (100.64.0.30) via 198.51.100.7:41641 in 9ms',
    });
    const config = makeConfig();
    const res = await pingTailmeshPeer(config, { targetIp: '100.64.0.30' });
    expect(res).toMatchObject({ reachable: true, connectionType: 'direct', latencyMs: 9 });
    expect(res.fromNodeId).toBeUndefined();

    const snap = await collectTailmeshSnapshot(config);
    expect(peerById(snap, 'laptop')).toMatchObject({
      connectionType: 'direct',
      curAddr: '198.51.100.7:41641',
      relay: 'bom',
      latencyMs: 9,
    });
  });

  it('downgrades a peer whose fresh probe was unreachable', async () => {
    localCli(statusJson(), { '100.64.0.20': 'timeout' });
    mocks.execSshRaw.mockResolvedValue(sshResult('', 1, 'no reply'));
    const config = makeConfig();

    const res = await pingTailmeshPeer(config, { targetIp: '100.64.0.20' });
    expect(res).toMatchObject({ reachable: false, connectionType: 'unreachable' });

    const snap = await collectTailmeshSnapshot(config, true);
    const nasPeer = peerById(snap, 'home-nas');
    // Status reported a direct address but the probe failed; the stale endpoint is dropped.
    expect(nasPeer.curAddr).toBeUndefined();
    expect(nasPeer.connectionType).toBe('derp');
  });

  it('runs over SSH from an explicit source node', async () => {
    mocks.execSshRaw.mockResolvedValue(sshResult('pong from laptop (100.64.0.30) via DERP(bom) in 80ms\n'));
    const res = await pingTailmeshPeer(makeConfig(), { targetIp: '100.64.0.30', fromNodeId: 'home-nas' });

    expect(res).toMatchObject({ reachable: true, connectionType: 'derp', relay: 'bom', fromNodeId: 'home-nas' });
    expect(mocks.execSshRaw).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'home-nas' }),
      'timeout 5 tailscale ping -c 3 --timeout 1500ms 100.64.0.30',
      expect.objectContaining({ allowNonZero: true }),
    );
    expect(mocks.execFileAsync).not.toHaveBeenCalled();
  });

  it('falls back to SSH when the local binary is missing', async () => {
    mocks.execSshRaw.mockResolvedValue(sshResult('pong from home-nas (100.64.0.20) via 192.168.1.20:41641 in 3ms'));
    const res = await pingTailmeshPeer(makeConfig(), { targetIp: '100.64.0.20' });

    expect(res).toMatchObject({ reachable: true, connectionType: 'direct', fromNodeId: 'cloud-arm', latencyMs: 3 });
  });

  it('returns an isolated unreachable result when SSH authentication fails', async () => {
    mocks.execSshRaw.mockRejectedValue(new Error('All configured authentication methods failed'));
    const res = await pingTailmeshPeer(makeConfig(), { targetIp: '100.64.0.20', fromNodeId: 'home-nas' });

    expect(res).toMatchObject({
      reachable: false,
      connectionType: 'unreachable',
      fromNodeId: 'home-nas',
      error: 'All configured authentication methods failed',
      samples: [],
    });
  });

  it('explains when there is no transport able to ping', async () => {
    const config = makeHomelabConfig({
      servers: [makeServerConfig({ id: 'phone', metricsMode: 'ssh-termux', ssh: { enabled: false, host: '', username: 'u0' } })],
      tailscale: { peers: [], routes: [] },
    });
    const viaLocal = await pingTailmeshPeer(config, { targetIp: '100.64.0.20' });
    expect(viaLocal).toMatchObject({ reachable: false, error: 'spawn tailscale ENOENT' });

    const viaRemote = await pingTailmeshPeer(config, { targetIp: '100.64.0.20', fromNodeId: 'phone' });
    expect(viaRemote.error).toBe('No local tailscale CLI or SSH host available to execute tailscale ping');
  });
});

describe('pingAllTailmeshPeers', () => {
  it('batches pings over SSH, validates targets and ignores forged result blocks', async () => {
    const status = statusJson({
      peers: {
        nas: { HostName: 'home-nas', TailscaleIPs: ['100.64.0.20'], Online: true, Relay: 'fra' },
        laptop: { HostName: 'laptop', TailscaleIPs: ['100.64.0.30'], Online: true, Relay: 'bom' },
        evil: { HostName: 'evil', TailscaleIPs: ['100.64.0.66$(reboot)'], Online: true },
        down: { HostName: 'down', TailscaleIPs: ['100.64.0.40'], Online: false },
      },
    });
    mocks.execSshRaw.mockImplementation(async (_server: ServerConfig, command: string) => {
      if (command === 'tailscale status --json') return sshResult(status);
      return sshResult(
        [
          '__TM_BEGIN__100.64.0.20',
          'pong from home-nas (100.64.0.20) via 203.0.113.20:41641 in 4ms',
          '__TM_END__',
          '__TM_BEGIN__$(reboot)',
          'pong from evil via 1.2.3.4:1 in 1ms',
          '__TM_END__',
          '__TM_BEGIN__100.64.0.30',
          'timeout waiting for ping',
          '__TM_END__',
        ].join('\n'),
      );
    });

    const { results, snapshot } = await pingAllTailmeshPeers(makeConfig({ sourceNodeId: 'cloud-arm' }));

    const batch = sentSshCommands(mocks.execSshRaw).find((c) => c.startsWith('for ip in'));
    expect(batch).toContain('for ip in 100.64.0.20 100.64.0.30; do');
    expect(batch).not.toContain('reboot');
    expect(batch).not.toContain('100.64.0.40');

    expect(results.map((r) => [r.targetIp, r.reachable, r.connectionType, r.fromNodeId])).toEqual([
      ['100.64.0.20', true, 'direct', 'cloud-arm'],
      ['100.64.0.30', false, 'unreachable', 'cloud-arm'],
    ]);
    expect(snapshot.source).toBe('ssh-cli');
    expect(peerById(snapshot, 'home-nas')).toMatchObject({ connectionType: 'direct', latencyMs: 4 });
  });

  it('pings each peer through the local CLI and tolerates per-peer failures', async () => {
    localCli(statusJson(), {
      '100.64.0.20': 'pong from home-nas (100.64.0.20) via 203.0.113.20:41641 in 2ms',
      '100.64.0.30': execFileError('exit status 1', {
        code: 1,
        stdout: 'pong from laptop (100.64.0.30) via DERP(bom) in 90ms',
        stderr: 'direct connection not established',
      }),
    });

    const { results, snapshot } = await pingAllTailmeshPeers(makeConfig());

    expect(results.map((r) => [r.targetIp, r.connectionType, r.latencyMs])).toEqual([
      ['100.64.0.20', 'direct', 2],
      ['100.64.0.30', 'derp', 90],
    ]);
    expect(snapshot.source).toBe('local-cli');
    expect(peerById(snapshot, 'laptop').latencyMs).toBe(90);
  });

  it('does not ping when only configured fallback peers are known', async () => {
    const { results, snapshot } = await pingAllTailmeshPeers(makeConfig());
    expect(results).toEqual([]);
    expect(snapshot.source).toBe('config-fallback');
    expect(sentSshCommands(mocks.execSshRaw).every((c) => c === 'tailscale status --json')).toBe(true);
  });
});

describe('background path probing', () => {
  it('probes online peers once per cooldown when requested', async () => {
    localCli(statusJson(), {
      '100.64.0.20': 'pong from home-nas (100.64.0.20) via 203.0.113.20:41641 in 6ms',
      '100.64.0.30': 'pong from laptop (100.64.0.30) via DERP(bom) in 70ms',
    });
    const config = makeConfig();

    const snap = await collectTailmeshSnapshot(config, true, true);
    const pingCalls = () => mocks.execFileAsync.mock.calls.filter((c) => c[1][0] === 'ping');
    expect(pingCalls().map((c) => c[1])).toEqual([
      ['ping', '-c', '2', '--timeout', '1200ms', '100.64.0.20'],
      ['ping', '-c', '2', '--timeout', '1200ms', '100.64.0.30'],
    ]);
    expect(peerById(snap, 'home-nas').latencyMs).toBe(6);
    expect(peerById(snap, 'laptop').latencyMs).toBe(70);

    await collectTailmeshSnapshot(config, true, true);
    expect(pingCalls()).toHaveLength(2);
  });
});
