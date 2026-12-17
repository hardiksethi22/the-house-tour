import type {
  HomelabConfig,
  TailmeshEdge,
  TailmeshIsolationSummary,
  TailmeshPeer,
  TailmeshPingRequest,
  TailmeshPingResult,
  TailmeshSnapshot,
  TailmeshSubnetZone,
} from '../../../shared/types.js';
import { evaluateTailscalePolicy, parseTailscalePolicyHujson } from './policyParser.js';

const DEMO_POLICY_HUJSON = `{
  // Demo Tailscale Zero-Trust Policy: Groups, Tags, Grants, SSH & Assertions
  "groups": {
    "group:admins": ["ops@example.com"],
    "group:operators": ["ops@example.com", "oncall@example.com"],
  },
  "hosts": {
    "home-lan": "192.168.1.0/24",
    "nas-vault": "100.64.0.20",
  },
  "tagOwners": {
    "tag:cloud": ["autogroup:admin", "group:admins"],
    "tag:homeserver": ["autogroup:admin"],
    "tag:edge": ["group:admins"],
  },
  "postures": {
    "posture:latestMac": [
      "node:os == 'macos'",
      "node:tsReleaseTrack == 'stable'",
    ],
    "posture:stableClient": [
      "node:tsReleaseTrack == 'stable'",
    ],
  },
  "acls": [
    {
      "action": "accept",
      "src": ["autogroup:member"],
      "dst": ["*:*"],
    },
    {
      "action": "accept",
      "src": ["tag:cloud"],
      "dst": ["tag:homeserver:443,8080,9090,3100"],
    },
    {
      "action": "accept",
      "src": ["tag:edge"],
      "dst": ["tag:cloud:443,8384"],
    },
  ],
  "grants": [
    {
      "src": ["tag:cloud"],
      "dst": ["tag:homeserver"],
      "ip": ["tcp:443", "tcp:8080", "tcp:9090", "tcp:3100"],
      "app": {
        "tailscale.com/cap/drive": [{ "shares": ["media-ro"], "access": "ro" }],
      },
    },
    {
      // Syncthing from the edge device only while it runs a stable client.
      "src": ["tag:edge"],
      "dst": ["tag:homeserver"],
      "ip": ["tcp:22000"],
      "srcPosture": ["posture:stableClient"],
    },
  ],
  "ssh": [
    {
      "action": "check",
      "src": ["group:admins"],
      "dst": ["tag:homeserver", "tag:cloud"],
      "users": ["autogroup:nonroot", "root"],
      "checkPeriod": "12h",
    },
    {
      "action": "accept",
      "src": ["autogroup:member"],
      "dst": ["tag:edge"],
      "users": ["autogroup:nonroot"],
    },
  ],
  "autoApprovers": {
    "routes": {
      "192.168.1.0/24": ["tag:homeserver"],
    },
    "exitNode": ["tag:cloud", "tag:homeserver"],
  },
  "nodeAttrs": [
    {
      "target": ["tag:cloud"],
      "attr": ["funnel"],
    },
    {
      "target": ["autogroup:member"],
      "attr": ["taildrop"],
    },
  ],
  "tests": [
    {
      "src": "tag:cloud",
      "accept": ["tag:homeserver:443", "tag:homeserver:9090"],
      "deny": ["tag:homeserver:22", "home-lan:22"],
    },
    {
      "src": "tag:edge",
      "accept": ["tag:cloud:443", "tag:cloud:8384"],
      "deny": ["tag:homeserver:443", "tag:homeserver:22"],
    },
  ],
}`;

const demoPingOverrides = new Map<string, TailmeshPingResult>();

export function buildDemoTailmeshSnapshot(config: HomelabConfig): TailmeshSnapshot {
  const now = new Date().toISOString();
  const tailnetName = config.tailscale?.tailnetName || 'example.ts.net';

  const srvCloud = config.servers.find((s) => s.id === 'cloud-node') || config.servers[0];
  const srvHome = config.servers.find((s) => s.id === 'home-node') || config.servers[1];
  const srvEdge = config.servers.find((s) => s.id === 'edge-node') || config.servers[2];

  const rawPeers: TailmeshPeer[] = [
    {
      id: 'workstation',
      hostName: 'workstation',
      dnsName: `workstation.${tailnetName}`,
      tailscaleIp: '100.64.0.2',
      os: 'macOS',
      role: 'Admin Workstation',
      connectionType: 'self',
      tags: [],
      userLogin: 'ops@example.com',
      expiryDisabled: false,
      keyExpiry: new Date(Date.now() + 92 * 86400_000).toISOString(),
      advertisedRoutes: [],
      approvedRoutes: [],
      online: true,
      active: true,
      latencyMs: 0.2,
      txBytes: 142_800_000,
      rxBytes: 389_100_000,
      zone: 'admin',
    },
    {
      id: srvCloud?.id || 'cloud-node',
      nodeId: srvCloud?.id || 'cloud-node',
      hostName: srvCloud?.name || 'edge-proxy-01',
      dnsName: `${srvCloud?.hostname || 'edge-proxy'}.${tailnetName}`,
      tailscaleIp: srvCloud?.tailscaleIp || '100.64.0.10',
      os: 'linux',
      role: srvCloud?.role || 'Edge Reverse Proxy',
      connectionType: 'direct',
      curAddr: '198.51.100.10:41641',
      tags: ['tag:cloud'],
      expiryDisabled: true,
      advertisedRoutes: [],
      approvedRoutes: [],
      online: true,
      active: true,
      latencyMs: 14.2,
      txBytes: 512_400_000,
      rxBytes: 842_900_000,
      zone: 'cloud-edge',
      exposedPorts: ['80/443 Caddy', '3000 Dashboard'],
    },
    {
      id: srvHome?.id || 'home-server',
      nodeId: srvHome?.id || 'home-server',
      hostName: srvHome?.name || 'core-server-01',
      dnsName: `${srvHome?.hostname || 'lab-core'}.${tailnetName}`,
      tailscaleIp: srvHome?.tailscaleIp || '100.64.0.20',
      os: 'linux',
      role: srvHome?.role || 'Media & Compute Node',
      connectionType: 'direct',
      curAddr: '203.0.113.42:41641',
      tags: ['tag:homeserver'],
      expiryDisabled: true,
      advertisedRoutes: ['192.168.1.0/24'],
      approvedRoutes: ['192.168.1.0/24'],
      online: true,
      active: true,
      latencyMs: 28.6,
      txBytes: 1_240_000_000,
      rxBytes: 420_500_000,
      zone: 'homeserver',
      exposedPorts: ['443 Internal Web', '8096 Jellyfin', '9090 Prometheus'],
    },
    {
      id: srvEdge?.id || 'backup-nas',
      nodeId: srvEdge?.id || 'backup-nas',
      hostName: srvEdge?.name || 'backup-nas-01',
      dnsName: `${srvEdge?.hostname || 'nas-vault'}.${tailnetName}`,
      tailscaleIp: srvEdge?.tailscaleIp || '100.64.0.30',
      os: 'linux',
      role: srvEdge?.role || 'Encrypted Offsite Sync',
      connectionType: 'derp',
      relay: 'nyc',
      tags: ['tag:edge'],
      expiryDisabled: true,
      advertisedRoutes: [],
      approvedRoutes: [],
      online: true,
      active: false,
      latencyMs: 46.8,
      txBytes: 64_100_000,
      rxBytes: 192_300_000,
      zone: 'cloud-edge',
      exposedPorts: ['8384 Syncthing'],
    },
    {
      id: 'phone-android',
      hostName: 'pixel-phone',
      dnsName: `pixel-phone.${tailnetName}`,
      tailscaleIp: '100.64.0.45',
      os: 'android',
      role: 'Personal Mobile Client',
      connectionType: 'offline',
      tags: [],
      userLogin: 'ops@example.com',
      expiryDisabled: false,
      keyExpiry: new Date(Date.now() + 140 * 86400_000).toISOString(),
      advertisedRoutes: [],
      approvedRoutes: [],
      online: false,
      active: false,
      txBytes: 12_400_000,
      rxBytes: 48_900_000,
      zone: 'admin',
    },
  ];

  const peers: TailmeshPeer[] = rawPeers.map((p): TailmeshPeer => {
    const ping = demoPingOverrides.get(p.tailscaleIp);
    if (!ping) return p;
    const conn: TailmeshPeer['connectionType'] =
      ping.connectionType === 'local'
        ? 'self'
        : ping.connectionType === 'unreachable'
          ? 'offline'
          : ping.connectionType;
    return {
      ...p,
      connectionType: conn,
      latencyMs: ping.latencyMs ?? p.latencyMs,
      relay: ping.relay ?? p.relay,
      curAddr: ping.endpoint ?? p.curAddr,
    };
  });

  const cloudPeer = peers[1];
  const homePeer = peers[2];
  const lanCidr = homePeer.approvedRoutes[0] || '192.168.1.0/24';

  const isolationChecks: TailmeshIsolationSummary[] = [
    {
      id: 'demo-cloud-to-home-ssh-blocked',
      name: 'Cloud -> Home SSH (:22)',
      fromNodeId: cloudPeer.nodeId || cloudPeer.id,
      targetHost: homePeer.tailscaleIp,
      port: 22,
      expect: 'blocked',
      status: 'pass',
      detail: 'TCP connect timed out after 3000ms (verified blocked by Tailscale ACL)',
      checkedAt: now,
      description: 'Cloud host cannot reach home server SSH port over tailnet',
    },
    {
      id: 'demo-cloud-to-lan-blocked',
      name: 'Cloud -> Home LAN (192.168.1.0/24)',
      fromNodeId: cloudPeer.nodeId || cloudPeer.id,
      targetHost: '192.168.1.1',
      port: 22,
      expect: 'blocked',
      status: 'pass',
      detail: 'TCP connect timed out after 3000ms (subnet router access restricted to autogroup:member)',
      checkedAt: now,
      description: 'Tagged cloud host cannot traverse home subnet router into private LAN',
    },
    {
      id: 'demo-cloud-to-home-metrics-allowed',
      name: 'Edge -> Core Metrics (:9090)',
      fromNodeId: cloudPeer.nodeId || cloudPeer.id,
      targetHost: homePeer.tailscaleIp,
      port: 9090,
      expect: 'allowed',
      status: 'pass',
      detail: 'TCP handshake succeeded in 28.4ms',
      checkedAt: now,
      description: 'Prometheus scrape endpoint permitted over Tailscale grant',
    },
  ];

  const subnetZones: TailmeshSubnetZone[] = [
    {
      id: `subnet:${homePeer.id}:${lanCidr}`,
      cidr: lanCidr,
      routerPeerId: homePeer.id,
      routerNodeId: homePeer.nodeId,
      routerName: homePeer.hostName,
      approved: true,
      reachableFromPeers: ['workstation'],
    },
  ];

  const parsedPolicy = parseTailscalePolicyHujson(DEMO_POLICY_HUJSON);
  const { policySummary, reachabilityMatrix, policyEdges } = evaluateTailscalePolicy(
    parsedPolicy,
    'demo',
    peers,
    isolationChecks,
  );

  const edges: TailmeshEdge[] = [
    ...policyEdges,
    {
      id: `subnet:${homePeer.id}->${subnetZones[0].id}`,
      sourcePeerId: homePeer.id,
      targetPeerId: subnetZones[0].id,
      kind: 'subnet',
      connectionType: 'direct',
      ports: ['*'],
      allowed: true,
      label: `Subnet ${lanCidr}`,
    },
    {
      id: 'iso:demo-cloud-to-home-ssh-blocked',
      sourcePeerId: cloudPeer.id,
      targetPeerId: homePeer.id,
      kind: 'isolation-blocked',
      ports: ['22'],
      ruleType: 'isolation',
      allowed: false,
      isolationRuleId: 'demo-cloud-to-home-ssh-blocked',
      isolationStatus: 'pass',
      label: 'Blocked: :22',
      description: 'Cloud host cannot reach home server SSH (:22)',
    },
    {
      id: 'iso:demo-cloud-to-lan-blocked',
      sourcePeerId: cloudPeer.id,
      targetPeerId: subnetZones[0].id,
      kind: 'isolation-blocked',
      ports: ['22'],
      ruleType: 'isolation',
      allowed: false,
      isolationRuleId: 'demo-cloud-to-lan-blocked',
      isolationStatus: 'pass',
      label: `Blocked: LAN (${lanCidr})`,
      description: 'Cloud host cannot reach advertised home LAN subnet',
    },
  ];

  return {
    self: peers[0],
    peers,
    subnetZones,
    edges,
    policySummary,
    reachabilityMatrix,
    isolationChecks,
    collectedAt: now,
    source: 'demo',
    tailnetName,
    warnings: [],
  };
}

export function simulateDemoTailmeshPing(
  req: TailmeshPingRequest,
  config: HomelabConfig,
): TailmeshPingResult {
  const snapshot = buildDemoTailmeshSnapshot(config);
  const peer = snapshot.peers.find((p) => p.tailscaleIp === req.targetIp);
  const now = new Date().toISOString();

  if (!peer || peer.connectionType === 'self') {
    const res: TailmeshPingResult = {
      targetIp: req.targetIp,
      fromNodeId: req.fromNodeId,
      reachable: true,
      connectionType: peer?.connectionType === 'self' ? 'local' : 'direct',
      latencyMs: peer?.connectionType === 'self' ? 0.1 : 19.4,
      endpoint: peer?.curAddr || `${req.targetIp}:41641`,
      samples: [{ latencyMs: peer?.connectionType === 'self' ? 0.1 : 19.4, via: peer?.curAddr || 'direct' }],
      checkedAt: now,
    };
    demoPingOverrides.set(req.targetIp, res);
    return res;
  }

  const jitter = Number((Math.random() * 2.4 - 1.2).toFixed(1));
  const baseRtt = peer.latencyMs ?? (peer.connectionType === 'derp' ? 46.8 : 18.5);
  const rtt1 = Math.max(1.2, Number((baseRtt + jitter).toFixed(1)));
  const rtt2 = Math.max(1.2, Number((baseRtt - jitter * 0.5).toFixed(1)));
  const avg = Number(((rtt1 + rtt2) / 2).toFixed(1));
  const via = peer.connectionType === 'derp' ? `DERP(${peer.relay || 'nyc'})` : peer.curAddr || 'direct';

  const res: TailmeshPingResult = {
    targetIp: req.targetIp,
    fromNodeId: req.fromNodeId,
    reachable: true,
    connectionType: peer.connectionType === 'derp' ? 'derp' : 'direct',
    latencyMs: avg,
    endpoint: peer.connectionType === 'derp' ? undefined : peer.curAddr,
    relay: peer.connectionType === 'derp' ? peer.relay || 'nyc' : undefined,
    samples: [
      { latencyMs: rtt1, via },
      { latencyMs: rtt2, via },
    ],
    rawOutput: [
      `pong from ${peer.hostName} (${peer.tailscaleIp}) via ${via} in ${rtt1}ms`,
      `pong from ${peer.hostName} (${peer.tailscaleIp}) via ${via} in ${rtt2}ms`,
    ].join('\n'),
    checkedAt: now,
  };
  demoPingOverrides.set(req.targetIp, res);
  return res;
}
