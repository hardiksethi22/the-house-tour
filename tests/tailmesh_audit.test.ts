import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { computeAuditPosture } from '../shared/audit.js';
import type {
  AppConfig,
  AppInsight,
  AuditFinding,
  AuditRunResult,
  ContainerInfo,
  HomelabConfig,
  SanitizedHomelabConfig,
  ServerConfig,
  TailmeshPingResult,
  TailmeshSnapshot,
} from '../shared/types.js';
import { loadHomelabConfig, sanitizeConfig } from '../server/config.js';
import { applyBeszelFallbackToHost } from '../server/beszelMetrics.js';
import {
  extractSubnetRoutes,
  filterSubnetRoutes,
  isTailnetReservedOrHostCidr,
  parseTailscaleStatusJson,
  probeAppHealth,
  reconcileServiceHealth,
} from '../server/collectors.js';
import { buildDemoOverview } from '../server/demoData.js';
import { createAppRuntime } from '../server/index.js';
import { validateAndNormalizeConfig } from '../server/schema.js';
import { resolveSafeConfigFilePath } from '../server/validation.js';
import {
  evaluateTailscalePolicy,
  parseTailscalePolicyHujson,
  stripHujson,
} from '../server/collectors/tailmesh/policyParser.js';
import {
  mergeTailscaleAclPolicy,
  stripHujsonComments,
} from '../scripts/tailscale-acl-sync.mjs';
import { buildDemoTailmeshSnapshot } from '../server/collectors/tailmesh/demo.js';
import {
  determinePeerZone,
  parseTailscaleApiDevices,
  parseTailscalePingOutput,
} from '../server/collectors/tailmesh/collector.js';
import {
  applyRecentTailmeshProbeToPeers,
  clearTailmeshPingState,
  latestPingByTarget,
} from '../server/collectors/tailmesh/pingState.js';
import {
  evaluateOciSecurityLists,
  parseExternalJsonReport,
} from '../server/collectors/securityAudit/externalProviderCheck.js';
import { evaluateDockerSecurity } from '../server/collectors/securityAudit/dockerSecurityCheck.js';
import {
  evaluateFirewallPosture,
  parseGlobalPublicIpv6,
} from '../server/collectors/securityAudit/firewallCheck.js';
import { evaluateListeners, parseSsOutput } from '../server/collectors/securityAudit/listenersCheck.js';
import {
  buildRemoteTcpProbeCommand,
  evaluateIsolationProbeOutcome,
  parseRemoteTcpProbeOutput,
  probeTcpLocal,
} from '../server/collectors/securityAudit/meshIsolationCheck.js';
import { evaluatePublicExposureProbe } from '../server/collectors/securityAudit/publicExposureCheck.js';
import {
  applyAcceptedRisks,
  computeAuditCounts,
  computeAuditDiff,
  loadAuditHistory,
  loadLatestAuditResult,
  removeUiAck,
  runSecurityAudit,
  saveUiAck,
} from '../server/collectors/securityAudit/runner.js';
import {
  evaluateSshHardening,
  parseOpenSshConfigFiles,
} from '../server/collectors/securityAudit/sshHardeningCheck.js';
import { copyToClipboard } from '../client/src/utils/clipboard.js';
import { normalizeDisplayMountPath } from '../client/src/utils/format.js';
import { buildPrivacyRedactor } from '../client/src/utils/privacy.js';
import {
  buildStaticDemoOverview,
  buildStaticDemoTailmeshSnapshot,
  STATIC_DEMO_CONFIG,
} from '../client/src/utils/staticDemo.js';

describe('Tailmesh HuJSON Policy Parser & Reachability Matrix', () => {
  it('strips HuJSON line/block comments and trailing commas without corrupting URLs or CIDRs', () => {
    const raw = `{
      // Top-level comment
      "tagOwners": {
        "tag:cloud": ["autogroup:admin"], /* inline block comment */
      },
      "hosts": {
        "docs": "https://example.com/a//b", // string containing //
        "lan": "192.168.1.0/24",
      },
    }`;
    const stripped = stripHujson(raw);
    const parsed = JSON.parse(stripped) as {
      tagOwners: Record<string, string[]>;
      hosts: Record<string, string>;
    };
    expect(parsed.tagOwners['tag:cloud']).toEqual(['autogroup:admin']);
    expect(parsed.hosts.docs).toBe('https://example.com/a//b');
    expect(parsed.hosts.lan).toBe('192.168.1.0/24');
  });

  it('evaluates ACLs + grants, builds reachability matrix, and flags tag misconfigurations', () => {
    const policyRaw = `{
      "tagOwners": {
        "tag:cloud": ["autogroup:admin"],
        "tag:homeserver": ["tag:homeserver"], // self-ownership bug
        "tag:unused": ["autogroup:admin"],     // unused tag
      },
      "acls": [
        { "action": "accept", "src": ["autogroup:member"], "dst": ["*:*"] },
        { "action": "accept", "src": ["tag:cloud"], "dst": ["tag:homeserver:2049,2375"] },
      ],
      "grants": [
        { "src": ["tag:cloud"], "dst": ["tag:homeserver"], "ip": ["tcp:7007", "tcp:9001"] },
      ],
    }`;

    const policy = parseTailscalePolicyHujson(policyRaw);
    expect(policy.warnings.some((w) => w.id === 'tag-self-owner:tag:homeserver')).toBe(true);
    expect(policy.warnings.some((w) => w.id === 'unused-tag:tag:unused')).toBe(true);

    const peers = [
      {
        id: 'workstation',
        hostName: 'workstation',
        dnsName: 'workstation.example.ts.net',
        tailscaleIp: '100.64.0.2',
        os: 'macOS',
        connectionType: 'self' as const,
        tags: [],
        advertisedRoutes: [],
        approvedRoutes: [],
        online: true,
        zone: 'admin' as const,
      },
      {
        id: 'cloud-node',
        nodeId: 'cloud-node',
        hostName: 'cloud-arm',
        dnsName: 'cloud-arm.example.ts.net',
        tailscaleIp: '100.64.0.10',
        os: 'linux',
        connectionType: 'direct' as const,
        tags: ['tag:cloud'],
        advertisedRoutes: [],
        approvedRoutes: [],
        online: true,
        zone: 'cloud-edge' as const,
      },
      {
        id: 'home-node',
        nodeId: 'home-node',
        hostName: 'home-vault',
        dnsName: 'home-vault.example.ts.net',
        tailscaleIp: '100.64.0.20',
        os: 'linux',
        connectionType: 'direct' as const,
        tags: ['tag:homeserver'],
        advertisedRoutes: ['192.168.1.0/24'],
        approvedRoutes: ['192.168.1.0/24'],
        online: true,
        zone: 'homeserver' as const,
      },
      {
        id: 'orphan-node',
        hostName: 'orphan',
        dnsName: 'orphan.example.ts.net',
        tailscaleIp: '100.64.0.99',
        os: 'linux',
        connectionType: 'derp' as const,
        relay: 'bom',
        tags: ['tag:rogue'], // missing from tagOwners & rules
        advertisedRoutes: [],
        approvedRoutes: [],
        online: true,
        zone: 'cloud-edge' as const,
      },
    ];

    const evalRes = evaluateTailscalePolicy(policy, 'local-file', peers, []);
    expect(evalRes.policySummary.warnings.some((w) => w.id.includes('peer-missing-tagowner:orphan-node:tag:rogue'))).toBe(true);
    expect(evalRes.policySummary.warnings.some((w) => w.id.includes('peer-unreferenced-tag:orphan-node:tag:rogue'))).toBe(true);

    // workstation (idx 0) -> home-node (idx 2) is full *:*
    expect(evalRes.reachabilityMatrix.cells[0][2].access).toBe('full');
    // cloud-node (idx 1) -> home-node (idx 2) is scoped to 2049, 2375, 7007, 9001
    const cloudToHome = evalRes.reachabilityMatrix.cells[1][2];
    expect(cloudToHome.access).toBe('scoped');
    expect(cloudToHome.ports.sort()).toEqual(['2049', '2375', '7007', '9001']);
    expect(cloudToHome.ruleTypes).toEqual(expect.arrayContaining(['acl', 'grant']));
    // home-node (idx 2) -> cloud-node (idx 1) is denied
    expect(evalRes.reachabilityMatrix.cells[2][1].access).toBe('denied');
  });

  it('extracts rich HuJSON policy primitives (groups, hosts, ssh, autoApprovers, nodeAttrs, postures, tests, L7 grant apps)', () => {
    const policyRaw = `{
      "groups": { "group:admins": ["ops@example.com"] },
      "hosts": { "lan": "192.168.1.0/24" },
      "tagOwners": { "tag:srv": ["group:admins"] },
      "postures": { "posture:latestMac": ["node:os == 'macos'"] },
      "grants": [{
        "src": ["group:admins"],
        "dst": ["tag:srv"],
        "ip": ["tcp:443"],
        "app": { "tailscale.com/cap/drive": [{ "shares": ["ro"] }] }
      }],
      "ssh": [{
        "action": "check",
        "src": ["group:admins"],
        "dst": ["tag:srv"],
        "users": ["autogroup:nonroot", "root"],
        "checkPeriod": "12h"
      }],
      "autoApprovers": {
        "routes": { "192.168.1.0/24": ["tag:srv"] },
        "exitNode": ["tag:srv"]
      },
      "nodeAttrs": [{ "target": ["tag:srv"], "attr": ["funnel"] }],
      "tests": [{ "src": "group:admins", "accept": ["tag:srv:443"], "deny": ["lan:22"] }]
    }`;

    const parsed = parseTailscalePolicyHujson(policyRaw);
    const evalRes = evaluateTailscalePolicy(parsed, 'local-file', [], []);
    expect(evalRes.policySummary.groups?.['group:admins']).toEqual(['ops@example.com']);
    expect(evalRes.policySummary.hosts?.lan).toBe('192.168.1.0/24');
    expect(evalRes.policySummary.sshCount).toBe(1);
    expect(evalRes.policySummary.sshRules?.[0].checkPeriod).toBe('12h');
    expect(evalRes.policySummary.autoApprovers?.exitNode).toEqual(['tag:srv']);
    expect(evalRes.policySummary.nodeAttrs?.[0].attr).toEqual(['funnel']);
    expect(evalRes.policySummary.postures?.['posture:latestMac']).toBeTruthy();
    expect(evalRes.policySummary.policyTests?.[0].deny).toEqual(['lan:22']);
    expect(evalRes.policySummary.rules[0].grantApps).toBeDefined();
  });

  it('parses Tailscale REST API devices and tailscale ping output cleanly', () => {
    const devices = parseTailscaleApiDevices(
      JSON.stringify({
        devices: [
          {
            id: 'dev-1',
            hostname: 'home-vault',
            name: 'home-vault.example.ts.net',
            addresses: ['100.64.0.20', 'fd7a:115c:a1e0::20'],
            os: 'linux',
            connectedToControl: true,
            tags: ['tag:homeserver'],
            keyExpiryDisabled: true,
            advertisedRoutes: ['192.168.1.0/24', '100.64.0.20/32'],
            enabledRoutes: ['192.168.1.0/24'],
          },
        ],
      }),
    );
    expect(devices[0].hostName).toBe('home-vault');
    expect(devices[0].advertisedRoutes).toEqual(['192.168.1.0/24']);
    expect(devices[0].expiryDisabled).toBe(true);

    const directPing = parseTailscalePingOutput(
      'pong from home-vault (100.64.0.20) via 203.0.113.10:41641 in 14.2ms\npong from home-vault (100.64.0.20) via 203.0.113.10:41641 in 15.8ms',
      '100.64.0.20',
      'cloud-node',
    );
    expect(directPing.reachable).toBe(true);
    expect(directPing.connectionType).toBe('direct');
    expect(directPing.latencyMs).toBe(15);
    expect(directPing.endpoint).toBe('203.0.113.10:41641');

    const derpPing = parseTailscalePingOutput(
      'pong from edge-phone (100.64.0.30) via DERP(bom) in 46.4ms',
      '100.64.0.30',
    );
    expect(derpPing.reachable).toBe(true);
    expect(derpPing.connectionType).toBe('derp');
    expect(derpPing.relay).toBe('bom');
    expect(derpPing.latencyMs).toBe(46.4);

    // Direct RTT excludes initial DERP hole-punch warm-up hops
    const upgradedPing = parseTailscalePingOutput(
      'pong from phone (100.64.0.30) via DERP(bom) in 52.0ms\npong from phone (100.64.0.30) via 192.0.2.50:41641 in 6.0ms',
      '100.64.0.30',
    );
    expect(upgradedPing.connectionType).toBe('direct');
    expect(upgradedPing.latencyMs).toBe(6);

    // Final reachable hop determines Direct -> DERP fallback transitions too
    const downgradedPing = parseTailscalePingOutput(
      'pong from edge-node (100.64.0.30) via 192.0.2.50:41641 in 12.0ms\npong from edge-node (100.64.0.30) via DERP(nyc) in 48.5ms',
      '100.64.0.30',
    );
    expect(downgradedPing.connectionType).toBe('derp');
    expect(downgradedPing.relay).toBe('nyc');
    expect(downgradedPing.endpoint).toBeUndefined();
    expect(downgradedPing.latencyMs).toBe(48.5);

    // Beszel fallback hydrates SSH-isolated hosts cleanly without dropping container telemetry
    const isolatedCfg = validateAndNormalizeConfig({
      brand: { name: 'Lab', defaultBackdrop: 'white' },
      servers: [
        {
          id: 'edge-mobile',
          name: 'Mobile Node',
          tailscaleIp: '100.64.0.30',
          specs: { cores: 8, memoryGb: 8, diskGb: 128 },
          docker: { mode: 'none' },
          metricsMode: 'ssh-termux',
        },
      ],
    }, 'test.yaml', false);
    expect(isolatedCfg.brand.defaultBackdrop).toBe('white');
    const hydrated = applyBeszelFallbackToHost(
      isolatedCfg.servers[0],
      {
        serverId: 'edge-mobile',
        online: false,
        source: 'fallback',
        lastUpdated: new Date().toISOString(),
        error: 'TCP timeout after 1600ms (100.64.0.30:8022)',
        uptime: 'unreachable',
        cpuPercent: 0,
        memoryUsedGb: 0,
        memoryTotalGb: 8,
        memoryPercent: 0,
        containersRunning: 0,
        containersTotal: 0,
      },
      [
        {
          id: 'sys-1',
          name: 'Mobile Node',
          host: '100.64.0.30',
          status: 'up',
          info: { u: 90060, cpu: 5.4, mp: 42, dp: 25, dt: 31.2, la: [0.2, 0.1, 0.1], bat: [84, 5] },
        },
      ],
      new Map([
        [
          'sys-1',
          {
            system: 'sys-1',
            stats: { cpu: 5.4, m: 7.5, mu: 3.15, mp: 42, d: 128, du: 32, dp: 25 },
          },
        ],
      ]),
    );
    expect(hydrated.online).toBe(true);
    expect(hydrated.error).toBeUndefined();
    expect(hydrated.cpuPercent).toBe(5.4);
    expect(hydrated.memoryUsedGb).toBe(3.15);
    expect(hydrated.batteryPercent).toBe(84);
    expect(hydrated.uptime).toContain('via Beszel');

    // Fresh live probes override stale CurAddr when Direct falls back to DERP, and upgrade DERP -> Direct
    clearTailmeshPingState();
    latestPingByTarget.set('100.64.0.30', {
      targetIp: '100.64.0.30',
      reachable: true,
      connectionType: 'derp',
      relay: 'bom',
      latencyMs: 41.2,
      samples: [{ latencyMs: 41.2, via: 'DERP(bom)' }],
      checkedAt: new Date().toISOString(),
    });
    latestPingByTarget.set('100.64.0.40', {
      targetIp: '100.64.0.40',
      reachable: true,
      connectionType: 'direct',
      endpoint: '203.0.113.88:41641',
      latencyMs: 9.4,
      samples: [{ latencyMs: 9.4, via: '203.0.113.88:41641' }],
      checkedAt: new Date().toISOString(),
    });

    const reconciled = applyRecentTailmeshProbeToPeers([
      {
        hostName: 'edge-phone',
        dnsName: 'edge-phone.example.ts.net',
        tailscaleIp: '100.64.0.30',
        os: 'android',
        online: true,
        curAddr: '192.0.2.30:41641', // stale cached CurAddr
        relay: 'sin',
      },
      {
        hostName: 'idle-peer',
        dnsName: 'idle-peer.example.ts.net',
        tailscaleIp: '100.64.0.40',
        os: 'linux',
        online: true,
        curAddr: undefined,
        relay: 'bom',
      },
    ]);
    expect(reconciled[0].curAddr).toBeUndefined();
    expect(reconciled[0].relay).toBe('bom');
    expect(reconciled[1].curAddr).toBe('203.0.113.88:41641');
    expect(reconciled[1].active).toBe(true);
    clearTailmeshPingState();
  });
});

describe('Security Audit Check Modules', () => {
  it('enforces OpenSSH first-match-wins across sshd_config.d and flags 50-cloud-init.conf precedence trap', () => {
    const trapParsed = parseOpenSshConfigFiles([
      { path: '/etc/ssh/sshd_config.d/99-hardening.conf', content: 'PasswordAuthentication no\nPermitRootLogin no\n' },
      { path: '/etc/ssh/sshd_config.d/50-cloud-init.conf', content: 'PasswordAuthentication yes\n' },
      { path: '/etc/ssh/sshd_config', content: 'PubkeyAuthentication yes\n' },
    ]);
    expect(trapParsed.effective.passwordauthentication).toBe('yes');
    expect(trapParsed.winners.passwordauthentication.file).toBe('/etc/ssh/sshd_config.d/50-cloud-init.conf');

    const trapFindings = evaluateSshHardening({
      serverId: 'cloud-node',
      nodeLabel: 'cloud-arm',
      layer: 'cloud-edge',
      configFiles: [
        { path: '/etc/ssh/sshd_config.d/99-hardening.conf', content: 'PasswordAuthentication no\n' },
        { path: '/etc/ssh/sshd_config.d/50-cloud-init.conf', content: 'PasswordAuthentication yes\n' },
        { path: '/etc/ssh/sshd_config', content: 'KbdInteractiveAuthentication no\n' },
      ],
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(trapFindings[0].severity).toBe('crit');
    expect(trapFindings[0].title).toContain('precedence trap');
    expect(trapFindings[0].remediation?.commands?.join('\n')).toContain('00-hardening.conf');

    // Now rename to 00-hardening.conf -> wins before 50-cloud-init.conf!
    const fixedFindings = evaluateSshHardening({
      serverId: 'cloud-node',
      nodeLabel: 'cloud-arm',
      layer: 'cloud-edge',
      configFiles: [
        { path: '/etc/ssh/sshd_config.d/00-hardening.conf', content: 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' },
        { path: '/etc/ssh/sshd_config.d/50-cloud-init.conf', content: 'PasswordAuthentication yes\n' },
        { path: '/etc/ssh/sshd_config', content: 'PubkeyAuthentication yes\n' },
      ],
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(fixedFindings[0].severity).toBe('pass');
    expect(fixedFindings[0].title).toContain('00-hardening.conf');

    // Termux sshd_config parsing with safe detached restart remediation
    const termuxWeak = evaluateSshHardening({
      serverId: 'edge-node',
      nodeLabel: 'edge-phone',
      layer: 'home-lan',
      isTermux: true,
      configFiles: [
        { path: '$PREFIX/etc/ssh/sshd_config', content: 'Port 8022\nPasswordAuthentication yes\n' },
      ],
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(termuxWeak[0].severity).toBe('crit');
    expect(termuxWeak[0].remediation?.commands?.join('\n')).toContain('setsid sshd');
  });

  it('escalates global public IPv6 + disabled IPv6 firewall + wildcard [::] listeners to CRIT while ignoring Tailscale ULA and honoring override', () => {
    const ip6Raw = [
      '2: eth0    inet6 2603:c020:8001:1234::1/128 scope global',
      '4: tailscale0 inet6 fd7a:115c:a1e0::1234/128 scope global',
      '2: eth0    inet6 fe80::1/64 scope link',
    ].join('\n');
    expect(parseGlobalPublicIpv6(ip6Raw)).toEqual(['2603:c020:8001:1234::1/128']);

    const critRes = evaluateFirewallPosture({
      serverId: 'home-node',
      nodeLabel: 'home-vault',
      layer: 'home-lan',
      ufwStatusRaw: 'Status: active\n',
      defaultUfwRaw: 'IPV6=no\n',
      ip6Raw,
      hasWildcardIpv6Listeners: true,
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(critRes[0].severity).toBe('crit');
    expect(critRes[0].id).toContain('public-ipv6-unfiltered');

    // Tailscale ULA alone must NOT trigger public IPv6 alert
    const ulaOnly = evaluateFirewallPosture({
      serverId: 'home-node',
      nodeLabel: 'home-vault',
      layer: 'home-lan',
      ufwStatusRaw: 'Status: active\n',
      defaultUfwRaw: 'IPV6=no\n',
      ip6Raw: '4: tailscale0 inet6 fd7a:115c:a1e0::1234/128 scope global',
      hasWildcardIpv6Listeners: true,
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(ulaOnly[0].severity).toBe('pass');

    // ignoreUfwInactive override returns PASS with configured reason
    const overrideRes = evaluateFirewallPosture({
      serverId: 'cloud-node',
      nodeLabel: 'cloud-arm',
      layer: 'cloud-edge',
      ufwStatusRaw: 'Status: inactive\n',
      override: {
        ignoreUfwInactive: true,
        ignoreUfwReason: 'Filtered at OCI VCN Security List',
      },
      hasWildcardIpv6Listeners: false,
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(overrideRes[0].severity).toBe('pass');
    expect(overrideRes[0].summary).toContain('Filtered at OCI VCN Security List');
  });

  it('parses ss -tulnp wildcard bindings and detects Tailscale-to-wildcard bind drift', () => {
    const ssSample = [
      'Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'tcp LISTEN 0 128 0.0.0.0:2375 0.0.0.0:* users:(("dockerd",pid=900,fd=3))',
      'tcp LISTEN 0 128 100.64.0.10:8090 0.0.0.0:* users:(("caddy",pid=1100,fd=5))',
      'tcp LISTEN 0 128 [::]:8888 [::]:* users:(("caddy",pid=1100,fd=8))',
    ].join('\n');

    const listeners = parseSsOutput(ssSample);
    expect(listeners.length).toBe(3);

    const evalRes = evaluateListeners({
      serverId: 'home-node',
      nodeLabel: 'home-vault',
      layer: 'home-lan',
      ssRaw: ssSample,
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(evalRes.hasWildcardIpv6Listeners).toBe(true);
    expect(evalRes.findings.some((f) => f.id.includes('docker-api-wildcard') && f.severity === 'crit')).toBe(true);
    expect(evalRes.findings.some((f) => f.id.includes('bind-drift') && f.severity === 'warn')).toBe(true);
  });

  it('evaluates zero-trust mesh isolation probes and public exposure probes accurately', async () => {
    const blockedRule = {
      id: 'c-to-h-ssh',
      name: 'Block cloud -> home SSH',
      fromNodeId: 'cloud-node',
      targetHost: '100.64.0.20',
      port: 22,
      expect: 'blocked' as const,
    };

    const blockedPass = evaluateIsolationProbeOutcome(
      blockedRule,
      'cloud-arm',
      { status: 'timeout', detail: 'timed out' },
      '2026-12-09T00:00:00Z',
    );
    expect(blockedPass.finding.severity).toBe('pass');
    expect(blockedPass.summary.status).toBe('pass');

    const blockedBreach = evaluateIsolationProbeOutcome(
      blockedRule,
      'cloud-arm',
      { status: 'connected', latencyMs: 12, detail: 'connected' },
      '2026-12-09T00:00:00Z',
    );
    expect(blockedBreach.finding.severity).toBe('crit');
    expect(blockedBreach.summary.status).toBe('fail');

    const allowedRule = {
      id: 'c-to-h-nfs',
      name: 'Allow cloud -> home NFSv4',
      fromNodeId: 'cloud-node',
      targetHost: '100.64.0.20',
      port: 2049,
      expect: 'allowed' as const,
    };

    const allowedPass = evaluateIsolationProbeOutcome(
      allowedRule,
      'cloud-arm',
      { status: 'connected', latencyMs: 18, detail: 'connected' },
      '2026-12-09T00:00:00Z',
    );
    expect(allowedPass.finding.severity).toBe('pass');

    const allowedBroken = evaluateIsolationProbeOutcome(
      allowedRule,
      'cloud-arm',
      { status: 'refused', detail: 'refused' },
      '2026-12-09T00:00:00Z',
    );
    expect(allowedBroken.finding.severity).toBe('crit');

    // Public exposure check
    const pubClosedPass = evaluatePublicExposureProbe({
      serverId: 'cloud-node',
      nodeLabel: 'cloud-arm',
      publicIp: '198.51.100.10',
      port: 22,
      expectedState: 'closed',
      outcome: { status: 'timeout', detail: 'timed out' },
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(pubClosedPass.severity).toBe('pass');

    const pubOpenCrit = evaluatePublicExposureProbe({
      serverId: 'cloud-node',
      nodeLabel: 'cloud-arm',
      publicIp: '198.51.100.10',
      port: 22,
      expectedState: 'closed',
      outcome: { status: 'connected', latencyMs: 5, detail: 'connected' },
      checkedAt: '2026-12-09T00:00:00Z',
    });
    expect(pubOpenCrit.severity).toBe('crit');

    // Real local TCP probe against ephemeral Node server
    const tcpServer = net.createServer();
    await new Promise<void>((r) => tcpServer.listen(0, '127.0.0.1', () => r()));
    const port = (tcpServer.address() as net.AddressInfo).port;
    try {
      const okProbe = await probeTcpLocal('127.0.0.1', port, 1500);
      expect(okProbe.status).toBe('connected');
    } finally {
      await new Promise<void>((r) => tcpServer.close(() => r()));
    }
    const closedProbe = await probeTcpLocal('127.0.0.1', port, 1500);
    expect(closedProbe.status).toBe('refused');

    // Shell-injection guard & portable probe output parser
    expect(() => buildRemoteTcpProbeCommand('100.64.0.20;rm -rf /', 22)).toThrow();
    expect(parseRemoteTcpProbeOutput('__PROBE_OK__:14.8', '100.64.0.20', 2049).status).toBe('connected');
    expect(parseRemoteTcpProbeOutput('__PROBE_REFUSED__', '100.64.0.20', 22).status).toBe('refused');
    expect(parseRemoteTcpProbeOutput('__PROBE_UNSUPPORTED__', '100.64.0.20', 22).status).toBe('unsupported');
  });

  it('computes audit drift diffs and applies/expires accepted risks cleanly', () => {
    const prevFindings: AuditFinding[] = [
      {
        id: 'f1',
        nodeId: 'n1',
        nodeLabel: 'node-1',
        category: 'ssh',
        layer: 'cloud-edge',
        severity: 'crit',
        title: 'SSH password auth',
        summary: 'Bad',
        checkedAt: '2026-12-08T00:00:00Z',
      },
      {
        id: 'f2',
        nodeId: 'n1',
        nodeLabel: 'node-1',
        category: 'docker',
        layer: 'cloud-edge',
        severity: 'warn',
        title: 'Wildcard Docker',
        summary: 'Warn',
        checkedAt: '2026-12-08T00:00:00Z',
      },
    ];

    const currFindings: AuditFinding[] = [
      {
        id: 'f2',
        nodeId: 'n1',
        nodeLabel: 'node-1',
        category: 'docker',
        layer: 'cloud-edge',
        severity: 'warn',
        title: 'Wildcard Docker',
        summary: 'Warn',
        checkedAt: '2026-12-09T00:00:00Z',
      },
      {
        id: 'f3',
        nodeId: 'n2',
        nodeLabel: 'node-2',
        category: 'listeners',
        layer: 'home-lan',
        severity: 'crit',
        title: 'Docker API 2375 exposed',
        summary: 'Crit',
        checkedAt: '2026-12-09T00:00:00Z',
      },
    ];

    const acked = applyAcceptedRisks(
      currFindings,
      [{ findingId: 'f2', reason: 'Behind VCN' }],
      [{ findingId: 'f3', reason: 'Expired ack', expiresAt: '2020-01-01', acceptedAt: '2020-01-01' }],
      Date.parse('2026-12-09T00:00:00Z'),
    );
    expect(acked[0].acceptedRisk?.source).toBe('config');
    expect(acked[1].acceptedRisk).toBeUndefined(); // expired!

    const { findingsWithDrift, diff } = computeAuditDiff(acked, {
      runId: 'prev-run',
      counts: computeAuditCounts(prevFindings),
      findings: prevFindings,
    });
    expect(findingsWithDrift.find((f) => f.id === 'f3')?.drift).toBe('new');
    expect(diff?.resolvedIds).toEqual(['f1', 'f2']);
    expect(diff?.newIds).toEqual(['f3']);
    expect(diff?.deltaCrit).toBe(0);
    expect(diff?.deltaWarn).toBe(-1);
  });

  it('audits Docker bindings, raw sockets, privileged containers, and OCI/external JSON reports', async () => {
    const server = {
      id: 'cloud-node',
      name: 'cloud-arm',
      hostname: 'cloud-arm',
      role: 'Cloud',
      mascot: 'cloud-chan' as const,
      accent: 'sky' as const,
      os: 'Ubuntu 22.04',
      arch: 'aarch64',
      tailscaleIp: '100.64.0.10',
      specs: { cores: 4, cpuModel: 'Neoverse-N1', memoryGb: 12 },
      docker: { mode: 'socket' as const },
      metricsMode: 'local-linux' as const,
    };

    const dockerFindings = evaluateDockerSecurity({
      server,
      containers: [
        {
          id: 'c1',
          name: 'immich-server',
          serverId: 'cloud-node',
          image: 'ghcr.io/immich-app/immich-server:latest',
          state: 'running',
          status: 'Up 5 days',
          health: 'healthy',
          ports: ['2283:2283/tcp'],
          portBindings: [{ ip: '0.0.0.0', publicPort: 2283, privatePort: 2283, type: 'tcp' }],
          networks: ['immich'],
          mounts: ['/var/run/docker.sock->/var/run/docker.sock'],
          privileged: true,
          cpuPercent: 1,
          memoryUsedMb: 256,
          memoryLimitMb: 4096,
        },
      ],
      override: { ignoreUfwInactive: true },
      checkedAt: '2026-12-09T00:00:00Z',
    });

    expect(dockerFindings.some((f) => f.id.includes('wildcard-ports') && f.severity === 'warn')).toBe(true);
    expect(dockerFindings.some((f) => f.id.includes('raw-socket-mount') && f.severity === 'warn')).toBe(true);
    expect(dockerFindings.some((f) => f.id.includes('privileged') && f.severity === 'crit')).toBe(true);

    const ociFindings = evaluateOciSecurityLists(
      JSON.stringify({
        data: [
          {
            id: 'ocid1.securitylist.oc1.phx.aaaa',
            'display-name': 'vcn-default',
            'ingress-security-rules': [
              {
                source: '0.0.0.0/0',
                protocol: '6',
                'tcp-options': { 'destination-port-range': { min: 22, max: 22 } },
              },
              {
                source: '0.0.0.0/0',
                protocol: '1',
                'icmp-options': { type: 3, code: 4 },
              },
            ],
          },
        ],
      }),
      '2026-12-09T00:00:00Z',
    );
    expect(ociFindings.some((f) => f.id.includes('ssh-open') && f.severity === 'crit')).toBe(true);
    expect(ociFindings.some((f) => f.id.includes('icmp-pmtud') && f.severity === 'info')).toBe(true);

    const extFindings = parseExternalJsonReport(
      JSON.stringify([
        {
          id: 'proxmox-fw-1',
          nodeLabel: 'Hypervisor',
          severity: 'pass',
          title: 'Cluster firewall enabled',
          summary: 'All hypervisor nodes enforce datacenter firewall rules.',
        },
      ]),
      '2026-12-09T00:00:00Z',
    );
    expect(extFindings[0].category).toBe('cloud');
    expect(extFindings[0].severity).toBe('pass');

    // Persistence & READ_ONLY behavior for audit runner + acks
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-audit-store-'));
    const cfg: HomelabConfig = {
      brand: { name: 'Lab', subtitle: 'Sub', defaultBackdrop: 'graphite', showMascots: false },
      integrations: {},
      servers: [
        {
          id: 'n1',
          name: 'node-1',
          hostname: 'node-1',
          role: 'Test',
          mascot: 'cloud-chan',
          accent: 'sky',
          os: 'Linux',
          arch: 'x86_64',
          tailscaleIp: '100.64.0.10',
          specs: { cores: 2, cpuModel: 'x86', memoryGb: 4 },
          docker: { mode: 'none' },
          metricsMode: 'ssh-linux',
        },
      ],
      apps: [],
      flows: [],
      securityAudit: {
        enabled: true,
        checks: {
          firewall: false,
          ssh: false,
          listeners: false,
          docker: true,
          meshIsolation: false,
          publicExposure: false,
          externalProviders: false,
        },
      },
    };
    try {
      const r1 = await runSecurityAudit(cfg, { dataDir: tmpDir });
      expect(r1.counts.total).toBeGreaterThanOrEqual(1);
      expect(loadAuditHistory(tmpDir).length).toBe(1);
      expect(loadLatestAuditResult(cfg, tmpDir)?.runId).toBe(r1.runId);

      saveUiAck({ findingId: 'n1:docker:not-applicable', reason: 'Test ack' }, tmpDir);
      expect(loadLatestAuditResult(cfg, tmpDir)?.findings.length).toBeGreaterThanOrEqual(1);
      removeUiAck('n1:docker:not-applicable', tmpDir);

      process.env.READ_ONLY = 'true';
      const r2 = await runSecurityAudit(cfg, { dataDir: tmpDir });
      expect(r2.runId).not.toBe(r1.runId);
      // READ_ONLY=true must NOT append a second entry to disk history
      expect(loadAuditHistory(tmpDir).length).toBe(1);
    } finally {
      delete process.env.READ_ONLY;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Privacy Mode Redaction on Tailmesh & Audit Evidence', () => {
  it('deterministically redacts IPs, CIDRs, IPv6, DERP codes, OCIDs, emails, and nested JSON exports', () => {
    const cfg: SanitizedHomelabConfig = {
      demoMode: true,
      readOnly: false,
      authMode: 'none',
      terminalPinRequired: false,
      configuredSecretKeys: [],
      brand: {
        name: 'sethihomelab',
        subtitle: 'Mesh Control',
        defaultBackdrop: 'graphite',
        showMascots: true,
      },
      integrations: {},
      servers: [
        {
          id: 'cloud-node',
          name: 'my-real-cloud',
          hostname: 'cloud-real-host',
          role: 'Cloud',
          mascot: 'cloud-chan',
          accent: 'sky',
          os: 'Ubuntu',
          arch: 'aarch64',
          tailscaleIp: '100.88.12.34',
          specs: { cores: 4, cpuModel: 'ARM', memoryGb: 12 },
          sshEnabled: true,
          sshUsername: 'ubuntu',
          dockerEnabled: true,
          dockerMode: 'socket',
          metricsMode: 'ssh-linux',
        },
      ],
      apps: [],
      flows: [],
      tailscale: {
        tailnetName: 'my-secret-tailnet.ts.net',
        peers: [],
        routes: [],
      },
    };

    const redactor = buildPrivacyRedactor(cfg);
    expect(redactor.redactText('Subnet 192.168.1.0/24 via DERP(bom)')).toBe(
      'Subnet 192.0.2.0/24 via DERP(rel)',
    );
    expect(redactor.redactText('Global IPv6: 2603:c020:8001::1 at 12:34:56')).toMatch(
      /^Global IPv6: 2001:db8::[0-9a-f]+ at 12:34:56$/,
    );
    expect(
      redactor.redactText('ocid1.securitylist.oc1.ap-mumbai-1.aaaaaaaaxyz owner=alice@realcorp.io'),
    ).toBe('ocid1.resource.oc1.redacted owner=admin@example.com');

    const staticSnap = buildStaticDemoTailmeshSnapshot(cfg);
    const redactedSnap = redactor.redactObject(staticSnap);
    const serialized = JSON.stringify(redactedSnap);
    expect(serialized).not.toContain('my-real-cloud');
    expect(serialized).not.toContain('100.88.12.34');
    expect(serialized).not.toContain('my-secret-tailnet.ts.net');
    expect(serialized).not.toContain('DERP(bom)');
    expect(serialized).not.toContain('192.168.1.0/24');
    expect(serialized).not.toContain('ops@example.com');
  });
});

describe('Config Schema Extensions, Path Guard & API Integration', () => {
  it('validates new tailscale + securityAudit schema fields and rejects path traversal', () => {
    const normalized: HomelabConfig = validateAndNormalizeConfig(
      {
        nodes: [{ id: 'n1', name: 'node-1', host: '100.64.0.10' }],
        tailscale: {
          sourceNodeId: 'n1',
          tailnet: 'example.ts.net',
          policySource: 'local-file',
          policyPath: './config/acl.hujson',
          expectedIsolation: [
            {
              id: 'iso-1',
              name: 'Block SSH',
              fromNodeId: 'n1',
              targetHost: '100.64.0.20',
              port: 22,
              expect: 'blocked',
            },
          ],
        },
        securityAudit: {
          enabled: true,
          maxHistory: 15,
          nodeOverrides: {
            n1: {
              ignoreUfwInactive: true,
              ignoreUfwReason: 'VCN firewall',
              publicIp: '198.51.100.10',
              expectedClosedPublicPorts: [22],
            },
          },
        },
      },
      'test.yaml',
      false,
    );

    expect(normalized.tailscale?.sourceNodeId).toBe('n1');
    expect(normalized.tailscale?.expectedIsolation?.length).toBe(1);
    expect(normalized.securityAudit?.maxHistory).toBe(15);

    const sanitized = sanitizeConfig(normalized, false, false);
    const dumped = JSON.stringify(sanitized);
    expect(dumped).not.toContain('policyPath');
    expect(sanitized.tailscale?.policyConfigured).toBe(true);

    expect(() => resolveSafeConfigFilePath('../../etc/passwd')).toThrow(/traversal/i);
    expect(() => resolveSafeConfigFilePath('/etc/passwd')).toThrow(/outside permitted/i);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-safe-path-'));
    const validFile = path.join(tmpDir, 'acl.hujson');
    fs.writeFileSync(validFile, '{}', 'utf8');
    try {
      expect(resolveSafeConfigFilePath(validFile, [tmpDir])).toBe(fs.realpathSync(validFile));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('HTTP Endpoints (Tailmesh & Security Audit in Demo & Read-Only Modes)', () => {
    let server: http.Server;
    let baseUrl: string;
    let stopTelemetry: () => void;
    let prevConfigEnv: string | undefined;
    let prevDemoEnv: string | undefined;
    let prevReadOnlyEnv: string | undefined;

    beforeAll(async () => {
      prevConfigEnv = process.env.HOMELAB_CONFIG;
      prevDemoEnv = process.env.DEMO_MODE;
      prevReadOnlyEnv = process.env.READ_ONLY;
      process.env.HOMELAB_CONFIG = path.resolve(process.cwd(), 'config/config.example.yaml');
      process.env.DEMO_MODE = 'true';
      delete process.env.READ_ONLY;

      const loaded = loadHomelabConfig(process.cwd());
      const runtime = createAppRuntime(loaded);
      stopTelemetry = () => runtime.telemetry.stop();

      server = http.createServer(runtime.app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as net.AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      if (prevConfigEnv === undefined) delete process.env.HOMELAB_CONFIG;
      else process.env.HOMELAB_CONFIG = prevConfigEnv;
      if (prevDemoEnv === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = prevDemoEnv;
      if (prevReadOnlyEnv === undefined) delete process.env.READ_ONLY;
      else process.env.READ_ONLY = prevReadOnlyEnv;
      stopTelemetry?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('serves /api/tailmesh, validates & rate-limits /api/tailmesh/ping', async () => {
      const tmRes = await fetch(`${baseUrl}/api/tailmesh`);
      expect(tmRes.status).toBe(200);
      const snap = (await tmRes.json()) as TailmeshSnapshot;
      expect(snap.source).toBe('demo');
      expect(snap.peers.length).toBe(5);
      expect(snap.policySummary.loaded).toBe(true);
      expect(snap.subnetZones[0].cidr).toBe('192.168.1.0/24');

      const badPing = await fetch(`${baseUrl}/api/tailmesh/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetIp: '100.64.0.10; id' }),
      });
      expect(badPing.status).toBe(400);

      const goodPing = await fetch(`${baseUrl}/api/tailmesh/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetIp: '100.64.0.20' }),
      });
      expect(goodPing.status).toBe(200);
      const pingBody = (await goodPing.json()) as TailmeshPingResult;
      expect(pingBody.reachable).toBe(true);

      const rateLimited = await fetch(`${baseUrl}/api/tailmesh/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetIp: '100.64.0.20' }),
      });
      expect(rateLimited.status).toBe(429);

      const batchPing = await fetch(`${baseUrl}/api/tailmesh/ping-all`, {
        method: 'POST',
      });
      expect(batchPing.status).toBe(200);
      const batchBody = (await batchPing.json()) as {
        results: TailmeshPingResult[];
        snapshot: TailmeshSnapshot;
      };
      expect(batchBody.results.length).toBeGreaterThanOrEqual(2);
      expect(batchBody.snapshot.peers.length).toBe(5);
    });

    it('serves /api/audit, /api/audit/history, /api/audit/run, and handles ack/read-only rules', async () => {
      const auditRes = await fetch(`${baseUrl}/api/audit`);
      expect(auditRes.status).toBe(200);
      const latest = (await auditRes.json()) as AuditRunResult;
      expect(latest.counts.crit).toBe(0);
      expect(latest.layers.length).toBe(4);

      const histRes = await fetch(`${baseUrl}/api/audit/history`);
      expect(histRes.status).toBe(200);
      const history = (await histRes.json()) as Array<{ counts: { crit: number } }>;
      expect(history.length).toBe(3);
      expect(history.map((h) => h.counts.crit)).toEqual([0, 1, 2]);

      const runRes = await fetch(`${baseUrl}/api/audit/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(runRes.status).toBe(200);

      // Reject acknowledging a PASS finding
      const passFinding = latest.findings.find((f) => f.severity === 'pass')!;
      const passAck = await fetch(`${baseUrl}/api/audit/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ findingId: passFinding.id, reason: 'Should be rejected' }),
      });
      expect(passAck.status).toBe(400);

      // Acknowledge a WARN finding and then restore it
      const warnFinding = latest.findings.find((f) => f.severity === 'warn' && !f.acceptedRisk)!;
      const okAck = await fetch(`${baseUrl}/api/audit/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ findingId: warnFinding.id, reason: 'Accepted in demo test' }),
      });
      expect(okAck.status).toBe(200);
      const okAckBody = (await okAck.json()) as { result: AuditRunResult };
      expect(okAckBody.result.findings.find((f) => f.id === warnFinding.id)?.acceptedRisk?.reason).toBe(
        'Accepted in demo test',
      );

      const delAck = await fetch(`${baseUrl}/api/audit/ack/${encodeURIComponent(warnFinding.id)}`, {
        method: 'DELETE',
      });
      expect(delAck.status).toBe(200);

      // Enforce READ_ONLY=true on ack mutations while still allowing audit run
      process.env.READ_ONLY = 'true';
      try {
        const roAck = await fetch(`${baseUrl}/api/audit/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ findingId: warnFinding.id, reason: 'Blocked in RO' }),
        });
        expect(roAck.status).toBe(403);

        const roRun = await fetch(`${baseUrl}/api/audit/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(roRun.status).toBe(200);
      } finally {
        delete process.env.READ_ONLY;
      }
    });
  });
});

describe('Zero-Trust ACL Service Health, Tailmesh Routing/Zoning, Audit Posture & Mobile Utils', () => {
  const baseServer: ServerConfig = {
    id: 'home-node',
    name: 'core-server-01',
    hostname: 'lab-core',
    role: 'Home Vault',
    mascot: 'home-kun',
    accent: 'peach',
    os: 'Debian 12',
    arch: 'x86_64',
    tailscaleIp: '100.64.0.20',
    lanIp: '192.0.2.20',
    specs: { cores: 8, cpuModel: 'Core i5', memoryGb: 32 },
    docker: { mode: 'tcp' },
    metricsMode: 'ssh-linux',
  };

  const baseApp: AppConfig = {
    id: 'radarr',
    name: 'Radarr',
    description: 'Media manager',
    category: 'media',
    serverId: 'home-node',
    containerName: 'radarr',
    url: 'http://127.0.0.1:1',
    icon: 'film',
    accent: 'amber',
    healthCheckStrategy: 'auto',
    insightConfig: { type: 'radarr' },
  };

  const runningHealthyContainer: ContainerInfo = {
    id: 'c-radarr',
    name: 'radarr',
    serverId: 'home-node',
    image: 'lscr.io/linuxserver/radarr:latest',
    state: 'running',
    status: 'Up 5 days (healthy)',
    health: 'healthy',
    ports: ['7878/tcp'],
    networks: ['media_default'],
    mounts: [],
    cpuPercent: null,
    memoryUsedMb: null,
    memoryLimitMb: null,
  };

  it('uses running Docker container fallback in auto mode when ACL blocks HTTP, and keeps down for stopped/unhealthy containers', async () => {
    const upViaDocker = await probeAppHealth(baseApp, true, {
      containers: [runningHealthyContainer],
      server: baseServer,
    });
    expect(upViaDocker.state).toBe('healthy');
    expect(upViaDocker.reachable).toBe(true);
    expect(upViaDocker.probeSource).toBe('docker-fallback');
    expect(upViaDocker.reason).toContain('via Docker');

    // Reconcile must preserve healthy docker-fallback state even if insight HTTP fetch timed out
    const blockedInsight: AppInsight = {
      appId: 'radarr',
      status: 'degraded',
      summary: 'Insight probe timed out',
      metrics: [],
      updatedAt: new Date().toISOString(),
    };
    const reconciled = reconcileServiceHealth(baseApp, upViaDocker, blockedInsight, true);
    expect(reconciled.state).toBe('healthy');
    expect(reconciled.probeSource).toBe('docker-fallback');

    const stoppedContainer: ContainerInfo = {
      ...runningHealthyContainer,
      state: 'exited',
      status: 'Exited (1)',
      health: 'none',
    };
    const downStopped = await probeAppHealth(baseApp, true, {
      containers: [stoppedContainer],
      server: baseServer,
    });
    expect(downStopped.state).toBe('unreachable');
    expect(downStopped.reachable).toBe(false);

    const unhealthyContainer: ContainerInfo = {
      ...runningHealthyContainer,
      state: 'running',
      status: 'Up 2 hours (unhealthy)',
      health: 'unhealthy',
    };
    const downUnhealthy = await probeAppHealth(baseApp, true, {
      containers: [unhealthyContainer],
      server: baseServer,
    });
    expect(downUnhealthy.state).toBe('unreachable');
    expect(downUnhealthy.reachable).toBe(false);

    const dockerOnly = await probeAppHealth(
      { ...baseApp, healthCheckStrategy: 'docker' },
      true,
      { containers: [runningHealthyContainer], server: baseServer },
    );
    expect(dockerOnly.state).toBe('healthy');
    expect(dockerOnly.probeSource).toBe('docker');
  });

  it('filters CGNAT, Tailscale ULA, and host CIDRs when extracting subnet router advertisements', () => {
    expect(isTailnetReservedOrHostCidr('100.64.0.0/10')).toBe(true);
    expect(isTailnetReservedOrHostCidr('100.88.0.0/16')).toBe(true);
    expect(isTailnetReservedOrHostCidr('100.64.0.20/32')).toBe(true);
    expect(isTailnetReservedOrHostCidr('fd7a:115c:a1e0::/48')).toBe(true);
    expect(isTailnetReservedOrHostCidr('fd7a:115c:a1e0:ab12::/64')).toBe(true);
    expect(isTailnetReservedOrHostCidr('::/0')).toBe(true);
    expect(isTailnetReservedOrHostCidr('0.0.0.0/0')).toBe(true);
    expect(isTailnetReservedOrHostCidr('192.168.1.0/24')).toBe(false);
    expect(isTailnetReservedOrHostCidr('10.20.0.0/16')).toBe(false);

    expect(
      filterSubnetRoutes([
        '100.64.0.10/32',
        '100.64.0.0/10',
        'fd7a:115c:a1e0::/48',
        'fd7a:115c:a1e0::20/128',
        '192.168.1.0/24',
        '0.0.0.0/0',
      ]),
    ).toEqual(['192.168.1.0/24']);

    const extracted = extractSubnetRoutes({
      PrimaryRoutes: ['192.168.1.0/24'],
      AllowedIPs: ['100.64.0.20/32', '100.64.0.0/10', 'fd7a:115c:a1e0::/48', '10.10.0.0/16', '192.168.1.0/24'],
    });
    expect(extracted.approvedRoutes).toEqual(['192.168.1.0/24']);
    expect(extracted.advertisedRoutes).toEqual(['192.168.1.0/24', '10.10.0.0/16']);

    const statusPeers = parseTailscaleStatusJson(
      JSON.stringify({
        Self: {
          HostName: 'home-node',
          DNSName: 'home-node.example.ts.net.',
          TailscaleIPs: ['100.64.0.20'],
          OS: 'linux',
          Online: true,
          PrimaryRoutes: ['192.168.1.0/24'],
          AllowedIPs: ['100.64.0.20/32', 'fd7a:115c:a1e0::/48', '192.168.1.0/24'],
        },
        Peer: {},
      }),
    );
    expect(statusPeers).toHaveLength(1);
    expect(statusPeers[0].isSelf).toBe(true);
    expect(statusPeers[0].approvedRoutes).toEqual(['192.168.1.0/24']);
  });

  it('classifies untagged Android personal devices into admin instead of cloud-edge', () => {
    expect(
      determinePeerZone(
        {
          hostName: 'pixel-phone',
          dnsName: 'pixel-phone.example.ts.net',
          tailscaleIp: '100.64.0.45',
          os: 'android',
          online: true,
          tags: [],
        },
        undefined,
        [],
        [],
      ),
    ).toBe('admin');

    expect(
      determinePeerZone(
        {
          hostName: 'edge-node',
          dnsName: 'edge-node.example.ts.net',
          tailscaleIp: '100.64.0.30',
          os: 'android',
          online: true,
          tags: ['tag:edge'],
        },
        undefined,
        [],
        [],
      ),
    ).toBe('cloud-edge');

    expect(
      determinePeerZone(
        {
          hostName: 'router-box',
          dnsName: 'router-box.example.ts.net',
          tailscaleIp: '100.64.0.20',
          os: 'linux',
          online: true,
          tags: [],
        },
        undefined,
        ['192.168.1.0/24'],
        ['192.168.1.0/24'],
      ),
    ).toBe('homeserver');
  });

  it('keeps Audit severity counts consistent with INFO findings and drives the 4-state posture banner', () => {
    const now = new Date().toISOString();
    const findings: AuditFinding[] = [
      { id: 'f1', nodeLabel: 'n1', category: 'firewall', layer: 'home-lan', severity: 'pass', title: 'UFW active', summary: 'ok', checkedAt: now },
      { id: 'f2', nodeLabel: 'n1', category: 'docker', layer: 'cloud-edge', severity: 'warn', title: 'Docker bind', summary: 'warn', checkedAt: now },
      { id: 'f3', nodeLabel: 'n1', category: 'cloud', layer: 'cloud-edge', severity: 'info', title: 'TLS info', summary: 'info', checkedAt: now },
    ];
    const counts = computeAuditCounts(findings);
    expect(counts.total).toBe(counts.crit + counts.warn + counts.pass + counts.info + counts.accepted);
    expect(counts.info).toBe(1);

    const makeResult = (
      overrideCounts: AuditRunResult['counts'],
      layerStatuses: Array<AuditRunResult['layers'][number]['status']>,
    ): AuditRunResult => ({
      runId: 'r1',
      startedAt: now,
      finishedAt: now,
      durationMs: 100,
      mode: 'demo',
      counts: overrideCounts,
      layers: [
        { id: 'public-internet', label: 'Public Internet', subtitle: '', status: layerStatuses[0], critCount: 0, warnCount: 0, passCount: 1, acceptedCount: 0 },
        { id: 'cloud-edge', label: 'Cloud / Edge', subtitle: '', status: layerStatuses[1], critCount: 0, warnCount: 0, passCount: 1, acceptedCount: 0 },
        { id: 'tailnet-mesh', label: 'Tailnet Mesh', subtitle: '', status: layerStatuses[2], critCount: 0, warnCount: 0, passCount: 1, acceptedCount: 0 },
        { id: 'home-lan', label: 'Home LAN', subtitle: '', status: layerStatuses[3], critCount: 0, warnCount: 0, passCount: 1, acceptedCount: 0 },
      ],
      nodeSummaries: [],
      findings,
    });

    const critPosture = computeAuditPosture(
      makeResult({ crit: 2, warn: 1, pass: 1, info: 0, accepted: 0, total: 4 }, ['exposed', 'verified', 'verified', 'verified']),
    );
    expect(critPosture.tone).toBe('err');
    expect(critPosture.label).toBe('Action Required · 2 Critical');

    const partialPosture = computeAuditPosture(
      makeResult({ crit: 0, warn: 3, pass: 2, info: 1, accepted: 0, total: 6 }, ['unknown', 'warning', 'unknown', 'verified']),
    );
    expect(partialPosture.tone).toBe('warn');
    expect(partialPosture.label).toBe('Partial · 2 Layers Unchecked');
    expect(partialPosture.hint).toContain('publicIp');
    expect(partialPosture.hint).toContain('expectedIsolation');

    const warnHardened = computeAuditPosture(
      makeResult({ crit: 0, warn: 2, pass: 5, info: 1, accepted: 0, total: 8 }, ['verified', 'warning', 'verified', 'verified']),
    );
    expect(warnHardened.tone).toBe('ok');
    expect(warnHardened.label).toBe('Hardened · 0 Critical (2 Warn)');

    const fullyHardened = computeAuditPosture(
      makeResult({ crit: 0, warn: 0, pass: 5, info: 1, accepted: 0, total: 6 }, ['verified', 'verified', 'verified', 'verified']),
    );
    expect(fullyHardened.tone).toBe('ok');
    expect(fullyHardened.label).toBe('Fully Hardened · Critical: 0');
  });

  it('normalizes container /hostfs display mount prefixes without altering non-prefixed paths', () => {
    expect(normalizeDisplayMountPath('/hostfs')).toBe('/');
    expect(normalizeDisplayMountPath('/hostfs/')).toBe('/');
    expect(normalizeDisplayMountPath('/hostfs/mnt/data')).toBe('/mnt/data');
    expect(normalizeDisplayMountPath('/mnt/local')).toBe('/mnt/local');
    expect(normalizeDisplayMountPath('/hostfs-backup/img')).toBe('/hostfs-backup/img');
    expect(normalizeDisplayMountPath('/hostroot/srv/media', '/hostroot')).toBe('/srv/media');
  });

  it('falls back cleanly to textarea + execCommand when navigator.clipboard is unavailable over HTTP', async () => {
    const appended: unknown[] = [];
    const removed: unknown[] = [];
    const mockTextarea = {
      value: '',
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    };
    const execCommandMock = vi.fn(() => true);

    vi.stubGlobal('window', { isSecureContext: false });
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', {
      body: {
        appendChild: (node: unknown) => appended.push(node),
        removeChild: (node: unknown) => removed.push(node),
      },
      createElement: (tag: string) => {
        expect(tag).toBe('textarea');
        return mockTextarea;
      },
      execCommand: execCommandMock,
    });

    try {
      const ok = await copyToClipboard('docker pull caddy:2-alpine', { silent: true });
      expect(ok).toBe(true);
      expect(mockTextarea.value).toBe('docker pull caddy:2-alpine');
      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(appended).toHaveLength(1);
      expect(removed).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps DEMO_MODE and static ?demo=1 fixtures synchronized across Overview and Tailmesh', () => {
    const prevCfg = process.env.HOMELAB_CONFIG;
    process.env.HOMELAB_CONFIG = path.resolve(process.cwd(), 'config/config.example.yaml');
    try {
      const loaded = loadHomelabConfig(process.cwd());
      const serverDemoOverview = buildDemoOverview(loaded.config);
      const serverDemoMesh = buildDemoTailmeshSnapshot(loaded.config);
      expect(serverDemoOverview.tailscalePeers.length).toBe(serverDemoMesh.peers.length);
      expect(serverDemoOverview.tailscalePeers.length).toBe(5);
      expect(Object.values(serverDemoOverview.appHealth).some((h) => h.probeSource === 'docker-fallback')).toBe(true);
    } finally {
      if (prevCfg === undefined) delete process.env.HOMELAB_CONFIG;
      else process.env.HOMELAB_CONFIG = prevCfg;
    }

    const staticOverview = buildStaticDemoOverview(STATIC_DEMO_CONFIG);
    const staticMesh = buildStaticDemoTailmeshSnapshot(STATIC_DEMO_CONFIG);
    expect(staticOverview.tailscalePeers.length).toBe(staticMesh.peers.length);
    expect(staticMesh.peers.filter((p) => p.approvedRoutes.length > 0).length).toBe(1);
    expect(staticMesh.peers.find((p) => p.os === 'android')?.zone).toBe('admin');
    expect(Object.values(staticOverview.appHealth).some((h) => h.probeSource === 'docker-fallback')).toBe(true);
  });

  it('merges tag:cloud -> tag:homeserver SSH/AdGuard ports idempotently across both acls and grants Tailscale schemas', () => {
    const hujson = [
      '{',
      '  // Existing homelab policy',
      '  "acls": [',
      '    {"action": "accept", "proto": "tcp", "src": ["tag:cloud"], "dst": ["tag:homeserver:2049,2375"],},',
      '  ],',
      '}',
    ].join('\n');
    const parsedAcl = JSON.parse(stripHujsonComments(hujson));

    const first = mergeTailscaleAclPolicy(parsedAcl, [
      { src: 'tag:cloud', dst: 'tag:homeserver', ports: ['22', '8083'], comment: 'SSH + AdGuard' },
    ]);
    expect(first.changed).toBe(true);
    expect(first.added[0].ports).toEqual(['22', '8083']);
    expect(first.updatedPolicy.acls).toHaveLength(2);

    const second = mergeTailscaleAclPolicy(first.updatedPolicy, [
      { src: 'tag:cloud', dst: 'tag:homeserver', ports: ['22', '8083'], comment: 'SSH + AdGuard' },
    ]);
    expect(second.changed).toBe(false);

    const grantsPolicy = {
      grants: [
        { src: ['tag:cloud'], dst: ['tag:homeserver'], ip: ['tcp:2375'] },
      ],
    };
    const mergedGrants = mergeTailscaleAclPolicy(grantsPolicy, [
      { src: 'tag:cloud', dst: 'tag:homeserver', ports: ['22', '2375', '8083'], comment: 'SSH + AdGuard' },
    ]);
    expect(mergedGrants.changed).toBe(true);
    expect(mergedGrants.added[0].kind).toBe('grant');
    expect(mergedGrants.added[0].ports).toEqual(['22', '8083']);

    const grantsIdempotent = mergeTailscaleAclPolicy(mergedGrants.updatedPolicy, [
      { src: 'tag:cloud', dst: 'tag:homeserver', ports: ['22', '2375', '8083'], comment: 'SSH + AdGuard' },
    ]);
    expect(grantsIdempotent.changed).toBe(false);
  });
});
