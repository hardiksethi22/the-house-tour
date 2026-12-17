import { afterEach, describe, expect, it } from 'vitest';
import type { TailmeshPingResult } from '../shared/types.js';
import {
  clearTailmeshPingState,
  getDisplayTailmeshPing,
  latestPingByTarget,
  PING_CACHE_MAX_TARGETS,
  PING_CACHE_TTL_MS,
  recordTailmeshPing,
} from '../server/collectors/tailmesh/pingState.js';

function ping(targetIp: string, checkedAtMs: number): TailmeshPingResult {
  return {
    targetIp,
    reachable: true,
    connectionType: 'direct',
    latencyMs: 4,
    samples: [{ latencyMs: 4, via: '192.0.2.1:41641' }],
    checkedAt: new Date(checkedAtMs).toISOString(),
  };
}

describe('Tailmesh ping cache', () => {
  afterEach(() => clearTailmeshPingState());

  it('evicts results once they are past the display TTL', () => {
    const now = Date.now();
    recordTailmeshPing('100.64.0.1', ping('100.64.0.1', now - PING_CACHE_TTL_MS - 1), now);
    recordTailmeshPing('100.64.0.2', ping('100.64.0.2', now), now);

    expect([...latestPingByTarget.keys()]).toEqual(['100.64.0.2']);
    expect(getDisplayTailmeshPing('100.64.0.2')?.latencyMs).toBe(4);
  });

  it('drops results with an unparseable timestamp', () => {
    const now = Date.now();
    recordTailmeshPing('100.64.0.3', { ...ping('100.64.0.3', now), checkedAt: 'not-a-date' }, now);
    expect(latestPingByTarget.size).toBe(0);
  });

  it('stays bounded however many distinct targets are pinged', () => {
    const now = Date.now();
    const total = PING_CACHE_MAX_TARGETS + 25;
    for (let i = 0; i < total; i += 1) {
      const ip = `100.64.${Math.floor(i / 250)}.${(i % 250) + 1}`;
      recordTailmeshPing(ip, ping(ip, now), now);
    }

    expect(latestPingByTarget.size).toBe(PING_CACHE_MAX_TARGETS);
    // The oldest targets are evicted first; the newest are kept.
    expect(latestPingByTarget.has('100.64.0.1')).toBe(false);
    const lastIndex = total - 1;
    const lastIp = `100.64.${Math.floor(lastIndex / 250)}.${(lastIndex % 250) + 1}`;
    expect(latestPingByTarget.has(lastIp)).toBe(true);
  });

  it('re-pinging a target refreshes it rather than evicting it as oldest', () => {
    const now = Date.now();
    for (let i = 0; i < PING_CACHE_MAX_TARGETS; i += 1) {
      const ip = `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`;
      recordTailmeshPing(ip, ping(ip, now), now);
    }
    recordTailmeshPing('10.0.0.1', ping('10.0.0.1', now), now);
    recordTailmeshPing('192.0.2.9', ping('192.0.2.9', now), now);

    expect(latestPingByTarget.size).toBe(PING_CACHE_MAX_TARGETS);
    expect(latestPingByTarget.has('10.0.0.1')).toBe(true);
    expect(latestPingByTarget.has('10.0.0.2')).toBe(false);
  });
});
