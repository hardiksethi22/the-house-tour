import { describe, expect, it } from 'vitest';
import type { HostTelemetry } from '../shared/types.js';
import {
  formatPercent,
  hasLiveHostMetrics,
  isHostProbeFailure,
  summarizeClusterResources,
} from '../client/src/utils/hostMetrics.js';
import { formatGb, formatGbUsage } from '../client/src/utils/format.js';

function host(overrides: Partial<HostTelemetry>): HostTelemetry {
  return {
    serverId: 'srv',
    online: true,
    source: 'live',
    lastUpdated: '2026-01-01T00:00:00.000Z',
    uptime: '1d',
    loadAvg: [0.1, 0.1, 0.1],
    cpuPercent: 40,
    memoryUsedGb: 4,
    memoryTotalGb: 8,
    memoryPercent: 50,
    containersRunning: 0,
    containersTotal: 0,
    ...overrides,
  };
}

// Mirrors server/collectors.ts buildUnavailableHost().
const unreachable = (id: string) =>
  host({
    serverId: id,
    online: false,
    source: 'fallback',
    error: 'connect ETIMEDOUT',
    uptime: 'unreachable',
    loadAvg: undefined,
    cpuPercent: 0,
    memoryUsedGb: 0,
    memoryTotalGb: 16,
    memoryPercent: 0,
  });

describe('host metric availability', () => {
  it('treats unreachable hosts and failed probes as missing data, not 0%', () => {
    expect(hasLiveHostMetrics(unreachable('a'))).toBe(false);
    expect(hasLiveHostMetrics(undefined)).toBe(false);

    const failedProbe = host({ error: 'docker: permission denied', memoryUsedGb: 0, loadAvg: undefined });
    expect(isHostProbeFailure(failedProbe)).toBe(true);
    expect(hasLiveHostMetrics(failedProbe)).toBe(false);
  });

  it('keeps genuinely idle hosts (0% CPU) as live data', () => {
    const idle = host({ cpuPercent: 0 });
    expect(hasLiveHostMetrics(idle)).toBe(true);
    // A partial error with real metrics still counts as live.
    expect(hasLiveHostMetrics(host({ error: 'smartctl missing' }))).toBe(true);
  });
});

describe('summarizeClusterResources', () => {
  it('excludes unreachable hosts from CPU and memory aggregates', () => {
    const servers = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const summary = summarizeClusterResources(servers, {
      a: host({ serverId: 'a', cpuPercent: 60, memoryUsedGb: 6, memoryTotalGb: 8 }),
      b: host({ serverId: 'b', cpuPercent: 20, memoryUsedGb: 2, memoryTotalGb: 8 }),
      c: unreachable('c'),
    });
    // Before the fix, the offline host's spec RAM inflated the denominator: 8 / 32 GB = 25%.
    expect(summary).toEqual({
      onlineNodes: 2,
      reportingNodes: 2,
      avgCpu: 40,
      memUsedGb: 8,
      memTotalGb: 16,
      memPct: 50,
    });
  });

  it('reports unavailable (null) rather than 0% when no host is reporting', () => {
    const summary = summarizeClusterResources([{ id: 'a' }, { id: 'b' }], { a: unreachable('a') });
    expect(summary.avgCpu).toBeNull();
    expect(summary.memPct).toBeNull();
    expect(summary.reportingNodes).toBe(0);
    expect(formatPercent(summary.avgCpu)).toBe('—');
  });

  it('ignores non-finite values from malformed telemetry', () => {
    const summary = summarizeClusterResources([{ id: 'a' }], {
      a: host({ cpuPercent: Number.NaN, memoryTotalGb: Number.NaN }),
    });
    expect(summary.avgCpu).toBe(0);
    expect(summary.memPct).toBeNull();
  });
});

describe('formatPercent', () => {
  it('distinguishes zero from missing', () => {
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(null)).toBe('—');
    expect(formatPercent(undefined)).toBe('—');
    expect(formatPercent(Number.NaN)).toBe('—');
  });

  it('renders every source at the same whole-number precision', () => {
    expect(formatPercent(9.96)).toBe('10%');
    expect(formatPercent(22.22)).toBe('22%');
    expect(formatPercent(17.5)).toBe('18%');
    expect(formatPercent(100)).toBe('100%');
  });

  it('never rounds light but real usage down to an idle-looking 0%', () => {
    expect(formatPercent(0.04)).toBe('<1%');
    expect(formatPercent(0.49)).toBe('<1%');
    expect(formatPercent(0.5)).toBe('1%');
  });
});

describe('formatGb / formatGbUsage', () => {
  it('uses at most one decimal and drops a trailing .0', () => {
    expect(formatGb(3.87)).toBe('3.9');
    expect(formatGb(12)).toBe('12');
    expect(formatGb(11.96)).toBe('12');
    expect(formatGb(0)).toBe('0');
  });

  it('drops decimals from 100 upwards', () => {
    expect(formatGb(412.4)).toBe('412');
    expect(formatGb(931.51)).toBe('932');
  });

  it('renders missing values as an em dash', () => {
    expect(formatGb(undefined)).toBe('—');
    expect(formatGb(null)).toBe('—');
    expect(formatGb(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('formats used/total pairs with a unit suffix', () => {
    expect(formatGbUsage(3.87, 12)).toBe('3.9/12G');
    expect(formatGbUsage(412.4, 931.5, ' GB')).toBe('412/932 GB');
    expect(formatGbUsage(undefined, 16)).toBe('—/16G');
  });
});
