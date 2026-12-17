import type { TailmeshPingResult, TailscaleLivePeer } from '../../../shared/types.js';

export const PING_CACHE_TTL_MS = 60_000;
export const LIVE_PROBE_OVERRIDE_MS = 12_000;

/** Upper bound on cached targets; manual pings accept any valid IP. */
export const PING_CACHE_MAX_TARGETS = 512;

/** Most recent ping per target IP, oldest first (insertion order). */
export const latestPingByTarget = new Map<string, TailmeshPingResult>();

function pingAgeMs(result: TailmeshPingResult, now: number): number {
  return now - Date.parse(result.checkedAt);
}

/**
 * Drops results no reader will use any more (older than the display TTL) and
 * caps the cache size, so the map cannot grow with every IP ever pinged.
 */
export function pruneTailmeshPingState(now = Date.now()): void {
  for (const [ip, cached] of latestPingByTarget) {
    const ageMs = pingAgeMs(cached, now);
    if (Number.isNaN(ageMs) || ageMs >= PING_CACHE_TTL_MS) latestPingByTarget.delete(ip);
  }
  while (latestPingByTarget.size > PING_CACHE_MAX_TARGETS) {
    const oldest = latestPingByTarget.keys().next();
    if (oldest.done) break;
    latestPingByTarget.delete(oldest.value);
  }
}

/** Stores a ping result as the newest entry and prunes stale ones. */
export function recordTailmeshPing(targetIp: string, result: TailmeshPingResult, now = Date.now()): void {
  latestPingByTarget.delete(targetIp);
  latestPingByTarget.set(targetIp, result);
  pruneTailmeshPingState(now);
}

export function getFreshTailmeshProbe(targetIp?: string): TailmeshPingResult | undefined {
  if (!targetIp) return undefined;
  const cached = latestPingByTarget.get(targetIp);
  if (!cached) return undefined;
  const ageMs = pingAgeMs(cached, Date.now());
  if (Number.isNaN(ageMs) || ageMs >= LIVE_PROBE_OVERRIDE_MS) return undefined;
  return cached;
}

export function getDisplayTailmeshPing(targetIp?: string): TailmeshPingResult | undefined {
  if (!targetIp) return undefined;
  const cached = latestPingByTarget.get(targetIp);
  if (!cached) return undefined;
  const ageMs = pingAgeMs(cached, Date.now());
  if (Number.isNaN(ageMs) || ageMs >= PING_CACHE_TTL_MS) return undefined;
  return cached;
}

export function applyRecentTailmeshProbeToPeers(peers: TailscaleLivePeer[]): TailscaleLivePeer[] {
  return peers.map((peer) => {
    if (peer.isSelf || !peer.online || !peer.tailscaleIp) return peer;
    const probe = getFreshTailmeshProbe(peer.tailscaleIp);
    if (!probe) return peer;
    if (probe.reachable && probe.connectionType === 'direct') {
      return {
        ...peer,
        curAddr: probe.endpoint || peer.curAddr || 'direct',
        active: true,
      };
    }
    if (probe.reachable && probe.connectionType === 'derp') {
      return {
        ...peer,
        curAddr: undefined,
        relay: probe.relay || peer.relay,
      };
    }
    if (probe.connectionType === 'unreachable' && peer.curAddr) {
      return {
        ...peer,
        curAddr: undefined,
      };
    }
    return peer;
  });
}

export function clearTailmeshPingState(): void {
  latestPingByTarget.clear();
}
