import type { TailmeshPingResult, TailscaleLivePeer } from '../../../shared/types.js';

export const PING_CACHE_TTL_MS = 60_000;
export const LIVE_PROBE_OVERRIDE_MS = 12_000;

export const latestPingByTarget = new Map<string, TailmeshPingResult>();

export function getFreshTailmeshProbe(targetIp?: string): TailmeshPingResult | undefined {
  if (!targetIp) return undefined;
  const cached = latestPingByTarget.get(targetIp);
  if (!cached) return undefined;
  const ageMs = Date.now() - Date.parse(cached.checkedAt);
  if (Number.isNaN(ageMs) || ageMs >= LIVE_PROBE_OVERRIDE_MS) return undefined;
  return cached;
}

export function getDisplayTailmeshPing(targetIp?: string): TailmeshPingResult | undefined {
  if (!targetIp) return undefined;
  const cached = latestPingByTarget.get(targetIp);
  if (!cached) return undefined;
  const ageMs = Date.now() - Date.parse(cached.checkedAt);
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
