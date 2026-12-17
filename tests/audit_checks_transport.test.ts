import net from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../shared/types.js';
import type { TailscaleExpectedIsolationRule } from '../shared/tailmesh.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';

// Only the SSH transport is replaced: command construction, output parsing and rule evaluation
// run for real against deterministic host output.
const mocks = vi.hoisted(() => ({ execSshRaw: vi.fn() }));

vi.mock('../server/sshClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshClient.js')>()),
  execSshRaw: mocks.execSshRaw,
}));

const { runFirewallCheck } = await import('../server/collectors/securityAudit/firewallCheck.js');
const { runSshHardeningCheck } = await import('../server/collectors/securityAudit/sshHardeningCheck.js');
const { runMeshIsolationChecks } = await import('../server/collectors/securityAudit/meshIsolationCheck.js');
const { runPublicExposureChecks } = await import('../server/collectors/securityAudit/publicExposureCheck.js');

const host: ServerConfig = makeServerConfig({
  id: 'edge-node',
  name: 'edge-node',
  metricsMode: 'ssh-linux',
  ssh: { enabled: true, host: '192.0.2.10', port: 22, username: 'ops', privateKeyPath: '/nonexistent/id_ed25519' },
});

function hostReturns(stdout: string): void {
  mocks.execSshRaw.mockResolvedValueOnce({ stdout: Buffer.from(stdout), stderr: '', exitCode: 0 });
}

function sentCommands(): string[] {
  return mocks.execSshRaw.mock.calls.map((call) => String(call[1]));
}

// The audit is documented as read-only. Remediation commands are shown to the user, never sent.
const MUTATING_COMMAND =
  /\bufw\s+(?:--force\s+)?(?:enable|disable|allow|deny|reload|reset|default)\b|\bsed\s+-i\b|\btee\b|\bsystemctl\s+(?:reload|restart|stop)\b|\brm\s|\bmv\s|\bpkill\b/;

afterEach(() => {
  const commands = sentCommands();
  mocks.execSshRaw.mockReset();
  for (const command of commands) {
    expect(command, 'audit sent a mutating command').not.toMatch(MUTATING_COMMAND);
  }
});

describe('firewall check over SSH', () => {
  it('reports an active IPv4 + IPv6 UFW firewall from a reachable host', async () => {
    hostReturns(
      [
        '__UFW_STATUS__',
        'Status: active',
        'Default: deny (incoming), allow (outgoing), disabled (routed)',
        '22/tcp                     ALLOW IN    Anywhere',
        '22/tcp (v6)                ALLOW IN    Anywhere (v6)',
        '__UFW_CONF__',
        'ENABLED=yes',
        '__UFW_DEF__',
        'IPV6=yes',
        '__NFT__',
        '__IP6__',
        '2: eth0    inet6 2001:db8:1::10/64 scope global dynamic',
      ].join('\n'),
    );

    const [finding] = await runFirewallCheck(host, true);

    expect(sentCommands()).toHaveLength(1);
    expect(sentCommands()[0]).toContain('sudo -n ufw status verbose');
    expect(finding).toMatchObject({
      id: 'edge-node:firewall:active',
      nodeId: 'edge-node',
      severity: 'pass',
      title: 'Host firewall active (IPv4 + IPv6)',
    });
    expect(finding.evidence).toContain('Global public IPv6: 2001:db8:1::10/64');
  });

  it('warns when UFW reports inactive and nftables has no input drop policy', async () => {
    hostReturns(
      ['__UFW_STATUS__', 'Status: inactive', '__UFW_CONF__', 'ENABLED=no', '__UFW_DEF__', '__NFT__', 'table inet filter {', '}', '__IP6__'].join(
        '\n',
      ),
    );

    const [finding] = await runFirewallCheck(host, false);

    expect(finding).toMatchObject({ id: 'edge-node:firewall:inactive', severity: 'warn' });
    expect(finding.summary).toBe('UFW reported Status: inactive on this host.');
    expect(finding.remediation?.commands?.length).toBeGreaterThan(0);
  });

  it('flags IPv4-only nftables filtering on a host with a global IPv6 address', async () => {
    hostReturns(
      [
        '__UFW_STATUS__',
        '__UFW_CONF__',
        '__UFW_DEF__',
        '__NFT__',
        'table ip filter {',
        '  chain input {',
        '    type filter hook input priority filter; policy drop;',
        '  }',
        '}',
        '__IP6__',
        '2: eth0    inet6 2001:db8:1::10/64 scope global dynamic',
        '3: tailscale0    inet6 fd7a:115c:a1e0::1/128 scope global',
      ].join('\n'),
    );

    const [finding] = await runFirewallCheck(host, false);

    expect(finding).toMatchObject({ id: 'edge-node:firewall:ipv6-disabled', severity: 'warn' });
    // The Tailscale ULA is not public and must not be reported.
    expect(finding.summary).toContain('2001:db8:1::10/64');
    expect(finding.summary).not.toContain('fd7a');
  });

  it('does not run host commands for Termux nodes', async () => {
    const [finding] = await runFirewallCheck(host, false, { isTermux: true });

    expect(mocks.execSshRaw).not.toHaveBeenCalled();
    expect(finding).toMatchObject({ id: 'edge-node:firewall:termux', severity: 'pass' });
  });
});

describe('SSH hardening check over SSH', () => {
  it('prefers effective `sshd -T` values over config files and treats a public listener as critical', async () => {
    hostReturns(
      [
        '__SSHD_T__',
        'port 22',
        'passwordauthentication yes',
        'kbdinteractiveauthentication no',
        'permitrootlogin yes',
        'pubkeyauthentication yes',
        '__FILE__:/etc/ssh/sshd_config',
        'Include /etc/ssh/sshd_config.d/*.conf',
        'PasswordAuthentication no',
      ].join('\n'),
    );

    const [finding] = await runSshHardeningCheck(host);

    expect(sentCommands()[0]).toContain('sudo -n sshd -T');
    expect(finding).toMatchObject({ id: 'edge-node:ssh:weak-auth', severity: 'crit' });
    expect(finding.summary).toContain('PasswordAuthentication yes');
    expect(finding.summary).toContain('PermitRootLogin yes');
    expect(finding.evidence).toContain('Source: sshd -T (effective runtime config)');
  });

  it('detects a drop-in precedence trap from config files when `sshd -T` is not permitted', async () => {
    hostReturns(
      [
        '__SSHD_T__',
        '__FILE__:/etc/ssh/sshd_config.d/60-hardening.conf',
        'PasswordAuthentication no',
        '__FILE__:/etc/ssh/sshd_config.d/50-cloud-init.conf',
        'PasswordAuthentication yes',
        '__FILE__:/etc/ssh/sshd_config',
        'ListenAddress 100.64.0.10',
        'KbdInteractiveAuthentication no',
      ].join('\n'),
    );

    const [finding] = await runSshHardeningCheck(host);

    expect(finding).toMatchObject({
      id: 'edge-node:ssh:weak-auth',
      // Listening only on a tailnet address lowers the severity.
      severity: 'warn',
      title: 'SSH hardening overridden by drop-in precedence trap',
    });
    expect(finding.evidence).toContain('50-cloud-init.conf:1 sets passwordauthentication=yes BEFORE 60-hardening.conf:1');
    expect(finding.remediation?.commands).toContain(
      'sudo mv /etc/ssh/sshd_config.d/60-hardening.conf /etc/ssh/sshd_config.d/00-hardening.conf',
    );
  });

  it('passes key-only configurations', async () => {
    hostReturns(
      [
        '__SSHD_T__',
        'passwordauthentication no',
        'kbdinteractiveauthentication no',
        'permitrootlogin prohibit-password',
        'pubkeyauthentication yes',
      ].join('\n'),
    );

    const [finding] = await runSshHardeningCheck(host);

    expect(finding).toMatchObject({ id: 'edge-node:ssh:key-only', severity: 'pass' });
  });

  it('reports configuration it cannot read as unreadable, not as insecure', async () => {
    hostReturns('__SSHD_T__\n');

    const [finding] = await runSshHardeningCheck(host);

    expect(finding).toMatchObject({ id: 'edge-node:ssh:unreadable', severity: 'warn' });
  });
});

describe('mesh isolation probes over SSH', () => {
  const rule = (overrides: Partial<TailscaleExpectedIsolationRule>): TailscaleExpectedIsolationRule => ({
    id: 'rule',
    name: 'rule',
    fromNodeId: 'edge-node',
    targetHost: '100.64.0.20',
    port: 5432,
    expect: 'blocked',
    ...overrides,
  });

  it('evaluates each assertion against the probe result from its source host', async () => {
    mocks.execSshRaw.mockImplementation(async (_server: ServerConfig, command: string) => {
      const out = command.includes("'100.64.0.21' '5432'")
        ? '__PROBE_TIMEOUT__:timed out'
        : command.includes("'100.64.0.22' '443'")
          ? '__PROBE_OK__:12.4'
          : command.includes("'100.64.0.23' '22'")
            ? '__PROBE_OK__:3.0'
            : '';
      return { stdout: Buffer.from(out), stderr: '', exitCode: 0 };
    });
    const config = makeHomelabConfig({
      servers: [host],
      tailscale: {
        peers: [],
        routes: [],
        expectedIsolation: [
          rule({ id: 'db-blocked', name: 'db stays private', targetHost: '100.64.0.21' }),
          rule({ id: 'web-allowed', name: 'web reachable', targetHost: '100.64.0.22', port: 443, expect: 'allowed' }),
          rule({ id: 'ssh-breach', name: 'ssh stays private', targetHost: '100.64.0.23', port: 22 }),
          rule({ id: 'unknown-source', name: 'unknown source', fromNodeId: 'missing-node' }),
        ],
      },
    });

    const findings = await runMeshIsolationChecks(config);
    const byId = Object.fromEntries(findings.map((f) => [f.id, f]));

    expect(byId['isolation:db-blocked']?.severity).toBe('pass');
    expect(byId['isolation:web-allowed']?.severity).toBe('pass');
    expect(byId['isolation:ssh-breach']).toMatchObject({ severity: 'crit', title: 'Isolation breach: ssh stays private' });
    expect(byId['isolation:unknown-source']?.severity).toBe('warn');
    expect(sentCommands()).toHaveLength(3);
  });

  it('never sends a probe for a target that is not a plain host or IP', async () => {
    const config = makeHomelabConfig({
      servers: [host],
      tailscale: {
        peers: [],
        routes: [],
        // Bypasses schema validation on purpose: the probe builder must still refuse it.
        expectedIsolation: [rule({ id: 'injected', targetHost: "100.64.0.20'; touch /tmp/pwned; echo '" })],
      },
    });

    const [finding] = await runMeshIsolationChecks(config);

    expect(mocks.execSshRaw).not.toHaveBeenCalled();
    expect(finding).toMatchObject({ id: 'isolation:injected', severity: 'warn' });
  });

  it('turns an SSH failure into an unverified assertion instead of a pass or breach', async () => {
    mocks.execSshRaw.mockRejectedValueOnce(new Error('All configured authentication methods failed'));
    const config = makeHomelabConfig({
      servers: [host],
      tailscale: { peers: [], routes: [], expectedIsolation: [rule({ id: 'auth-failed' })] },
    });

    const [finding] = await runMeshIsolationChecks(config);

    expect(finding).toMatchObject({ id: 'isolation:auth-failed', severity: 'warn' });
    expect(finding.evidence ?? finding.summary).toContain('All configured authentication methods failed');
  });
});

describe('public exposure probes', () => {
  let listener: net.Server;
  let openPort: number;
  let closedPort: number;

  beforeAll(async () => {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    closedPort = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    listener = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    openPort = (listener.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });

  it('distinguishes expected-closed, unexpectedly open and expected-open ports', async () => {
    const config = makeHomelabConfig({
      servers: [host],
      securityAudit: {
        nodeOverrides: {
          'edge-node': {
            publicIp: '127.0.0.1',
            expectedClosedPublicPorts: [closedPort, openPort],
            expectedOpenPublicPorts: [openPort],
          },
          'filtered-out': { publicIp: '127.0.0.1', expectedClosedPublicPorts: [openPort] },
        },
      },
    });

    const findings = await runPublicExposureChecks(config, new Set(['edge-node']));
    const byId = Object.fromEntries(findings.map((f) => [f.id, f]));

    expect(findings).toHaveLength(3);
    expect(byId[`edge-node:public-exposure:closed-${closedPort}`]?.severity).toBe('pass');
    expect(byId[`edge-node:public-exposure:open-${openPort}`]?.severity).toBe('crit');
    expect(byId[`edge-node:public-exposure:expected-open-${openPort}`]?.severity).toBe('pass');
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });
});
