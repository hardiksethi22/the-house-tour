import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContainerInfo, HomelabConfig, ServerConfig } from '../shared/types.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';
import { execFileError, makeTempDir } from './transportMocks.js';

// Transports replaced: the Docker Engine client (dockerode) and the `oci` CLI (child_process).
const mocks = vi.hoisted(() => ({
  dockerCtor: vi.fn<(opts: unknown) => void>(),
  inspect: vi.fn<(name: string) => Promise<{ HostConfig?: { Privileged?: boolean } }>>(),
  execFileAsync: vi.fn<(cmd: string, args: string[], opts?: unknown) => Promise<{ stdout: string; stderr: string }>>(),
}));

vi.mock('dockerode', () => {
  class FakeDocker {
    constructor(opts: unknown) {
      mocks.dockerCtor(opts);
    }
    getContainer(name: string) {
      return { inspect: () => mocks.inspect(name) };
    }
  }
  return { default: FakeDocker };
});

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

const { evaluateDockerSecurity, runDockerSecurityCheck } = await import(
  '../server/collectors/securityAudit/dockerSecurityCheck.js'
);
const { evaluateOciSecurityLists, runExternalProviderChecks } = await import(
  '../server/collectors/securityAudit/externalProviderCheck.js'
);

const CHECKED_AT = '2025-01-01T00:00:00.000Z';

const cloud: ServerConfig = makeServerConfig({
  id: 'cloud',
  name: 'Cloud VPS',
  metricsMode: 'ssh-linux',
  tailscaleIp: '100.64.0.10',
  docker: { mode: 'tcp', host: '192.0.2.10', port: 2375 },
});
const home: ServerConfig = { ...cloud, id: 'home', name: 'Home', lanIp: '192.168.1.20' };

function container(over: Partial<ContainerInfo> & Pick<ContainerInfo, 'name'>): ContainerInfo {
  return {
    id: over.name,
    serverId: 'cloud',
    image: `example/${over.name}:1`,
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

function ids(findings: Array<{ id: string; severity: string }>): string[] {
  return findings.map((f) => `${f.id}=${f.severity}`);
}

afterEach(() => {
  mocks.dockerCtor.mockReset();
  mocks.inspect.mockReset();
  mocks.execFileAsync.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('evaluateDockerSecurity', () => {
  it('reports hosts without Docker as not applicable and idle engines as informational', () => {
    expect(
      ids(evaluateDockerSecurity({ server: { ...cloud, docker: { mode: 'none' } }, containers: [container({ name: 'x' })], checkedAt: CHECKED_AT })),
    ).toEqual(['cloud:docker:not-applicable=pass']);
    expect(
      ids(evaluateDockerSecurity({ server: cloud, containers: [container({ name: 'x', state: 'exited' })], checkedAt: CHECKED_AT })),
    ).toEqual(['cloud:docker:none-running=info']);
  });

  it('escalates wildcard-published database ports on a perimeter-less host to critical', () => {
    const findings = evaluateDockerSecurity({
      server: cloud,
      containers: [
        container({
          name: 'postgres',
          portBindings: [
            { ip: '0.0.0.0', publicPort: 15432, privatePort: 5432, type: 'tcp' },
            { ip: '127.0.0.1', publicPort: 8080, privatePort: 8080, type: 'tcp' },
            { privatePort: 9999, type: 'tcp' },
          ],
        }),
        container({ name: 'web', portBindings: [{ ip: '', publicPort: 80, privatePort: 80, type: 'tcp' }] }),
      ],
      checkedAt: CHECKED_AT,
    });

    const wildcard = findings.find((f) => f.id === 'cloud:docker:wildcard-ports');
    expect(wildcard).toMatchObject({
      severity: 'crit',
      title: 'Docker containers publishing wildcard ports (2)',
      summary: '2 container(s) publish ports on 0.0.0.0/:: — Docker iptables chains bypass UFW rules.',
      evidence: 'postgres: 0.0.0.0:15432->5432/tcp\nweb: 0.0.0.0:80->80/tcp',
      layer: 'cloud-edge',
    });
    expect(wildcard?.remediation?.commands?.[0]).toContain('"100.64.0.10:8080:8080"');
  });

  it('downgrades wildcard exposure to a warning behind LAN NAT or a cloud firewall', () => {
    const containers = [container({ name: 'redis', serverId: 'home', ports: ['[::]:6379->6379/tcp'] })];
    const lan = evaluateDockerSecurity({ server: home, containers, checkedAt: CHECKED_AT });
    expect(lan[0]).toMatchObject({ severity: 'warn', layer: 'home-lan' });
    expect(lan[0].summary).toContain('mitigated by LAN NAT');

    const vcn = evaluateDockerSecurity({ server: cloud, containers, override: { ignoreUfwInactive: true }, checkedAt: CHECKED_AT });
    expect(vcn[0]).toMatchObject({ severity: 'warn' });
    expect(vcn[0].summary).toContain('mitigated by cloud VCN firewall');
  });

  it('parses CLI and API port strings, ignoring loopback binds and junk', () => {
    const findings = evaluateDockerSecurity({
      server: cloud,
      containers: [
        container({
          name: 'mixed',
          ports: [
            '0.0.0.0:8083->80/tcp',
            '0.0.0.0:8083->80/tcp',
            '127.0.0.1:9000->9000/tcp',
            '8443:443/tcp',
            '3306:3306/tcp',
            'not-a-port; rm -rf /',
            '53/udp',
          ],
        }),
        container({ name: 'loopback-only', ports: ['127.0.0.1:5432->5432/tcp'] }),
      ],
      checkedAt: CHECKED_AT,
    });

    expect(findings[0]).toMatchObject({
      id: 'cloud:docker:wildcard-ports',
      severity: 'crit',
      evidence: 'mixed: 0.0.0.0:8083->80/tcp, 0.0.0.0:8443:443/tcp, 0.0.0.0:3306:3306/tcp',
    });
  });

  it('flags raw docker.sock mounts except for socket proxies', () => {
    const findings = evaluateDockerSecurity({
      server: home,
      containers: [
        container({ name: 'portainer', mounts: ['/var/run/docker.sock->/var/run/docker.sock', '/data->/data'] }),
        container({ name: 'socket-proxy', mounts: ['/var/run/docker.sock->/var/run/docker.sock'] }),
        container({ name: 'dp', image: 'tecnativa/docker-socket-proxy:latest', mounts: ['/var/run/docker.sock->/var/run/docker.sock'] }),
      ],
      checkedAt: CHECKED_AT,
    });

    expect(ids(findings)).toEqual(['home:docker:raw-socket-mount=warn']);
    expect(findings[0].evidence).toBe('portainer (example/portainer:1): /var/run/docker.sock->/var/run/docker.sock');
  });

  it('flags privileged containers and host-networked admin ports', () => {
    const findings = evaluateDockerSecurity({
      server: home,
      containers: [
        container({ name: 'vpn', privileged: true }),
        container({ name: 'cockpit', networks: ['host'], ports: ['9090/tcp', '9443/tcp'] }),
        container({ name: 'ha', restartPolicy: 'host', portBindings: [{ ip: '127.0.0.1', publicPort: 8123, privatePort: 3000, type: 'tcp' }] }),
        container({ name: 'plex', networks: ['host'], ports: ['32400/tcp'] }),
      ],
      checkedAt: CHECKED_AT,
    });

    expect(ids(findings)).toEqual(['home:docker:privileged=crit', 'home:docker:host-network-admin=warn']);
    expect(findings[0].summary).toBe('vpn running with --privileged (full host kernel capabilities).');
    expect(findings[1].summary).toBe('cockpit, ha use network_mode=host while serving admin/control-plane ports.');
  });

  it('passes a hardened engine', () => {
    const findings = evaluateDockerSecurity({
      server: home,
      containers: [
        container({ name: 'app', portBindings: [{ ip: '100.64.0.10', publicPort: 8080, privatePort: 80, type: 'tcp' }] }),
        container({ name: 'db', privileged: false }),
      ],
      checkedAt: CHECKED_AT,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        id: 'home:docker:hardened',
        severity: 'pass',
        summary: 'Audited 2 running container(s): no wildcard exposures, raw socket mounts, or privileged flags.',
      }),
    ]);
  });
});

describe('runDockerSecurityCheck', () => {
  it('enriches the privileged flag from a live inspect of this host only', async () => {
    mocks.inspect.mockImplementation(async (name) => ({ HostConfig: { Privileged: name === 'vpn' } }));
    const findings = await runDockerSecurityCheck(cloud, [
      container({ name: 'vpn' }),
      container({ name: 'web' }),
      container({ name: 'known', privileged: false }),
      container({ name: 'stopped', state: 'exited' }),
      container({ name: 'elsewhere', serverId: 'home' }),
    ]);

    expect(mocks.dockerCtor).toHaveBeenCalledWith(expect.objectContaining({ host: '192.0.2.10', port: 2375 }));
    expect(mocks.inspect.mock.calls.map((c) => c[0]).sort()).toEqual(['vpn', 'web']);
    expect(ids(findings)).toEqual(['cloud:docker:privileged=crit']);
    expect(findings[0].summary).toBe('vpn running with --privileged (full host kernel capabilities).');
  });

  it('keeps auditing when inspect is denied by a socket proxy or hangs', async () => {
    vi.useFakeTimers();
    mocks.inspect.mockImplementation((name) =>
      name === 'denied' ? Promise.reject(new Error('(HTTP code 403) forbidden')) : new Promise(() => undefined),
    );
    const pending = runDockerSecurityCheck(cloud, [container({ name: 'denied' }), container({ name: 'hung' })]);
    await vi.advanceTimersByTimeAsync(1500);
    const findings = await pending;

    // Unknown privilege state is not reported as privileged.
    expect(ids(findings)).toEqual(['cloud:docker:hardened=pass']);
  });

  it('does not contact Docker for hosts without an engine or without containers', async () => {
    expect(ids(await runDockerSecurityCheck({ ...cloud, docker: { mode: 'none' } }, [container({ name: 'x' })]))).toEqual([
      'cloud:docker:not-applicable=pass',
    ]);
    expect(ids(await runDockerSecurityCheck(cloud, []))).toEqual(['cloud:docker:none-running=info']);
    const missingSocket = await runDockerSecurityCheck(
      { ...cloud, docker: { mode: 'socket', socketPath: '/nonexistent/docker.sock' } },
      [container({ name: 'web' })],
    );
    expect(ids(missingSocket)).toEqual(['cloud:docker:hardened=pass']);
    expect(mocks.dockerCtor).not.toHaveBeenCalled();
    expect(mocks.inspect).not.toHaveBeenCalled();
  });
});

describe('evaluateOciSecurityLists', () => {
  const rule = (over: Record<string, unknown>) => ({ source: '0.0.0.0/0', ...over });

  it('classifies all-protocol, SSH, PMTUD and scoped ingress rules', () => {
    const findings = evaluateOciSecurityLists(
      JSON.stringify({
        data: [
          { id: 'sl-open', 'display-name': 'wide-open', 'ingress-security-rules': [rule({ protocol: 'all' })] },
          { id: 'sl-ssh-any', 'ingress-security-rules': [rule({ protocol: '6' })] },
          {
            id: 'sl-ssh-range',
            'display-name': 'range',
            'ingress-security-rules': [rule({ protocol: '6', 'tcp-options': { 'destination-port-range': { min: 20, max: 25 } } })],
          },
          {
            id: 'sl-web',
            'display-name': 'web',
            'ingress-security-rules': [
              rule({ protocol: '6', 'tcp-options': { 'destination-port-range': { min: 443, max: 443 } } }),
              rule({ protocol: '1', 'icmp-options': { type: 3, code: 4 } }),
              { source: '10.0.0.0/16', protocol: 'all' },
            ],
          },
        ],
      }),
      CHECKED_AT,
    );

    expect(ids(findings)).toEqual([
      'oci:seclist:sl-open:all-open=crit',
      'oci:seclist:sl-ssh-any:ssh-open=crit',
      'oci:seclist:sl-ssh-range:ssh-open=crit',
      'oci:seclist:sl-web:icmp-pmtud=info',
      'oci:seclist:sl-web:scoped=pass',
    ]);
    expect(findings[0].title).toBe('OCI Security List "wide-open" allows all protocols from 0.0.0.0/0');
    expect(findings[4].summary).toBe(
      'Inspected 3 ingress rule(s); no internet-wide (0.0.0.0/0 or ::/0) TCP/22 or all-protocol exposure.',
    );
  });

  it('tolerates responses without data and rejects non-JSON', () => {
    expect(evaluateOciSecurityLists('{"data": "nope"}', CHECKED_AT)).toEqual([]);
    expect(() => evaluateOciSecurityLists('ServiceError: NotAuthenticated', CHECKED_AT)).toThrow();
  });

  it('flags TCP/22 open to the whole IPv6 internet (::/0) as critical', () => {
    const findings = evaluateOciSecurityLists(
      JSON.stringify({
        data: [
          {
            id: 'sl-v6',
            'ingress-security-rules': [
              { source: '::/0', protocol: '6', 'tcp-options': { 'destination-port-range': { min: 22, max: 22 } } },
            ],
          },
        ],
      }),
      CHECKED_AT,
    );
    expect(ids(findings)).toEqual(['oci:seclist:sl-v6:ssh-open=crit']);
    expect(findings[0].title).toBe('OCI Security List "sl-v6" exposes TCP/22 to ::/0');
  });

  it('reports a list open on both IPv4 and IPv6 once per issue', () => {
    const ssh = { protocol: '6', 'tcp-options': { 'destination-port-range': { min: 22, max: 22 } } };
    const findings = evaluateOciSecurityLists(
      JSON.stringify({
        data: [{ id: 'sl-dual', 'ingress-security-rules': [{ source: '0.0.0.0/0', ...ssh }, { source: '::/0', ...ssh }] }],
      }),
      CHECKED_AT,
    );
    expect(ids(findings)).toEqual(['oci:seclist:sl-dual:ssh-open=crit']);
  });
});

describe('runExternalProviderChecks', () => {
  let tmp: { dir: string; cleanup: () => void };

  beforeEach(() => {
    tmp = makeTempDir('ext-provider-test-');
    fs.mkdirSync(path.join(tmp.dir, 'config'));
    vi.spyOn(process, 'cwd').mockReturnValue(tmp.dir);
    mocks.execFileAsync.mockRejectedValue(execFileError('spawn oci ENOENT'));
  });

  afterEach(() => {
    const calls = mocks.execFileAsync.mock.calls.map((c) => [c[0], ...c[1]]);
    tmp.cleanup();
    // The OCI integration is read-only: only version, list and bucket-list calls are allowed.
    for (const call of calls) {
      expect(call[0]).toBe('oci');
      expect(call.slice(1, 4).join(' ')).toMatch(/^(--version|network security-list list|os bucket list)/);
    }
  });

  function withProviders(externalProviders: NonNullable<HomelabConfig['securityAudit']>['externalProviders']): HomelabConfig {
    return makeHomelabConfig({ securityAudit: { externalProviders } });
  }

  it('does nothing when no external provider is configured', async () => {
    expect(await runExternalProviderChecks(makeHomelabConfig({}))).toEqual([]);
    expect(mocks.execFileAsync).not.toHaveBeenCalled();
  });

  it('imports a validated JSON report from the config directory', async () => {
    fs.writeFileSync(
      path.join(tmp.dir, 'config', 'ext.json'),
      JSON.stringify({
        findings: [
          { id: 'proxmox-fw', severity: 'warn', title: 'Datacenter firewall disabled', summary: 'pve-firewall is off', nodeId: 'pve' },
          { id: 'nas-2fa', severity: 'pass', title: '2FA on', summary: 'ok', remediation: { explanation: 'keep it' } },
        ],
      }),
    );
    const findings = await runExternalProviderChecks(withProviders({ jsonReportPath: 'config/ext.json' }));

    expect(findings.map((f) => [f.id, f.nodeId, f.nodeLabel, f.severity, f.category, f.layer])).toEqual([
      ['ext:proxmox-fw', 'pve', 'Cloud Control Plane', 'warn', 'cloud', 'cloud-edge'],
      ['ext:nas-2fa', 'cloud-control-plane', 'Cloud Control Plane', 'pass', 'cloud', 'cloud-edge'],
    ]);
  });

  it.each([
    ['schema violation', 'config/bad.json', JSON.stringify([{ id: 'x', severity: 'critical', title: 't', summary: 's' }])],
    ['malformed JSON', 'config/bad.json', '{"findings": ['],
    ['path traversal', '../../etc/passwd', null],
    ['missing file', 'config/missing.json', null],
  ])('turns a %s into a single validation warning', async (_label, reportPath, contents) => {
    if (contents !== null) fs.writeFileSync(path.join(tmp.dir, 'config', 'bad.json'), contents);
    const findings = await runExternalProviderChecks(withProviders({ jsonReportPath: reportPath }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      id: 'ext:json-report:error',
      severity: 'warn',
      title: 'External audit JSON report failed validation',
    });
    expect(findings[0].summary.length).toBeGreaterThan(0);
  });

  it('skips OCI cleanly when the CLI is not installed', async () => {
    const findings = await runExternalProviderChecks(withProviders({ oci: { enabled: true, region: 'us-ashburn-1' } }));
    expect(findings).toEqual([]);
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(1);
    expect(mocks.execFileAsync.mock.calls[0][1]).toEqual(['--version']);
  });

  it('runs read-only OCI listings with validated region and compartment', async () => {
    mocks.execFileAsync.mockImplementation(async (_cmd, args) => {
      if (args[0] === '--version') return { stdout: '3.40.0', stderr: '' };
      if (args[0] === 'network') {
        return {
          stdout: JSON.stringify({ data: [{ id: 'sl-1', 'ingress-security-rules': [{ source: '0.0.0.0/0', protocol: '6' }] }] }),
          stderr: '',
        };
      }
      return {
        stdout: JSON.stringify({
          data: [
            { name: 'backups', 'public-access-type': 'NoPublicAccess' },
            { name: 'share', 'public-access-type': 'ObjectRead' },
            {},
          ],
        }),
        stderr: '',
      };
    });
    const compartment = 'ocid1.compartment.oc1..aaaaexample';
    const findings = await runExternalProviderChecks(
      withProviders({ oci: { enabled: true, region: 'us-ashburn-1', compartmentId: compartment } }),
    );

    const listArgs = mocks.execFileAsync.mock.calls.map((c) => c[1]);
    expect(listArgs[1]).toEqual([
      'network', 'security-list', 'list', '--region', 'us-ashburn-1', '--compartment-id', compartment, '--output', 'json',
    ]);
    expect(listArgs[2]).toEqual([
      'os', 'bucket', 'list', '--region', 'us-ashburn-1', '--compartment-id', compartment, '--fields', 'approximateCount', '--output', 'json',
    ]);
    expect(ids(findings)).toEqual([
      'oci:seclist:sl-1:ssh-open=crit',
      'oci:bucket:backups=pass',
      'oci:bucket:share=crit',
      'oci:bucket:unknown=pass',
    ]);
    expect(findings[2].title).toBe('OCI Bucket "share" allows public access (ObjectRead)');
  });

  it('drops hostile region/compartment values instead of passing them to the CLI', async () => {
    mocks.execFileAsync.mockImplementation(async (_cmd, args) => {
      if (args[0] === '--version') return { stdout: '3.40.0', stderr: '' };
      throw execFileError('ServiceError: NotAuthenticated', { code: 1, stdout: '', stderr: 'NotAuthenticated' });
    });
    const findings = await runExternalProviderChecks(
      withProviders({ oci: { enabled: true, region: 'us-ashburn-1; rm -rf /', compartmentId: '$(reboot)' } }),
    );

    // CLI auth failure is skipped quietly rather than surfacing as a crash.
    expect(findings).toEqual([]);
    const allArgs = mocks.execFileAsync.mock.calls.flatMap((c) => c[1]);
    expect(allArgs).not.toContain('--region');
    expect(allArgs).not.toContain('--compartment-id');
    expect(allArgs.join(' ')).not.toMatch(/rm -rf|reboot/);
    // Bucket listing requires a valid compartment, so it is not attempted.
    expect(mocks.execFileAsync.mock.calls.some((c) => c[1][0] === 'os')).toBe(false);
  });

  it('ignores malformed bucket listings', async () => {
    mocks.execFileAsync.mockImplementation(async (_cmd, args) => {
      if (args[0] === '--version') return { stdout: '3.40.0', stderr: '' };
      if (args[0] === 'network') return { stdout: '{"data": []}', stderr: '' };
      return { stdout: '<html>proxy error</html>', stderr: '' };
    });
    const findings = await runExternalProviderChecks(
      withProviders({ oci: { enabled: true, compartmentId: 'ocid1.compartment.oc1..x' } }),
    );
    expect(findings).toEqual([]);
  });
});
