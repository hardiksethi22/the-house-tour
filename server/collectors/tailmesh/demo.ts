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
  // Demo Tailscale ACL & Grants policy
  "tagOwners": {
    "tag:cloud": ["autogroup:admin"],
    "tag:homeserver": ["autogroup:admin"],
    "tag:edge": ["autogroup:admin"],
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
      "dst": ["tag:homeserver:2049,2375,7007,9001,45876"],
    },
    {
      "action": "accept",
      "src": ["tag:edge"],
      "dst": ["tag:cloud:2283,8384,22000"],
    },
  ],
  "grants": [
    {
      "src": ["tag:cloud"],
      "dst": ["tag:homeserver"],
      "ip": ["tcp:2049", "tcp:2375", "tcp:7007", "tcp:9001", "tcp:45876"],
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
      hostName: srvCloud?.name || 'cloud-arm-01',
      dnsName: `${srvCloud?.hostname || 'cloud-control'}.${tailnetName}`,
      tailscaleIp: srvCloud?.tailscaleIp || '100.64.0.10',
      os: 'linux',
      role: srvCloud?.role || 'Cloud Control & Photos',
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
      exposedPorts: ['80/443 Proxy', '2283 Immich', '3000 Dashboard'],
    },
    {
      id: srvHome?.id || 'home-server',
      nodeId: srvHome?.id || 'home-server',
      hostName: srvHome?.name || 'home-server',
      dnsName: `${srvHome?.hostname || 'home-vault'}.${tailnetName}`,
      tailscaleIp: srvHome?.tailscaleIp || '100.64.0.20',
      os: 'linux',
      role: srvHome?.role || 'Media Stack & Storage Vault',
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
      exposedPorts: ['2049 NFS4', '2375 Socket Proxy', '7007/9001 Agents', '45876 Beszel'],
    },
    {
      id: srvEdge?.id || 'edge-phone',
      nodeId: srvEdge?.id || 'edge-phone',
      hostName: srvEdge?.name || 'edge-phone',
      dnsName: `${srvEdge?.hostname || 'mobile-edge'}.${tailnetName}`,
      tailscaleIp: srvEdge?.tailscaleIp || '100.64.0.30',
      os: 'android',
      role: srvEdge?.role || 'Edge Backup Client',
      connectionType: 'derp',
      relay: 'bom',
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
      exposedPorts: ['8022 SSH'],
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
      id: 'demo-cloud-to-home-nfs-allowed',
      name: 'Cloud -> Home NFSv4 (:2049)',
      fromNodeId: cloudPeer.nodeId || cloudPeer.id,
      targetHost: homePeer.tailscaleIp,
      port: 2049,
      expect: 'allowed',
      status: 'pass',
      detail: 'TCP handshake succeeded in 28.4ms',
      checkedAt: now,
      description: 'Immich photo vault NFSv4 mount permitted over Tailscale',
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
  const via = peer.connectionType === 'derp' ? `DERP(${peer.relay || 'bom'})` : peer.curAddr || 'direct';

  const res: TailmeshPingResult = {
    targetIp: req.targetIp,
    fromNodeId: req.fromNodeId,
    reachable: true,
    connectionType: peer.connectionType === 'derp' ? 'derp' : 'direct',
    latencyMs: avg,
    endpoint: peer.connectionType === 'derp' ? undefined : peer.curAddr,
    relay: peer.connectionType === 'derp' ? peer.relay || 'bom' : undefined,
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
