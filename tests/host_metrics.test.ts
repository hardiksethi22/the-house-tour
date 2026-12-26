import { describe, expect, it } from 'vitest';
import type { HostTelemetry, ServerConfig } from '../shared/types.js';
import { parseProbeOutput } from '../server/collectors/hostProbe.js';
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

describe('parseProbeOutput battery and SMART health', () => {
  const linuxServer: ServerConfig = {
    id: 'home-ts',
    name: 'home-ts',
    hostname: 'sethihomeserver',
    role: 'media',
    mascot: 'home-kun',
    accent: 'peach',
    os: 'Ubuntu',
    arch: 'x86_64',
    tailscaleIp: '100.68.44.107',
    specs: { cores: 4, cpuModel: 'i5-4200U', memoryGb: 8 },
    docker: { mode: 'ssh' },
    metricsMode: 'ssh-linux',
  };

  const androidServer: ServerConfig = {
    id: 'nord',
    name: 'nord',
    hostname: 'oneplus-nord',
    role: 'edge',
    mascot: 'pocket-bot',
    accent: 'mint',
    platform: 'edge-android',
    os: 'Android',
    arch: 'arm64',
    tailscaleIp: '100.101.120.80',
    specs: { cores: 8, cpuModel: 'SD765G', memoryGb: 8 },
    docker: { mode: 'none' },
    metricsMode: 'ssh-termux',
  };

  it('parses Linux battery health % and ATA SMART warning details', () => {
    const raw = [
      '__UPTIME__',
      '12345.0 23456.0',
      '__LOAD__',
      '0.50 0.40 0.30 1/200 123',
      '__MEM__',
      'MemTotal:        7300000 kB',
      'MemAvailable:    4900000 kB',
      '__TEMP__',
      '47000',
      '__BATT__',
      '{"percentage":100,"status":"Not charging","full":"3977000","design":"6000000","cycles":"0","voltageUv":"12791000","health":""}',
      '__DISK__',
      'Filesystem Type 1024-blocks Used Available Capacity Mounted on',
      '/dev/sda2 ext4 958000000 70000000 840000000 8% /',
      '__SMART__',
      'SMART overall-health self-assessment test result: PASSED',
      '  5 Reallocated_Sector_Ct   0x0033   100   100   010    Pre-fail  Always       -       2',
      '  9 Power_On_Hours          0x0032   090   090   000    Old_age   Always       -       12345',
      '194 Temperature_Celsius     0x0022   063   055   000    Old_age   Always       -       37 (Min/Max 20/45)',
      '197 Current_Pending_Sector  0x0012   100   100   000    Old_age   Always       -       0',
    ].join('\n');

    const parsed = parseProbeOutput(linuxServer, raw, []);
    expect(parsed.batteryPercent).toBe(100);
    expect(parsed.batteryHealthPercent).toBe(66);
    expect(parsed.batteryCycles).toBe(0);
    expect(parsed.batteryVoltageMv).toBe(12791);
    expect(parsed.android).toBeUndefined();
    expect(parsed.disks?.[0]).toMatchObject({
      smartStatus: 'PASSED',
      smartTempC: 37,
      smartPowerOnHours: 12345,
      smartReallocatedSectors: 2,
      smartPendingSectors: 0,
      health: 'warning',
    });
  });

  it('parses Android battery health label, cycles, and voltage without bogus placeholder %', () => {
    const raw = [
      '__UPTIME__',
      '86400.0 0.0',
      '__MEM__',
      'MemTotal:        8000000 kB',
      'MemAvailable:    4000000 kB',
      '__BATT__',
      '__SYSFS__68|Not charging|291|3890000|0|Good|50',
      '__DISK__',
      'Filesystem 1K-blocks Used Available Use% Mounted on',
      '/dev/block/dm-45 105000000 22000000 83000000 21% /data/user/0',
    ].join('\n');

    const parsed = parseProbeOutput(androidServer, raw, []);
    expect(parsed.batteryPercent).toBe(68);
    expect(parsed.batteryStatus).toBe('Not charging');
    expect(parsed.batteryHealthLabel).toBe('Good');
    expect(parsed.batteryCycles).toBe(50);
    expect(parsed.batteryVoltageMv).toBe(3890);
    expect(parsed.batteryHealthPercent).toBeUndefined();
    expect(parsed.android?.batteryHealth).toBe('Good');
  });
});
