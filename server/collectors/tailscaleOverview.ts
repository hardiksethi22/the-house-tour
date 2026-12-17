// Tailscale peer sources for the overview (local CLI, SSH CLI, REST API) plus route parsing and caching.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { HomelabConfig, ServerConfig, TailscaleLivePeer } from '../../shared/types.js';
import { probeHttpEndpoint } from '../httpProbe.js';
import { getSecretValue } from '../secrets.js';
import { execSshRaw } from '../sshClient.js';
import { applyRecentTailmeshProbeToPeers } from './tailmesh/pingState.js';

const execFileAsync = promisify(execFile);

const TAILSCALE_CACHE_TTL_MS = 2 * 1000;

let tailscaleCache: { peers: TailscaleLivePeer[]; fetchedAt: number; viaLocalCli?: boolean } | null = null;

export function invalidateTailscaleOverviewCache(): void {
  tailscaleCache = null;
}

export function getTailscaleOverviewCache(): typeof tailscaleCache {
  return tailscaleCache;
}

interface RawTailscaleNodeJson {
  HostName?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  OS?: string;
  Online?: boolean;
  Active?: boolean;
  CurAddr?: string;
  Relay?: string;
  RxBytes?: number;
  TxBytes?: number;
  LastSeen?: string;
  Tags?: string[];
  UserID?: number;
  KeyExpiry?: string;
  Expired?: boolean;
  PrimaryRoutes?: string[];
  AllowedIPs?: string[];
  Routes?: string[];
  AdvertisedRoutes?: string[];
  ExitNode?: boolean;
  ExitNodeOption?: boolean;
}

function expandIpv6Hextets(addr: string): number[] | null {
  const clean = addr.split('%')[0]?.trim().toLowerCase() || '';
  if (!clean) return null;
  const parts = clean.split('::');
  if (parts.length > 2) return null;

  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((parts.length === 1 && left.length !== 8) || missing < 0) return null;

  const full = [
    ...left,
    ...(parts.length === 2 ? Array<string>(missing).fill('0') : []),
    ...right,
  ];
  if (full.length !== 8) return null;

  const nums: number[] = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(hex)) return null;
    nums.push(parseInt(hex, 16));
  }
  return nums;
}

/**
 * Returns true if a CIDR is a host route (/32, /128), default exit route,
 * or Tailscale-internal CGNAT / ULA range that must not count as an advertised LAN subnet.
 */
export function isTailnetReservedOrHostCidr(cidr: string): boolean {
  const trimmed = cidr.trim().toLowerCase();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx <= 0) return true;

  const addr = trimmed.slice(0, slashIdx);
  const prefix = Number(trimmed.slice(slashIdx + 1));
  if (!Number.isInteger(prefix) || prefix <= 0) return true;

  if (addr.includes('.')) {
    if (prefix >= 32) return true;
    const octets = addr.split('.');
    if (octets.length !== 4) return true;
    const nums = octets.map((o) => (/^\d+$/.test(o) ? Number(o) : -1));
    if (nums.some((n) => n < 0 || n > 255)) return true;
    const [o1, o2] = nums;
    // Tailscale CGNAT 100.64.0.0/10
    if (o1 === 100 && o2 >= 64 && o2 <= 127 && prefix >= 10) return true;
    // Loopback / link-local
    if (o1 === 127 || (o1 === 169 && o2 === 254)) return true;
    return false;
  }

  if (addr.includes(':')) {
    if (prefix >= 128) return true;
    const hextets = expandIpv6Hextets(addr);
    if (!hextets) return true;
    // Tailscale ULA fd7a:115c:a1e0::/48
    if (hextets[0] === 0xfd7a && hextets[1] === 0x115c && hextets[2] === 0xa1e0 && prefix >= 48) {
      return true;
    }
    // IPv6 link-local fe80::/10
    if ((hextets[0] & 0xffc0) === 0xfe80) return true;
    return false;
  }

  return true;
}

export function filterSubnetRoutes(cidrs?: ReadonlyArray<string>): string[] {
  if (!cidrs || cidrs.length === 0) return [];
  const unique = new Set<string>();
  for (const raw of cidrs) {
    const trimmed = raw.trim();
    if (!trimmed || isTailnetReservedOrHostCidr(trimmed)) continue;
    unique.add(trimmed);
  }
  return Array.from(unique);
}

export function extractSubnetRoutes(node: RawTailscaleNodeJson): {
  advertisedRoutes: string[];
  approvedRoutes: string[];
} {
  const approved = filterSubnetRoutes(node.PrimaryRoutes);
  const combined = Array.from(
    new Set([
      ...approved,
      ...filterSubnetRoutes(node.AllowedIPs),
      ...filterSubnetRoutes(node.Routes),
      ...filterSubnetRoutes(node.AdvertisedRoutes),
    ]),
  );
  return {
    advertisedRoutes: combined,
    approvedRoutes: approved,
  };
}

export function parseTailscaleStatusJson(raw: string): TailscaleLivePeer[] {
  try {
    const parsed = JSON.parse(raw) as {
      Self?: RawTailscaleNodeJson;
      Peer?: Record<string, RawTailscaleNodeJson>;
      User?: Record<string, { LoginName?: string; DisplayName?: string }>;
    };

    const userLoginFor = (uid?: number): string | undefined => {
      if (uid === undefined || !parsed.User) return undefined;
      return parsed.User[String(uid)]?.LoginName;
    };

    const peers: TailscaleLivePeer[] = [];
    if (parsed.Self) {
      const routes = extractSubnetRoutes(parsed.Self);
      const hasExpiry = Boolean(parsed.Self.KeyExpiry && !parsed.Self.KeyExpiry.startsWith('0001-'));
      peers.push({
        hostName: parsed.Self.HostName || 'self',
        dnsName: (parsed.Self.DNSName || '').replace(/\.$/, ''),
        tailscaleIp: parsed.Self.TailscaleIPs?.[0] || '',
        tailscaleIps: parsed.Self.TailscaleIPs,
        os: parsed.Self.OS || 'linux',
        online: parsed.Self.Online ?? true,
        active: parsed.Self.Active,
        isSelf: true,
        rxBytes: parsed.Self.RxBytes,
        txBytes: parsed.Self.TxBytes,
        tags: parsed.Self.Tags,
        userLogin: userLoginFor(parsed.Self.UserID),
        expiryDisabled: parsed.Self.KeyExpiry ? !hasExpiry : undefined,
        keyExpiry: hasExpiry ? parsed.Self.KeyExpiry : undefined,
        advertisedRoutes: routes.advertisedRoutes,
        approvedRoutes: routes.approvedRoutes,
        exitNode: parsed.Self.ExitNode,
        exitNodeOption: parsed.Self.ExitNodeOption,
      });
    }
    if (parsed.Peer) {
      for (const p of Object.values(parsed.Peer)) {
        const routes = extractSubnetRoutes(p);
        const hasExpiry = Boolean(p.KeyExpiry && !p.KeyExpiry.startsWith('0001-'));
        peers.push({
          hostName: p.HostName || 'peer',
          dnsName: (p.DNSName || '').replace(/\.$/, ''),
          tailscaleIp: p.TailscaleIPs?.[0] || '',
          tailscaleIps: p.TailscaleIPs,
          os: p.OS || 'unknown',
          online: Boolean(p.Online),
          active: p.Active,
          curAddr: p.CurAddr || undefined,
          relay: p.Relay || undefined,
          rxBytes: p.RxBytes,
          txBytes: p.TxBytes,
          lastSeen: p.LastSeen,
          tags: p.Tags,
          userLogin: userLoginFor(p.UserID),
          expiryDisabled: p.KeyExpiry ? !hasExpiry : undefined,
          keyExpiry: hasExpiry ? p.KeyExpiry : undefined,
          advertisedRoutes: routes.advertisedRoutes,
          approvedRoutes: routes.approvedRoutes,
          exitNode: p.ExitNode,
          exitNodeOption: p.ExitNodeOption,
        });
      }
    }
    return peers;
  } catch {
    return [];
  }
}

interface TailscaleApiDeviceShape {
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
}

export function parseTailscaleApiDevices(rawJson: string): TailscaleLivePeer[] {
  const parsed = JSON.parse(rawJson) as { devices?: TailscaleApiDeviceShape[] };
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
    const advertised = filterSubnetRoutes(d.advertisedRoutes);
    const approved = filterSubnetRoutes(d.enabledRoutes);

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

export type TailscalePeerSourceKind = 'local-cli' | 'ssh-cli' | 'tailscale-api' | 'config-fallback';

/**
 * Fetches live Tailscale peers honoring explicit tailscale.sourceNodeId over ssh2 first
 * (for ACL-restricted cloud nodes), falling back cleanly through local CLI -> SSH -> REST API.
 */
export async function fetchTailscaleLiveSources(config: HomelabConfig): Promise<{
  peers: TailscaleLivePeer[];
  source: TailscalePeerSourceKind;
  viaLocalCli: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const explicitSource = config.tailscale?.sourceNodeId
    ? config.servers.find((s) => s.id === config.tailscale?.sourceNodeId)
    : undefined;
  const attemptedServerIds = new Set<string>();

  const trySshServer = async (srv: ServerConfig): Promise<TailscaleLivePeer[] | null> => {
    attemptedServerIds.add(srv.id);
    if (srv.ssh?.enabled === false || (!srv.ssh?.host && !srv.tailscaleIp)) return null;
    try {
      const res = await execSshRaw(srv, 'tailscale status --json', {
        timeoutMs: 4500,
        allowNonZero: true,
      });
      const parsed = parseTailscaleStatusJson(res.stdout.toString('utf8'));
      if (parsed.length > 0) return parsed;
      warnings.push(`Remote tailscale CLI on ${srv.name} returned no peers.`);
    } catch (err) {
      warnings.push(
        `SSH Tailscale collection via ${srv.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return null;
  };

  // 1. Honor explicit sourceNodeId over SSH first when pointing at a remote node
  if (explicitSource && explicitSource.metricsMode !== 'local-linux') {
    const sshPeers = await trySshServer(explicitSource);
    if (sshPeers) {
      return { peers: sshPeers, source: 'ssh-cli', viaLocalCli: false, warnings };
    }
  }

  // 2. Local tailscale CLI (skip cleanly if binary is absent in Alpine container)
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2500 });
    const parsed = parseTailscaleStatusJson(stdout);
    if (parsed.length > 0) {
      return { peers: parsed, source: 'local-cli', viaLocalCli: true, warnings };
    }
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code) : '';
    if (code !== 'ENOENT') {
      warnings.push('Local tailscale CLI unavailable or daemon not running; checking remote SSH fallback.');
    }
  }

  // 3. Fallback remote SSH node (any non-Termux Linux server not already attempted)
  const fallbackSsh = config.servers.find(
    (s) =>
      !attemptedServerIds.has(s.id) &&
      s.ssh?.enabled !== false &&
      (s.ssh?.host || s.tailscaleIp) &&
      s.metricsMode !== 'ssh-termux',
  );
  if (fallbackSsh) {
    const sshPeers = await trySshServer(fallbackSsh);
    if (sshPeers) {
      return { peers: sshPeers, source: 'ssh-cli', viaLocalCli: false, warnings };
    }
  }

  // 4. Tailscale REST API fallback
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
          return { peers: parsed, source: 'tailscale-api', viaLocalCli: false, warnings };
        }
      }
      warnings.push(`Tailscale API /devices returned HTTP ${res.status || 'error'}.`);
    } catch (err) {
      warnings.push(`Tailscale API query failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  warnings.push('Using configured Tailscale peers fallback (live tailscale CLI / API unavailable).');
  return { peers: [], source: 'config-fallback', viaLocalCli: false, warnings };
}

function appendMissingConfiguredTailnetPeers(
  livePeers: TailscaleLivePeer[],
  config: HomelabConfig,
): TailscaleLivePeer[] {
  if (livePeers.length === 0) return livePeers;
  const merged = [...livePeers];
  const tailnetSuffix = config.tailscale?.tailnetName || 'ts.net';

  for (const cp of config.tailscale?.peers || []) {
    const exists = merged.some(
      (p) =>
        p.tailscaleIp === cp.tailscaleIp ||
        p.hostName.toLowerCase() === cp.name.toLowerCase() ||
        p.hostName.toLowerCase() === cp.id.toLowerCase(),
    );
    if (exists) continue;
    const srv = config.servers.find((s) => s.id === cp.id || s.tailscaleIp === cp.tailscaleIp);
    const routes = srv?.lanIp ? [`${srv.lanIp.split('.').slice(0, 3).join('.')}.0/24`] : [];
    merged.push({
      hostName: cp.name,
      dnsName: `${cp.name}.${tailnetSuffix}`,
      tailscaleIp: cp.tailscaleIp,
      os: cp.os,
      online: false,
      advertisedRoutes: routes,
      approvedRoutes: routes,
    });
  }

  for (const srv of config.servers) {
    if (findMatchingTailnetPeer(srv, merged)) continue;
    const routes = srv.lanIp ? [`${srv.lanIp.split('.').slice(0, 3).join('.')}.0/24`] : [];
    merged.push({
      hostName: srv.name,
      dnsName: `${srv.hostname}.${tailnetSuffix}`,
      tailscaleIp: srv.tailscaleIp,
      os: srv.os,
      online: false,
      advertisedRoutes: routes,
      approvedRoutes: routes,
    });
  }

  return merged;
}

export async function collectTailscaleLive(config: HomelabConfig, bypassCache = false): Promise<TailscaleLivePeer[]> {
  const now = Date.now();
  if (!bypassCache && tailscaleCache && now - tailscaleCache.fetchedAt < TAILSCALE_CACHE_TTL_MS) {
    return applyRecentTailmeshProbeToPeers(tailscaleCache.peers);
  }

  const res = await fetchTailscaleLiveSources(config);
  let peers = appendMissingConfiguredTailnetPeers(res.peers, config);
  peers = applyRecentTailmeshProbeToPeers(peers);
  tailscaleCache = { peers, fetchedAt: Date.now(), viaLocalCli: res.viaLocalCli };
  return peers;
}

export function buildTailscalePeerSignature(peers: TailscaleLivePeer[]): string {
  return peers
    .map(
      (p) =>
        `${p.tailscaleIp}|${p.hostName}|${p.online ? 1 : 0}|${p.isSelf ? 1 : 0}|${p.curAddr || ''}|${p.relay || ''}`,
    )
    .sort()
    .join(';');
}

export function findMatchingTailnetPeer(
  server: ServerConfig,
  peers: TailscaleLivePeer[],
): TailscaleLivePeer | undefined {
  const hLow = server.hostname.toLowerCase();
  const nLow = server.name.toLowerCase();
  return peers.find(
    (p) =>
      p.tailscaleIp === server.tailscaleIp ||
      p.hostName.toLowerCase() === hLow ||
      p.hostName.toLowerCase() === nLow ||
      p.dnsName.toLowerCase().startsWith(`${hLow}.`),
  );
}
