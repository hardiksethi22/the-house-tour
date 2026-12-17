import type {
  AuditAckRequest,
  AuditFinding,
  AuditHistoryEntry,
  AuditRunRequest,
  AuditRunResult,
  HomelabConfig,
} from '../../../shared/types.js';
import { sortAuditFindings } from '../../../shared/audit.js';
import {
  applyAcceptedRisks,
  computeAuditCounts,
  computeAuditDiff,
  computeAuditLayers,
  computeNodeSummaries,
  type StoredUiAck,
} from './runner.js';
import { PUBLIC_PROBE_LIMITATION } from './publicExposureCheck.js';

const demoUiAcks = new Map<string, StoredUiAck>();
let demoCustomHistory: AuditHistoryEntry[] | null = null;

export function clearDemoAuditState(): void {
  demoUiAcks.clear();
  demoCustomHistory = null;
}

export function ackDemoFinding(req: AuditAckRequest): void {
  demoUiAcks.set(req.findingId, {
    findingId: req.findingId,
    reason: req.reason.trim(),
    expiresAt: req.expiresAt?.trim() || undefined,
    acceptedAt: new Date().toISOString(),
  });
}

export function unackDemoFinding(findingId: string): void {
  demoUiAcks.delete(findingId);
}

function buildBaseDemoFindings(config: HomelabConfig, now: string): AuditFinding[] {
  const srvCloud = config.servers.find((s) => s.id === 'cloud-node') || config.servers[0];
  const srvHome = config.servers.find((s) => s.id === 'home-node') || config.servers[1] || srvCloud;
  const srvEdge = config.servers.find((s) => s.id === 'edge-node') || config.servers[2] || srvCloud;

  const cloudId = srvCloud.id;
  const cloudName = srvCloud.name;
  const homeId = srvHome.id;
  const homeName = srvHome.name;
  const edgeId = srvEdge.id;
  const edgeName = srvEdge.name;

  const findings: AuditFinding[] = [
    // Public Internet layer
    {
      id: `${cloudId}:public-exposure:closed-22`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'public-exposure',
      layer: 'public-internet',
      severity: 'pass',
      title: 'Public port :22 unreachable (timeout)',
      summary: 'TCP probe to 198.51.100.10:22 timed out after 3000ms, as expected for a closed port.',
      evidence: `TCP connect to 198.51.100.10:22 timed out after 3000ms (edge security policy)\n${PUBLIC_PROBE_LIMITATION}`,
      checkedAt: now,
    },
    {
      id: `${cloudId}:public-exposure:expected-open-443`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'public-exposure',
      layer: 'public-internet',
      severity: 'pass',
      title: 'Expected public ingress :443 reachable',
      summary: 'Public TCP 198.51.100.10:443 responded in 11ms (TLS 1.3 reverse proxy).',
      evidence: `TCP handshake to 198.51.100.10:443 succeeded in 11ms\n${PUBLIC_PROBE_LIMITATION}`,
      checkedAt: now,
    },

    // Cloud / Edge layer
    {
      id: `${cloudId}:firewall:active`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'firewall',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'Host firewall active (default deny inbound)',
      summary: 'UFW active with inbound default deny; public ingress scoped cleanly to HTTP/HTTPS.',
      evidence: 'Status: active\nDefault: deny (incoming), allow (outgoing)\n80,443/tcp ALLOW IN Anywhere',
      checkedAt: now,
    },
    {
      id: `${cloudId}:ssh:key-only`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'ssh',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'SSH key-only authentication enforced',
      summary: 'PasswordAuthentication=no, KbdInteractiveAuthentication=no, PermitRootLogin=no.',
      evidence: [
        'Source: sshd -T (effective runtime config)',
        'passwordauthentication no',
        'kbdinteractiveauthentication no',
        'permitrootlogin no',
      ].join('\n'),
      checkedAt: now,
    },
    {
      id: `${cloudId}:listeners:clean`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'listeners',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'No risky wildcard daemon bindings or bind drift',
      summary: 'Inspected 9 socket listeners (2 wildcard HTTP/HTTPS proxy; 0 unauthenticated admin ports).',
      evidence: [
        `tcp LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("caddy",pid=812,fd=7))`,
        `tcp LISTEN 0 4096 0.0.0.0:443 0.0.0.0:* users:(("caddy",pid=812,fd=8))`,
        `tcp LISTEN 0 4096 127.0.0.1:2375 0.0.0.0:* users:(("socket-proxy",pid=901,fd=5))`,
        `tcp LISTEN 0 4096 ${srvCloud.tailscaleIp}:3000 0.0.0.0:* users:(("node",pid=1142,fd=18))`,
      ].join('\n'),
      checkedAt: now,
    },
    {
      id: `${cloudId}:docker:wildcard-ports`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'docker',
      layer: 'cloud-edge',
      severity: 'warn',
      title: 'Docker containers publishing wildcard ports (2)',
      summary: '2 container(s) bind 0.0.0.0/:: behind the upstream firewall perimeter.',
      evidence: 'immich-server: 0.0.0.0:2283->2283/tcp\nuptime-kuma: 0.0.0.0:3001->3001/tcp',
      remediation: {
        explanation:
          'Bind published Docker ports explicitly to 127.0.0.1 or your overlay IP in Compose.',
        commands: [`ports:\n  - "${srvCloud.tailscaleIp}:2283:2283"`, 'docker compose up -d'],
        verifyCommand: 'docker ps --format "table {{.Names}}\\t{{.Ports}}"',
      },
      checkedAt: now,
    },
    {
      id: 'demo:provider:firewall-scoped',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Edge Firewall Policy',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'Edge security group blocks public SSH & database ingress',
      summary: 'Inspected 4 ingress rules; only TCP 80/443 permitted from 0.0.0.0/0.',
      evidence: 'Allowed public ingress: TCP 80, TCP 443; SSH TCP/22 and internal exporter ports dropped.',
      checkedAt: now,
    },
    {
      id: 'demo:provider:tls-cert',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Edge Firewall Policy',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'info',
      title: 'TLS certificate auto-renewal active (68 days remaining)',
      summary: 'ACME TLS 1.3 leaf certificate valid; OCSP stapling healthy.',
      checkedAt: now,
    },
    {
      id: 'demo:bucket:lab-backups',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Edge Firewall Policy',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'Encrypted backup archive bucket is private',
      summary: 'Public bucket access disabled · encryption-at-rest enabled.',
      checkedAt: now,
    },

    // Tailnet Mesh layer
    {
      id: 'isolation:demo-cloud-to-home-ssh-blocked',
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified blocked: Edge -> Core SSH (:22)',
      summary: `${cloudName} -> ${srvHome.tailscaleIp}:22 blocked as expected (timeout).`,
      evidence: `Edge host cannot reach core server SSH port over overlay\nTCP connect to ${srvHome.tailscaleIp}:22 timed out after 3000ms`,
      checkedAt: now,
    },
    {
      id: 'isolation:demo-cloud-to-lan-blocked',
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified blocked: Edge -> Core LAN (192.168.1.0/24)',
      summary: `${cloudName} -> 192.168.1.1:22 blocked as expected (timeout).`,
      evidence: 'Tagged edge proxy cannot traverse home subnet router into private LAN\nTCP connect to 192.168.1.1:22 timed out after 3000ms',
      checkedAt: now,
    },
    {
      id: 'isolation:demo-cloud-to-home-metrics-allowed',
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified allowed: Edge -> Core Metrics (:9090)',
      summary: `${cloudName} -> ${srvHome.tailscaleIp}:9090 reachable as required.`,
      evidence: `Monitoring scrape permitted over overlay\nTCP handshake to ${srvHome.tailscaleIp}:9090 succeeded in 28ms`,
      checkedAt: now,
    },

    // Home LAN & Hosts layer
    {
      id: `${homeId}:firewall:active`,
      nodeId: homeId,
      nodeLabel: homeName,
      category: 'firewall',
      layer: 'home-lan',
      severity: 'pass',
      title: 'Host firewall active (default deny incoming)',
      summary: 'UFW active with incoming default deny and overlay interface allowed.',
      evidence: [
        'Status: active',
        'Default: deny (incoming), allow (outgoing), disabled (routed)',
        'Anywhere on tailscale0       ALLOW IN    Anywhere',
      ].join('\n'),
      checkedAt: now,
    },
    {
      id: `${homeId}:ssh:key-only`,
      nodeId: homeId,
      nodeLabel: homeName,
      category: 'ssh',
      layer: 'home-lan',
      severity: 'pass',
      title: 'SSH key-only authentication enforced',
      summary: 'PasswordAuthentication=no, KbdInteractiveAuthentication=no, PermitRootLogin=no.',
      evidence: [
        'Source: sshd -T (effective runtime config)',
        'passwordauthentication no',
        'kbdinteractiveauthentication no',
        'permitrootlogin no',
      ].join('\n'),
      checkedAt: now,
    },
    {
      id: `${homeId}:listeners:clean`,
      nodeId: homeId,
      nodeLabel: homeName,
      category: 'listeners',
      layer: 'home-lan',
      severity: 'pass',
      title: 'No risky wildcard daemon bindings or bind drift',
      summary: 'Inspected 8 socket listeners; internal metrics and SSH scoped cleanly.',
      evidence: [
        `tcp LISTEN 0 64 ${srvHome.tailscaleIp}:9090 0.0.0.0:*`,
        `tcp LISTEN 0 128 ${srvHome.tailscaleIp}:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))`,
      ].join('\n'),
      checkedAt: now,
    },
    {
      id: `${homeId}:docker:wildcard-ports`,
      nodeId: homeId,
      nodeLabel: homeName,
      category: 'docker',
      layer: 'home-lan',
      severity: 'warn',
      title: 'Docker containers publishing wildcard ports (1)',
      summary: '1 container(s) bind 0.0.0.0/:: (mitigated by private LAN NAT).',
      evidence: `jellyfin: 0.0.0.0:8096->8096/tcp`,
      remediation: {
        explanation:
          'Bind Jellyfin explicitly to your overlay IP or LAN IP in Compose.',
        commands: [`ports:\n  - "${srvHome.tailscaleIp}:8096:8096"`, 'docker compose up -d jellyfin'],
        verifyCommand: 'docker ps --format "table {{.Names}}\\t{{.Ports}}"',
      },
      checkedAt: now,
    },
    {
      id: `${edgeId}:firewall:active`,
      nodeId: edgeId,
      nodeLabel: edgeName,
      category: 'firewall',
      layer: 'home-lan',
      severity: 'pass',
      title: 'Host firewall active on backup node',
      summary: 'nftables default-drop inbound policy active; Syncthing scoped cleanly.',
      checkedAt: now,
    },
    {
      id: `${edgeId}:ssh:key-only`,
      nodeId: edgeId,
      nodeLabel: edgeName,
      category: 'ssh',
      layer: 'home-lan',
      severity: 'pass',
      title: 'SSH key-only authentication enforced',
      summary: 'PasswordAuthentication=no, PermitRootLogin=no.',
      evidence: 'Source: sshd -T\npasswordauthentication no\npubkeyauthentication yes',
      checkedAt: now,
    },
  ];

  // Default accepted risk in Demo Mode (matching config.example.yaml recommendation)
  const defaultDemoConfigAcks = [
    {
      findingId: `${cloudId}:docker:wildcard-ports`,
      reason: 'Upstream cloud firewall blocks all non-80/443 ingress before container host bridges',
    },
    ...(config.securityAudit?.acceptedRisks || []),
  ];

  const uiAcks = Array.from(demoUiAcks.values());
  const withAcks = applyAcceptedRisks(findings, defaultDemoConfigAcks, uiAcks);

  // Mark one warning as persisting from earlier runs
  return withAcks.map((f) =>
    f.id === `${homeId}:docker:wildcard-ports`
      ? { ...f, drift: 'persisting' as const }
      : f,
  );
}

export function buildDemoAuditHistory(config: HomelabConfig): AuditHistoryEntry[] {
  if (demoCustomHistory) return demoCustomHistory;

  const t1 = new Date(Date.now() - 48 * 3600_000).toISOString();
  const t2 = new Date(Date.now() - 24 * 3600_000).toISOString();
  const latest = buildDemoAuditLatest(config, false);

  const run1: AuditHistoryEntry = {
    runId: 'audit-demo-001',
    startedAt: t1,
    finishedAt: t1,
    durationMs: 1420,
    mode: 'demo',
    counts: { crit: 2, warn: 3, pass: 9, info: 1, accepted: 0, total: 15 },
    diff: {
      resolvedIds: [],
      newIds: ['cloud-node:tls:legacy-tls11', 'home-node:docker:privileged-container'],
      newTitles: [
        {
          id: 'cloud-node:tls:legacy-tls11',
          title: 'Legacy TLS 1.1 protocol enabled on staging virtual host',
          nodeLabel: 'edge-proxy-01',
          severity: 'crit',
        },
        {
          id: 'home-node:docker:privileged-container',
          title: 'Privileged sandbox test container running without seccomp profile',
          nodeLabel: 'core-server-01',
          severity: 'crit',
        },
      ],
      deltaCrit: 2,
      deltaWarn: 3,
      deltaPass: 9,
    },
  };

  const run2: AuditHistoryEntry = {
    runId: 'audit-demo-002',
    startedAt: t2,
    finishedAt: t2,
    durationMs: 1280,
    mode: 'demo',
    counts: { crit: 1, warn: 2, pass: 11, info: 1, accepted: 1, total: 16 },
    diff: {
      previousRunId: 'audit-demo-001',
      resolvedIds: ['cloud-node:tls:legacy-tls11'],
      newIds: [],
      resolvedTitles: [
        {
          id: 'cloud-node:tls:legacy-tls11',
          title: 'Legacy TLS 1.1 protocol disabled (minimum enforced at TLS 1.2+)',
          nodeLabel: 'edge-proxy-01',
          severity: 'crit',
        },
      ],
      deltaCrit: -1,
      deltaWarn: -1,
      deltaPass: 2,
    },
  };

  const run3: AuditHistoryEntry = {
    runId: latest.runId,
    startedAt: latest.startedAt,
    finishedAt: latest.finishedAt,
    durationMs: latest.durationMs,
    mode: 'demo',
    counts: latest.counts,
    diff: latest.diff,
  };

  return [run3, run2, run1];
}

export function buildDemoAuditLatest(config: HomelabConfig, includeDiff = true): AuditRunResult {
  const now = new Date().toISOString();
  const findings = sortAuditFindings(buildBaseDemoFindings(config, now));
  const counts = computeAuditCounts(findings);
  const layers = computeAuditLayers(findings);
  const nodeSummaries = computeNodeSummaries(config, findings, new Set(), now);

  const diff = includeDiff
    ? {
        previousRunId: 'audit-demo-002',
        resolvedIds: ['home-node:docker:privileged-container'],
        newIds: [],
        resolvedTitles: [
          {
            id: 'home-node:docker:privileged-container',
            title: 'Privileged test container retired and replaced with rootless worker',
            nodeLabel: 'core-server-01',
            severity: 'crit' as const,
          },
        ],
        deltaCrit: -1,
        deltaWarn: counts.warn - 2,
        deltaPass: counts.pass - 11,
      }
    : undefined;

  return {
    runId: 'audit-demo-003',
    startedAt: now,
    finishedAt: now,
    durationMs: 940,
    mode: 'demo',
    counts,
    layers,
    nodeSummaries,
    findings,
    diff,
  };
}

export function runDemoAudit(config: HomelabConfig, req?: AuditRunRequest): AuditRunResult {
  const now = new Date().toISOString();
  const base = buildDemoAuditLatest(config, false);
  const prevHistory = buildDemoAuditHistory(config);
  const prevTop = prevHistory[0];

  const filterNodes = req?.nodeIds?.length ? new Set(req.nodeIds) : null;
  const filterCats = req?.categories?.length ? new Set(req.categories) : null;

  const findings = base.findings.map((f) => {
    if ((!filterNodes || (f.nodeId && filterNodes.has(f.nodeId))) && (!filterCats || filterCats.has(f.category))) {
      return { ...f, checkedAt: now };
    }
    return f;
  });

  const { findingsWithDrift, diff } = computeAuditDiff(findings, prevTop ? {
    runId: prevTop.runId,
    counts: prevTop.counts,
    findings: base.findings,
  } : undefined);

  const runId = `audit-demo-${Date.now()}`;
  const counts = computeAuditCounts(findingsWithDrift);
  const result: AuditRunResult = {
    runId,
    startedAt: now,
    finishedAt: now,
    durationMs: 780,
    mode: 'demo',
    counts,
    layers: computeAuditLayers(findingsWithDrift),
    nodeSummaries: computeNodeSummaries(config, findingsWithDrift, new Set(), now),
    findings: findingsWithDrift,
    diff,
  };

  demoCustomHistory = [
    {
      runId,
      startedAt: now,
      finishedAt: now,
      durationMs: 780,
      mode: 'demo' as const,
      counts,
      diff,
    },
    ...prevHistory,
  ].slice(0, Math.min(100, Math.max(1, config.securityAudit?.maxHistory ?? 20)));

  return result;
}
