import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type {
  HomelabConfig,
  ServerConfig,
  TailmeshConnectionType,
  TailmeshEdge,
  TailmeshIsolationSummary,
  TailmeshPeer,
  TailmeshPingRequest,
  TailmeshPingResult,
  TailmeshSnapshot,
  TailmeshSubnetZone,
  TailmeshZone,
  TailscaleLivePeer,
} from '../../../shared/types.js';
import { invalidateTailscaleOverviewCache, parseTailscaleStatusJson } from '../../collectors.js';
import { probeHttpEndpoint } from '../../httpProbe.js';
import { getSecretValue } from '../../secrets.js';
import { execSshRaw } from '../../sshClient.js';
import { IpAddressSchema, resolveSafeConfigFilePath } from '../../validation.js';
import {
  clearTailmeshPingState,
  getDisplayTailmeshPing,
  getFreshTailmeshProbe,
  latestPingByTarget,
} from './pingState.js';
import {
  evaluateTailscalePolicy,
  ipv4InCidr,
  type ParsedTailscalePolicy,
  parseTailscalePolicyHujson,
} from './policyParser.js';

const execFileAsync = promisify(execFile);

const TAILMESH_CACHE_TTL_MS = 1_500;
const PATH_PROBE_COOLDOWN_MS = 4_000;
let tailmeshCache: { snapshot: TailmeshSnapshot; fetchedAt: number } | null = null;
let lastPathProbeAt = 0;
let activePathProbe: Promise<void> | null = null;
const latestIsolationByRuleId = new Map<string, TailmeshIsolationSummary>();

export function recordIsolationProbeResults(results: TailmeshIsolationSummary[]): void {
  for (const r of results) {
    latestIsolationByRuleId.set(r.id, r);
  }
}

export function getLatestIsolationProbeResults(): Map<string, TailmeshIsolationSummary> {
  return latestIsolationByRuleId;
}

export function clearTailmeshCaches(): void {
  tailmeshCache = null;
  lastPathProbeAt = 0;
  activePathProbe = null;
  clearTailmeshPingState();
  latestIsolationByRuleId.clear();
}

async function executeBatchedPing(
  config: HomelabConfig,
  targets: string[],
  source: TailmeshSnapshot['source'],
  options: { count: number; pingTimeout: string; cmdTimeoutSec: number; sshTimeoutMs: number; localExecTimeoutMs: number },
): Promise<Map<string, TailmeshPingResult>> {
  const results = new Map<string, TailmeshPingResult>();
  const validTargets = Array.from(
    new Set(
      targets
        .map((ip) => IpAddressSchema.safeParse(ip))
        .filter((r): r is { success: true; data: string } => r.success)
        .map((r) => r.data),
    ),
  );
  if (validTargets.length === 0) return results;

  if (source === 'local-cli') {
    await Promise.allSettled(
      validTargets.map(async (ip) => {
        try {
          const { stdout, stderr } = await execFileAsync(
            'tailscale',
            ['ping', '-c', String(options.count), '--timeout', options.pingTimeout, ip],
            { timeout: options.localExecTimeoutMs },
          );
          results.set(ip, parseTailscalePingOutput(`${stdout}\n${stderr}`.trim(), ip));
        } catch (err) {
          const errOut =
            err && typeof err === 'object' && 'stdout' in err
              ? `${String((err as { stdout?: unknown }).stdout ?? '')}\n${String((err as { stderr?: unknown }).stderr ?? '')}`
              : '';
          results.set(ip, parseTailscalePingOutput(errOut, ip));
        }
      }),
    );
    return results;
  }

  if (source === 'ssh-cli') {
    const sourceServer = resolveTailscaleSourceServer(config);
    if (sourceServer?.ssh?.enabled) {
      const cmd = `for ip in ${validTargets.join(' ')}; do ( out=$(timeout ${options.cmdTimeoutSec} tailscale ping -c ${options.count} --timeout ${options.pingTimeout} "$ip" 2>&1 || true); printf '__TM_BEGIN__%s\\n%s\\n__TM_END__\\n' "$ip" "$out" ) & done; wait`;
      const res = await execSshRaw(sourceServer, cmd, {
        timeoutMs: options.sshTimeoutMs,
        allowNonZero: true,
      });
      const text = `${res.stdout.toString('utf8')}\n${res.stderr}`;
      const blockRe = /__TM_BEGIN__([^\r\n]+)\r?\n([\s\S]*?)__TM_END__/g;
      let match: RegExpExecArray | null;
      while ((match = blockRe.exec(text)) !== null) {
        const validIp = IpAddressSchema.safeParse(match[1].trim());
        if (!validIp.success) continue;
        results.set(
          validIp.data,
          parseTailscalePingOutput(match[2], validIp.data, sourceServer.id),
        );
      }
    }
  }

  return results;
}

async function probeOnlinePeerPaths(
  config: HomelabConfig,
  livePeers: TailscaleLivePeer[],
  source: TailmeshSnapshot['source'],
): Promise<void> {
  if (source !== 'local-cli' && source !== 'ssh-cli') return;
  if (activePathProbe) {
    await activePathProbe;
    return;
  }
  if (Date.now() - lastPathProbeAt < PATH_PROBE_COOLDOWN_MS) return;

  const targets = livePeers
    .filter((lp) => lp.online && !lp.isSelf && lp.tailscaleIp)
    .map((lp) => lp.tailscaleIp);

  if (targets.length === 0) {
    lastPathProbeAt = Date.now();
    return;
  }

  const runProbe = async () => {
    try {
      const probed = await executeBatchedPing(config, targets, source, {
        count: 2,
        pingTimeout: '1200ms',
        cmdTimeoutSec: 3,
        sshTimeoutMs: 6500,
        localExecTimeoutMs: 3500,
      });
      for (const [ip, parsed] of probed) {
        latestPingByTarget.set(ip, parsed);
      }
      if (probed.size > 0) {
        tailmeshCache = null;
        invalidateTailscaleOverviewCache();
      }
    } catch {
      // Keep snapshot resilient if background probe fails transiently
    } finally {
      lastPathProbeAt = Date.now();
      activePathProbe = null;
    }
  };

  activePathProbe = runProbe();
  await activePathProbe;
}

interface TailscaleApiDevice {
  id?: string;
  nodeId?: string;
  hostname?: string;
  name?: string;
  addresses?: string[];
  os?: string;
  lastSeen?: string;
  connectedToControl?: boolean;
  tags?: string[];
  user?: string;
  keyExpiryDisabled?: boolean;
  expires?: string;
  advertisedRoutes?: string[];
  enabledRoutes?: string[];
  isExternal?: boolean;
}

export function parseTailscaleApiDevices(rawJson: string): TailscaleLivePeer[] {
  const parsed = JSON.parse(rawJson) as { devices?: TailscaleApiDevice[] };
  const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
  const now = Date.now();

  return devices.map((d) => {
    const dnsName = (d.name || '').replace(/\.$/, '');
    const hostName = d.hostname || dnsName.split('.')[0] || d.id || 'peer';
    const ipv4 = (d.addresses || []).find((a) => !a.includes(':')) || d.addresses?.[0] || '';
    const lastSeenMs = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
    const online =
      d.connectedToControl ??
      (!Number.isNaN(lastSeenMs) && now - lastSeenMs < 5 * 60 * 1000);
    const isHostCidr = (r: string) =>
      r.endsWith('/32') || r.endsWith('/128') || r === '0.0.0.0/0' || r === '::/0';
    const advertised = (d.advertisedRoutes || []).filter((r) => !isHostCidr(r));
    const approved = (d.enabledRoutes || []).filter((r) => !isHostCidr(r));

    return {
      hostName,
      dnsName,
      tailscaleIp: ipv4,
      tailscaleIps: d.addresses,
      os: d.os || 'linux',
      online,
      lastSeen: d.lastSeen,
      tags: d.tags,
      userLogin: d.user,
      expiryDisabled: d.keyExpiryDisabled,
      keyExpiry: d.keyExpiryDisabled ? undefined : d.expires,
      advertisedRoutes: advertised,
      approvedRoutes: approved,
    };
  });
}

function resolveTailscaleSourceServer(config: HomelabConfig): ServerConfig | undefined {
  if (config.tailscale?.sourceNodeId) {
    const exact = config.servers.find((s) => s.id === config.tailscale?.sourceNodeId);
    if (exact?.ssh?.enabled !== false && exact?.ssh?.host) return exact;
  }
  return config.servers.find(
    (s) => s.ssh?.enabled !== false && s.ssh?.host && s.metricsMode !== 'ssh-termux',
  );
}

async function fetchLivePeersFromSources(config: HomelabConfig): Promise<{
  peers: TailscaleLivePeer[];
  source: TailmeshSnapshot['source'];
  warnings: string[];
}> {
  const warnings: string[] = [];

  // 1. Local tailscale CLI (skip cleanly if binary is absent in Alpine container)
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2500 });
    const parsed = parseTailscaleStatusJson(stdout);
    if (parsed.length > 0) {
      return { peers: parsed, source: 'local-cli', warnings };
    }
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code) : '';
    if (code !== 'ENOENT') {
      warnings.push('Local tailscale CLI unavailable or daemon not running; checking remote SSH fallback.');
    }
  }

  // 2. Remote tailscale status --json over ssh2
  const sourceServer = resolveTailscaleSourceServer(config);
  if (sourceServer) {
    try {
      const res = await execSshRaw(sourceServer, 'tailscale status --json', {
        timeoutMs: 4500,
        allowNonZero: true,
      });
      const out = res.stdout.toString('utf8');
      const parsed = parseTailscaleStatusJson(out);
      if (parsed.length > 0) {
        return { peers: parsed, source: 'ssh-cli', warnings };
      }
      warnings.push(`Remote tailscale CLI on ${sourceServer.name} returned no peers.`);
    } catch (err) {
      warnings.push(
        `SSH Tailscale collection via ${sourceServer.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 3. Tailscale REST API fallback
  const apiKey = getSecretValue('TAILSCALE_API_KEY');
  const tailnet = config.tailscale?.tailnet || config.tailscale?.tailnetName;
  if (apiKey && tailnet) {
    try {
      const res = await probeHttpEndpoint(
        `https://api.tailscale.com/api/v2/tailnet/${encodeURIComponent(tailnet)}/devices?fields=all`,
        {
          timeoutMs: 5000,
          readBody: true,
          allowSelfSignedFallback: false,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
          },
        },
      );
      if (res.ok && res.bodyText) {
        const parsed = parseTailscaleApiDevices(res.bodyText);
        if (parsed.length > 0) {
          return { peers: parsed, source: 'tailscale-api', warnings };
        }
      }
      warnings.push(`Tailscale API /devices returned HTTP ${res.status || 'error'}.`);
    } catch (err) {
      warnings.push(`Tailscale API query failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  warnings.push('Using configured Tailscale peers fallback (live tailscale CLI / API unavailable).');
  return { peers: [], source: 'config-fallback', warnings };
}

async function loadPolicy(
  config: HomelabConfig,
): Promise<{ policy: ParsedTailscalePolicy | null; source: TailmeshSnapshot['policySummary']['source']; error?: string }> {
  const policySource = config.tailscale?.policySource ?? 'none';

  if (policySource === 'local-file' && config.tailscale?.policyPath) {
    try {
      const safePath = resolveSafeConfigFilePath(config.tailscale.policyPath);
      const raw = fs.readFileSync(safePath, 'utf8');
      return { policy: parseTailscalePolicyHujson(raw), source: 'local-file' };
    } catch (err) {
      return {
        policy: null,
        source: 'local-file',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (policySource === 'tailscale-api') {
    const apiKey = getSecretValue('TAILSCALE_API_KEY');
    const tailnet = config.tailscale?.tailnet || config.tailscale?.tailnetName;
    if (!apiKey || !tailnet) {
      return {
        policy: null,
        source: 'tailscale-api',
        error: 'TAILSCALE_API_KEY and tailscale.tailnet are required for tailscale-api policySource.',
      };
    }
    try {
      const res = await probeHttpEndpoint(
        `https://api.tailscale.com/api/v2/tailnet/${encodeURIComponent(tailnet)}/acl`,
        {
          timeoutMs: 5000,
          readBody: true,
          allowSelfSignedFallback: false,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/hujson, application/json',
          },
        },
      );
      if (!res.ok || !res.bodyText) {
        return {
          policy: null,
          source: 'tailscale-api',
          error: `Tailscale API /acl returned HTTP ${res.status || 0}`,
        };
      }
      return { policy: parseTailscalePolicyHujson(res.bodyText), source: 'tailscale-api' };
    } catch (err) {
      return {
        policy: null,
        source: 'tailscale-api',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { policy: null, source: 'none' };
}

function determinePeerZone(
  live: TailscaleLivePeer | undefined,
  server: ServerConfig | undefined,
  approvedRoutes: string[],
  advertisedRoutes: string[],
): TailmeshZone {
  const tags = live?.tags || [];
  if (
    tags.some((t) => /home|nas|vault|storage|router/i.test(t)) ||
    approvedRoutes.length > 0 ||
    advertisedRoutes.length > 0 ||
    server?.metricsMode === 'ssh-linux' ||
    Boolean(server?.lanIp)
  ) {
    return 'homeserver';
  }
  if (
    tags.some((t) => /cloud|edge|server|oci|vps/i.test(t)) ||
    server?.metricsMode === 'local-linux' ||
    server?.metricsMode === 'ssh-termux' ||
    /android/i.test(live?.os || server?.os || '')
  ) {
    return 'cloud-edge';
  }
  if (server) return 'cloud-edge';
  return 'admin';
}

function deriveConnectionType(live?: TailscaleLivePeer, fallbackOnline = false): TailmeshConnectionType {
  if (!live) return fallbackOnline ? 'direct' : 'offline';
  if (!live.online) return 'offline';
  if (live.isSelf) return 'self';
  if (live.curAddr) return 'direct';
  if (live.relay) return 'derp';
  return 'direct';
}

function buildPeerId(base: string, seen: Set<string>): string {
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-|-$/g, '') || 'peer';
  if (!seen.has(clean)) {
    seen.add(clean);
    return clean;
  }
  let idx = 2;
  while (seen.has(`${clean}-${idx}`)) idx++;
  const next = `${clean}-${idx}`;
  seen.add(next);
  return next;
}

export async function collectTailmeshSnapshot(
  config: HomelabConfig,
  forceRefresh = false,
  probePaths = false,
): Promise<TailmeshSnapshot> {
  const now = Date.now();
  if (!forceRefresh && tailmeshCache && now - tailmeshCache.fetchedAt < TAILMESH_CACHE_TTL_MS) {
    return tailmeshCache.snapshot;
  }

  const [{ peers: livePeers, source, warnings }, policyRes] = await Promise.all([
    fetchLivePeersFromSources(config),
    loadPolicy(config),
  ]);

  if (probePaths && (source === 'local-cli' || source === 'ssh-cli')) {
    await probeOnlinePeerPaths(config, livePeers, source);
  }

  if (policyRes.error) {
    warnings.push(`Policy load error: ${policyRes.error}`);
  }

  const seenPeerIds = new Set<string>();
  const matchedServerIds = new Set<string>();
  const matchedConfigPeerIds = new Set<string>();

  const findServerForPeer = (lp: TailscaleLivePeer): ServerConfig | undefined => {
    const hLow = lp.hostName.toLowerCase();
    const dnsPrefix = lp.dnsName.split('.')[0]?.toLowerCase() || '';
    return config.servers.find(
      (s) =>
        s.tailscaleIp === lp.tailscaleIp ||
        s.hostname.toLowerCase() === hLow ||
        s.name.toLowerCase() === hLow ||
        (dnsPrefix && (s.hostname.toLowerCase() === dnsPrefix || s.name.toLowerCase() === dnsPrefix)),
    );
  };

  const cfgPeers = config.tailscale?.peers || [];
  const findConfigPeer = (lp: TailscaleLivePeer) => {
    const hLow = lp.hostName.toLowerCase();
    return cfgPeers.find(
      (cp) =>
        cp.tailscaleIp === lp.tailscaleIp ||
        cp.name.toLowerCase() === hLow ||
        cp.id.toLowerCase() === hLow,
    );
  };

  const peers: TailmeshPeer[] = [];

  for (const lp of livePeers) {
    const srv = findServerForPeer(lp);
    const cp = findConfigPeer(lp);
    if (srv) matchedServerIds.add(srv.id);
    if (cp) matchedConfigPeerIds.add(cp.id);

    const cachedPing = getDisplayTailmeshPing(lp.tailscaleIp);
    const freshProbe =
      lp.online && !lp.isSelf ? getFreshTailmeshProbe(lp.tailscaleIp) : undefined;
    const advertisedRoutes = lp.advertisedRoutes || [];
    const approvedRoutes = lp.approvedRoutes || [];
    let connType: TailmeshConnectionType = lp.isSelf
      ? 'self'
      : !lp.online
        ? 'offline'
        : deriveConnectionType(lp);
    let resolvedCurAddr = lp.online ? lp.curAddr : undefined;
    let resolvedRelay = lp.relay;

    if (freshProbe) {
      if (
        freshProbe.reachable &&
        (freshProbe.connectionType === 'direct' || freshProbe.connectionType === 'derp')
      ) {
        connType = freshProbe.connectionType;
        resolvedCurAddr =
          connType === 'direct' ? freshProbe.endpoint || lp.curAddr : undefined;
        resolvedRelay = freshProbe.relay || lp.relay;
      } else if (freshProbe.connectionType === 'unreachable' && lp.curAddr) {
        connType = lp.relay ? 'derp' : 'offline';
        resolvedCurAddr = undefined;
      }
    }

    const peerId = buildPeerId(srv?.id || cp?.id || lp.hostName || lp.tailscaleIp, seenPeerIds);
    peers.push({
      id: peerId,
      nodeId: srv?.id,
      hostName:
        lp.hostName && lp.hostName.toLowerCase() !== 'localhost'
          ? lp.hostName
          : lp.dnsName.split('.')[0] || srv?.name || cp?.name || lp.tailscaleIp,
      dnsName: lp.dnsName || `${srv?.hostname || lp.hostName}.${config.tailscale?.tailnetName || 'ts.net'}`,
      tailscaleIp: lp.tailscaleIp || srv?.tailscaleIp || cp?.tailscaleIp || '',
      tailscaleIps: lp.tailscaleIps,
      os: lp.os || srv?.os || cp?.os || 'linux',
      role: srv?.role || cp?.role,
      connectionType: connType,
      relay: resolvedRelay,
      curAddr: resolvedCurAddr,
      tags: lp.tags || [],
      userLogin: lp.userLogin,
      expiryDisabled: lp.expiryDisabled,
      keyExpiry: lp.keyExpiry,
      advertisedRoutes,
      approvedRoutes,
      exitNode: lp.exitNode,
      exitNodeOption: lp.exitNodeOption,
      txBytes: lp.txBytes,
      rxBytes: lp.rxBytes,
      online: lp.online,
      active: lp.active,
      lastSeen: lp.lastSeen,
      latencyMs:
        lp.online && cachedPing?.reachable && cachedPing.connectionType === connType
          ? cachedPing.latencyMs
          : undefined,
      zone: determinePeerZone(lp, srv, approvedRoutes, advertisedRoutes),
      exposedPorts: cp?.exposedPorts,
    });
  }

  // Merge configured servers/peers not yet seen in live list
  for (const cp of cfgPeers) {
    if (matchedConfigPeerIds.has(cp.id)) continue;
    const srv = config.servers.find((s) => s.id === cp.id || s.tailscaleIp === cp.tailscaleIp);
    if (srv) matchedServerIds.add(srv.id);
    const cachedPing = latestPingByTarget.get(cp.tailscaleIp);
    const online = source === 'config-fallback';
    const advertisedRoutes = srv?.lanIp ? [`${srv.lanIp.split('.').slice(0, 3).join('.')}.0/24`] : [];
    const peerId = buildPeerId(srv?.id || cp.id, seenPeerIds);
    peers.push({
      id: peerId,
      nodeId: srv?.id,
      hostName: cp.name,
      dnsName: `${cp.name}.${config.tailscale?.tailnetName || 'ts.net'}`,
      tailscaleIp: cp.tailscaleIp,
      os: cp.os,
      role: cp.role,
      connectionType: online
        ? cachedPing?.connectionType === 'derp'
          ? 'derp'
          : 'direct'
        : 'offline',
      relay: cachedPing?.relay,
      curAddr: cachedPing?.endpoint,
      tags: [],
      advertisedRoutes,
      approvedRoutes: advertisedRoutes,
      online,
      latencyMs: online ? cachedPing?.latencyMs : undefined,
      zone: determinePeerZone(undefined, srv, advertisedRoutes, advertisedRoutes),
      exposedPorts: cp.exposedPorts,
    });
  }

  for (const srv of config.servers) {
    if (matchedServerIds.has(srv.id)) continue;
    const cachedPing = latestPingByTarget.get(srv.tailscaleIp);
    const online = source === 'config-fallback';
    const advertisedRoutes = srv.lanIp ? [`${srv.lanIp.split('.').slice(0, 3).join('.')}.0/24`] : [];
    const peerId = buildPeerId(srv.id, seenPeerIds);
    peers.push({
      id: peerId,
      nodeId: srv.id,
      hostName: srv.name,
      dnsName: `${srv.hostname}.${config.tailscale?.tailnetName || 'ts.net'}`,
      tailscaleIp: srv.tailscaleIp,
      os: srv.os,
      role: srv.role,
      connectionType: online ? 'direct' : 'offline',
      tags: [],
      advertisedRoutes,
      approvedRoutes: advertisedRoutes,
      online,
      latencyMs: online ? cachedPing?.latencyMs : undefined,
      zone: determinePeerZone(undefined, srv, advertisedRoutes, advertisedRoutes),
    });
  }

  const selfPeer = peers.find((p) => p.connectionType === 'self') || peers.find((p) => p.nodeId === config.tailscale?.sourceNodeId);

  const isolationChecks: TailmeshIsolationSummary[] = (config.tailscale?.expectedIsolation || []).map((rule) => {
    const cached = latestIsolationByRuleId.get(rule.id);
    if (cached) return cached;
    return {
      id: rule.id,
      name: rule.name,
      fromNodeId: rule.fromNodeId,
      targetHost: rule.targetHost,
      port: rule.port,
      expect: rule.expect,
      status: 'unverified',
      description: rule.description,
    };
  });

  const subnetZones: TailmeshSubnetZone[] = [];
  for (const p of peers) {
    for (const cidr of p.advertisedRoutes) {
      subnetZones.push({
        id: `subnet:${p.id}:${cidr}`,
        cidr,
        routerPeerId: p.id,
        routerNodeId: p.nodeId,
        routerName: p.hostName,
        approved: p.approvedRoutes.includes(cidr),
      });
    }
  }

  const { policySummary, reachabilityMatrix, policyEdges } = evaluateTailscalePolicy(
    policyRes.policy,
    policyRes.source,
    peers,
    isolationChecks,
  );
  if (policyRes.error) {
    policySummary.error = policyRes.error;
  }

  const edges: TailmeshEdge[] = [...policyEdges];

  // If no policy loaded, emit transport edges from self/primary node to online peers
  if (!policyRes.policy) {
    const anchor = selfPeer || peers[0];
    if (anchor) {
      for (const peer of peers) {
        if (peer.id === anchor.id || !peer.online) continue;
        edges.push({
          id: `transport:${anchor.id}->${peer.id}`,
          sourcePeerId: anchor.id,
          targetPeerId: peer.id,
          kind: 'transport',
          connectionType: peer.connectionType,
          ports: ['*'],
          allowed: true,
          latencyMs: peer.latencyMs,
          relay: peer.relay,
          label:
            peer.connectionType === 'derp'
              ? `DERP${peer.relay ? `:${peer.relay}` : ''}${peer.latencyMs ? ` · ${peer.latencyMs}ms` : ''}`
              : `Direct${peer.latencyMs ? ` · ${peer.latencyMs}ms` : ''}`,
        });
      }
    }
  }

  // Subnet router links
  for (const zone of subnetZones) {
    edges.push({
      id: `subnet:${zone.routerPeerId}->${zone.id}`,
      sourcePeerId: zone.routerPeerId,
      targetPeerId: zone.id,
      kind: 'subnet',
      connectionType: 'direct',
      ports: ['*'],
      allowed: zone.approved,
      label: zone.approved ? `Subnet ${zone.cidr}` : `Pending ${zone.cidr}`,
    });
  }

  // Isolation boundary edges (blocked / allowed assertions)
  for (const iso of isolationChecks) {
    const fromPeer = peers.find((p) => p.nodeId === iso.fromNodeId || p.id === iso.fromNodeId);
    const targetPeer = peers.find(
      (p) => p.tailscaleIp === iso.targetHost || p.tailscaleIps?.includes(iso.targetHost),
    );
    const targetSubnet = subnetZones.find((sz) => ipv4InCidr(iso.targetHost, sz.cidr));
    const targetId = targetPeer?.id || targetSubnet?.id;
    if (!fromPeer || !targetId) continue;

    edges.push({
      id: `iso:${iso.id}`,
      sourcePeerId: fromPeer.id,
      targetPeerId: targetId,
      kind: iso.expect === 'blocked' ? 'isolation-blocked' : 'isolation-allowed',
      ports: [String(iso.port)],
      ruleType: 'isolation',
      allowed: iso.expect === 'allowed',
      isolationRuleId: iso.id,
      isolationStatus: iso.status,
      label: `${iso.expect === 'blocked' ? 'Blocked' : 'Allowed'}: :${iso.port}`,
      description: iso.description || iso.name,
    });
  }

  const snapshot: TailmeshSnapshot = {
    self: selfPeer,
    peers,
    subnetZones,
    edges,
    policySummary,
    reachabilityMatrix,
    isolationChecks,
    collectedAt: new Date().toISOString(),
    source,
    tailnetName: config.tailscale?.tailnetName || config.tailscale?.tailnet,
    warnings,
  };

  tailmeshCache = { snapshot, fetchedAt: Date.now() };
  return snapshot;
}

export function parseTailscalePingOutput(
  raw: string,
  targetIp: string,
  fromNodeId?: string,
): TailmeshPingResult {
  const samples: Array<{ latencyMs: number; via: string }> = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/is local Tailscale IP|is local node/i.test(trimmed)) {
      return {
        targetIp,
        fromNodeId,
        reachable: true,
        connectionType: 'local',
        latencyMs: 0.1,
        samples: [{ latencyMs: 0.1, via: 'local' }],
        rawOutput: raw.trim(),
        checkedAt: new Date().toISOString(),
      };
    }

    // e.g. `pong from cloud-arm (100.64.0.10) via 203.0.113.10:41641 in 12.4ms`
    // or `pong from cloud-arm (100.64.0.10) via DERP(bom) in 42.1ms`
    const pongMatch = trimmed.match(/pong from .*?\bvia\s+(\S+)\s+in\s+([\d.]+)\s*(ms|s|µs|us)/i);
    if (pongMatch) {
      const via = pongMatch[1];
      let rtt = Number(pongMatch[2]);
      const unit = pongMatch[3].toLowerCase();
      if (unit === 's') rtt *= 1000;
      else if (unit === 'µs' || unit === 'us') rtt /= 1000;

      if (!Number.isNaN(rtt)) {
        samples.push({ latencyMs: Number(rtt.toFixed(1)), via });
      }
    }
  }

  const reachable = samples.length > 0;
  let endpoint: string | undefined;
  let relay: string | undefined;
  let connType: TailmeshPingResult['connectionType'] = 'unreachable';

  if (reachable) {
    // Use the final reachable hop so both DERP->Direct upgrades and Direct->DERP fallbacks resolve accurately
    const lastSample = samples[samples.length - 1];
    const lastDerp = lastSample.via.match(/^DERP\(([^)]+)\)$/i);
    if (lastDerp) {
      connType = 'derp';
      relay = lastDerp[1];
    } else {
      connType = 'direct';
      endpoint = lastSample.via;
    }
  }

  const rttSamples = !reachable
    ? samples
    : connType === 'direct'
      ? samples.filter((s) => !/^DERP\([^)]+\)$/i.test(s.via))
      : samples.filter((s) => /^DERP\([^)]+\)$/i.test(s.via));
  const finalSamples = rttSamples.length > 0 ? rttSamples : samples;
  const avgLatency = reachable
    ? Number((finalSamples.reduce((acc, s) => acc + s.latencyMs, 0) / finalSamples.length).toFixed(1))
    : undefined;

  return {
    targetIp,
    fromNodeId,
    reachable,
    connectionType: reachable ? connType : 'unreachable',
    latencyMs: avgLatency,
    endpoint,
    relay,
    samples,
    rawOutput: raw.trim(),
    error: reachable ? undefined : 'Peer did not respond to tailscale ping within timeout',
    checkedAt: new Date().toISOString(),
  };
}

export async function pingAllTailmeshPeers(
  config: HomelabConfig,
): Promise<{ results: TailmeshPingResult[]; snapshot: TailmeshSnapshot }> {
  const { peers: livePeers, source } = await fetchLivePeersFromSources(config);
  const targets = livePeers
    .filter((lp) => lp.online && !lp.isSelf && lp.tailscaleIp)
    .map((lp) => lp.tailscaleIp);

  if ((source === 'local-cli' || source === 'ssh-cli') && targets.length > 0) {
    const probed = await executeBatchedPing(config, targets, source, {
      count: 3,
      pingTimeout: '1500ms',
      cmdTimeoutSec: 5,
      sshTimeoutMs: 7500,
      localExecTimeoutMs: 6000,
    });
    for (const [ip, res] of probed) {
      latestPingByTarget.set(ip, res);
    }
    lastPathProbeAt = Date.now();
  }

  tailmeshCache = null;
  invalidateTailscaleOverviewCache();
  const snapshot = await collectTailmeshSnapshot(config, true, false);
  const results = targets
    .map((ip) => latestPingByTarget.get(ip))
    .filter((r): r is TailmeshPingResult => Boolean(r));
  return { results, snapshot };
}

export async function pingTailmeshPeer(
  config: HomelabConfig,
  req: TailmeshPingRequest,
): Promise<TailmeshPingResult> {
  const ip = IpAddressSchema.parse(req.targetIp);
  let fromServer: ServerConfig | undefined;
  if (req.fromNodeId) {
    fromServer = config.servers.find((s) => s.id === req.fromNodeId);
    if (!fromServer) {
      throw new Error(`Unknown fromNodeId: ${req.fromNodeId}`);
    }
  } else {
    fromServer = resolveTailscaleSourceServer(config);
  }

  let raw = '';
  let executedFromNodeId = req.fromNodeId;
  try {
    if (!req.fromNodeId || fromServer?.metricsMode === 'local-linux') {
      try {
        const { stdout } = await execFileAsync(
          'tailscale',
          ['ping', '-c', '3', '--timeout', '1500ms', ip],
          { timeout: 6000 },
        );
        raw = stdout;
      } catch (localErr) {
        // Fallback to SSH if local tailscale binary is absent in container
        if (fromServer?.ssh?.enabled) {
          executedFromNodeId = fromServer.id;
          const res = await execSshRaw(
            fromServer,
            `timeout 5 tailscale ping -c 3 --timeout 1500ms ${ip}`,
            { timeoutMs: 7500, allowNonZero: true },
          );
          raw = `${res.stdout.toString('utf8')}\n${res.stderr}`.trim();
        } else {
          throw localErr;
        }
      }
    } else if (fromServer?.ssh?.enabled) {
      executedFromNodeId = fromServer.id;
      const res = await execSshRaw(
        fromServer,
        `timeout 5 tailscale ping -c 3 --timeout 1500ms ${ip}`,
        { timeoutMs: 7500, allowNonZero: true },
      );
      raw = `${res.stdout.toString('utf8')}\n${res.stderr}`.trim();
    } else {
      throw new Error('No local tailscale CLI or SSH host available to execute tailscale ping');
    }

    const result = parseTailscalePingOutput(raw, ip, executedFromNodeId);
    latestPingByTarget.set(ip, result);
    tailmeshCache = null; // invalidate cached snapshot so next read reflects fresh RTT
    invalidateTailscaleOverviewCache();
    return result;
  } catch (err) {
    const result: TailmeshPingResult = {
      targetIp: ip,
      fromNodeId: fromServer?.id,
      reachable: false,
      connectionType: 'unreachable',
      samples: [],
      rawOutput: raw || undefined,
      error: err instanceof Error ? err.message : String(err),
      checkedAt: new Date().toISOString(),
    };
    latestPingByTarget.set(ip, result);
    return result;
  }
}
