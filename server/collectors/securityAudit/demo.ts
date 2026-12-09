import type {
  AuditAckRequest,
  AuditFinding,
  AuditHistoryEntry,
  AuditRunRequest,
  AuditRunResult,
  HomelabConfig,
} from '../../../shared/types.js';
import {
  applyAcceptedRisks,
  computeAuditCounts,
  computeAuditDiff,
  computeAuditLayers,
  computeNodeSummaries,
  type StoredUiAck,
} from './runner.js';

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
      summary: 'External TCP probe to 198.51.100.10:22 timed out after 3000ms as expected.',
      evidence: 'TCP connect to 198.51.100.10:22 timed out after 3000ms (filtered by cloud VCN security list)',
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
      summary: 'Public TCP 198.51.100.10:443 responded in 11ms (TLS reverse proxy).',
      evidence: 'TCP handshake to 198.51.100.10:443 succeeded in 11ms',
      checkedAt: now,
    },

    // Cloud / Edge layer
    {
      id: `${cloudId}:firewall:override-ok`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'firewall',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'Firewall check satisfied via node override',
      summary: 'UFW inactive (Filtered at Cloud VCN / Security Group layer)',
      evidence: 'Status: inactive\nGlobal IPv6: none\nNode override ignoreUfwInactive=true',
      checkedAt: now,
    },
    {
      id: `${cloudId}:ssh:key-only`,
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'ssh',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'SSH key-only authentication enforced (00-hardening.conf precedence)',
      summary: 'PasswordAuthentication=no, KbdInteractiveAuthentication=no, PermitRootLogin=no.',
      evidence: [
        'Source: OpenSSH config file parser (first-match-wins)',
        'PasswordAuthentication = no (/etc/ssh/sshd_config.d/00-hardening.conf:1)',
        'KbdInteractiveAuthentication = no (/etc/ssh/sshd_config.d/00-hardening.conf:2)',
        'PermitRootLogin = no (/etc/ssh/sshd_config.d/00-hardening.conf:3)',
        'Overridden later drop-in: PasswordAuthentication yes (/etc/ssh/sshd_config.d/50-cloud-init.conf:1)',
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
      summary: 'Inspected 11 socket listeners (2 wildcard HTTP/HTTPS proxy; 0 sensitive wildcards).',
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
      summary: '2 container(s) bind 0.0.0.0/:: (Docker iptables bypasses UFW, mitigated by cloud VCN firewall).',
      evidence: 'immich-server: 0.0.0.0:2283->2283/tcp\nuptime-kuma: 0.0.0.0:3001->3001/tcp',
      remediation: {
        explanation:
          'Bind published Docker ports explicitly to 127.0.0.1 or your Tailscale IP in Compose because Docker iptables chains bypass UFW.',
        commands: [`ports:\n  - "${srvCloud.tailscaleIp}:2283:2283"`, 'docker compose up -d'],
        verifyCommand: 'docker ps --format "table {{.Names}}\\t{{.Ports}}"',
      },
      checkedAt: now,
    },
    {
      id: 'oci:seclist:vcn-default:scoped',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Cloud Control Plane',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'OCI Security List "vcn-default" blocks public SSH & unrestricted ingress',
      summary: 'Inspected 4 ingress rule(s); no 0.0.0.0/0 TCP/22 or all-protocol exposure.',
      evidence: 'Allowed public ingress: TCP 80, TCP 443, ICMP 3:4 (PMTUD); SSH TCP/22 absent from 0.0.0.0/0.',
      checkedAt: now,
    },
    {
      id: 'oci:seclist:vcn-default:icmp-pmtud',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Cloud Control Plane',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'info',
      title: 'OCI Security List "vcn-default" permits ICMP Type 3 Code 4 (PMTUD)',
      summary: 'Standard Path MTU Discovery ingress rule (0.0.0.0/0 ICMP 3:4); safe and recommended for WireGuard/Tailscale.',
      evidence: JSON.stringify(
        {
          source: '0.0.0.0/0',
          protocol: '1',
          'icmp-options': { type: 3, code: 4 },
          description: 'Path MTU Discovery',
        },
        null,
        2,
      ),
      checkedAt: now,
    },
    {
      id: 'oci:bucket:homelab-backups',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Cloud Control Plane',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'OCI Bucket "homelab-backups" enforces NoPublicAccess',
      summary: 'Bucket public-access-type: NoPublicAccess · 0 active Pre-Authenticated Requests (PAR).',
      evidence: 'name=homelab-backups, public-access-type=NoPublicAccess, parCount=0',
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
      title: 'Verified blocked: Cloud -> Home SSH (:22)',
      summary: `${cloudName} -> ${srvHome.tailscaleIp}:22 blocked as expected (timeout).`,
      evidence: `Cloud host cannot reach home server SSH port over tailnet\nTCP connect to ${srvHome.tailscaleIp}:22 timed out after 3000ms`,
      checkedAt: now,
    },
    {
      id: 'isolation:demo-cloud-to-lan-blocked',
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified blocked: Cloud -> Home LAN (192.168.1.0/24)',
      summary: `${cloudName} -> 192.168.1.1:22 blocked as expected (timeout).`,
      evidence: 'Tagged cloud host cannot traverse home subnet router into private LAN\nTCP connect to 192.168.1.1:22 timed out after 3000ms',
      checkedAt: now,
    },
    {
      id: 'isolation:demo-cloud-to-home-nfs-allowed',
      nodeId: cloudId,
      nodeLabel: cloudName,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified allowed: Cloud -> Home NFSv4 (:2049)',
      summary: `${cloudName} -> ${srvHome.tailscaleIp}:2049 reachable as required.`,
      evidence: `Immich photo vault NFSv4 mount permitted over Tailscale\nTCP handshake to ${srvHome.tailscaleIp}:2049 succeeded in 28ms`,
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
      title: 'Host firewall active (IPv4 + IPv6)',
      summary: 'UFW active with IPv6 filtering enabled; incoming default deny, tailscale0 allowed.',
      evidence: [
        'Status: active',
        'Logging: on (low)',
        'Default: deny (incoming), allow (outgoing), disabled (routed)',
        'Anywhere on tailscale0       ALLOW IN    Anywhere',
        'Anywhere (v6) on tailscale0  ALLOW IN    Anywhere (v6)',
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
      title: 'SSH key-only authentication enforced (00-hardening.conf precedence)',
      summary: 'PasswordAuthentication=no, KbdInteractiveAuthentication=no, PermitRootLogin=no.',
      evidence: [
        'Source: sshd -T (effective runtime config)',
        'PasswordAuthentication = no (/etc/ssh/sshd_config.d/00-hardening.conf:1)',
        'KbdInteractiveAuthentication = no (/etc/ssh/sshd_config.d/00-hardening.conf:2)',
        'PermitRootLogin = no (/etc/ssh/sshd_config.d/00-hardening.conf:3)',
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
      summary: 'Inspected 9 socket listeners; NFSv4 and Docker socket proxy bound strictly to Tailscale IP.',
      evidence: [
        `tcp LISTEN 0 64 ${srvHome.tailscaleIp}:2049 0.0.0.0:*`,
        `tcp LISTEN 0 4096 ${srvHome.tailscaleIp}:2375 0.0.0.0:* users:(("socket-proxy",pid=520,fd=6))`,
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
      summary: '1 container(s) bind 0.0.0.0/:: (Docker iptables bypasses UFW, mitigated by LAN NAT).',
      evidence: `jellyfin: 0.0.0.0:8096->8096/tcp`,
      remediation: {
        explanation:
          'Bind Jellyfin explicitly to your Tailscale IP or LAN IP in Compose so UFW iptables bypass is not relied upon.',
        commands: [`ports:\n  - "${srvHome.tailscaleIp}:8096:8096"`, 'docker compose up -d jellyfin'],
        verifyCommand: 'docker ps --format "table {{.Names}}\\t{{.Ports}}"',
      },
      checkedAt: now,
    },
    {
      id: `${edgeId}:firewall:termux`,
      nodeId: edgeId,
      nodeLabel: edgeName,
      category: 'firewall',
      layer: 'home-lan',
      severity: 'pass',
      title: 'Android / Termux non-root network isolation',
      summary: 'Non-root Termux runs inside Android app sandbox; host UFW is not applicable.',
      checkedAt: now,
    },
    {
      id: `${edgeId}:ssh:key-only`,
      nodeId: edgeId,
      nodeLabel: edgeName,
      category: 'ssh',
      layer: 'home-lan',
      severity: 'pass',
      title: 'SSH key-only authentication enforced (sshd_config precedence)',
      summary: 'PasswordAuthentication=no, KbdInteractiveAuthentication=no, PermitRootLogin=no.',
      evidence: 'Source: $PREFIX/etc/ssh/sshd_config\nPasswordAuthentication = no\nPubkeyAuthentication = yes',
      checkedAt: now,
    },
  ];

  // Default accepted risk in Demo Mode (matching config.example.yaml recommendation)
  const defaultDemoConfigAcks = [
    {
      findingId: `${cloudId}:docker:wildcard-ports`,
      reason: 'Cloud VCN security list drops all non-80/443 ingress before reaching Docker iptables',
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
      newIds: ['cloud-node:ssh:weak-auth', 'home-node:firewall:public-ipv6-unfiltered'],
      newTitles: [
        {
          id: 'cloud-node:ssh:weak-auth',
          title: 'SSH hardening overridden by 50-cloud-init.conf',
          nodeLabel: 'cloud-arm-01',
          severity: 'crit',
        },
        {
          id: 'home-node:firewall:public-ipv6-unfiltered',
          title: 'Global IPv6 address exposed without active IPv6 firewall',
          nodeLabel: 'home-vault',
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
      resolvedIds: ['cloud-node:ssh:weak-auth'],
      newIds: [],
      resolvedTitles: [
        {
          id: 'cloud-node:ssh:weak-auth',
          title: 'SSH hardening overridden by 50-cloud-init.conf (renamed to 00-hardening.conf)',
          nodeLabel: 'cloud-arm-01',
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
  const findings = buildBaseDemoFindings(config, now);
  const counts = computeAuditCounts(findings);
  const layers = computeAuditLayers(findings);
  const nodeSummaries = computeNodeSummaries(config, findings, new Set(), now);

  const diff = includeDiff
    ? {
        previousRunId: 'audit-demo-002',
        resolvedIds: ['home-node:firewall:public-ipv6-unfiltered'],
        newIds: [],
        resolvedTitles: [
          {
            id: 'home-node:firewall:public-ipv6-unfiltered',
            title: 'Global IPv6 address exposed without active IPv6 firewall (UFW IPV6=yes enabled)',
            nodeLabel: 'home-vault',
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
