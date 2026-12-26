import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, ContainerInfo, HostTelemetry, OverviewPayload, ServerConfig } from '../shared/types.js';
import { buildAutoDiscoveredApps } from '../shared/autoApps.js';
import { collectSingleAppInsight } from '../server/appInsights.js';
import { AlertTracker, resolveNtfyAlertConfig } from '../server/ntfyAlerts.js';
import * as sshClient from '../server/sshClient.js';

const HOME_SERVER: ServerConfig = {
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
  ssh: { enabled: true, host: '100.68.44.107', port: 22, username: 'sethi' },
};

function makeHost(overrides: Partial<HostTelemetry> = {}): HostTelemetry {
  return {
    serverId: 'home-ts',
    online: true,
    source: 'live',
    lastUpdated: '2026-12-26T18:00:00.000Z',
    uptime: 'up 1d',
    cpuPercent: 12,
    memoryUsedGb: 2,
    memoryTotalGb: 8,
    memoryPercent: 25,
    containersRunning: 5,
    containersTotal: 5,
    disks: [
      {
        filesystem: '/dev/sda2',
        mountpoint: '/',
        usedGb: 67,
        totalGb: 914,
        usedPercent: 7,
        smartStatus: 'PASSED',
        smartReallocatedSectors: 0,
        smartPendingSectors: 0,
        health: 'healthy',
      },
    ],
    batteryPercent: 100,
    batteryStatus: 'Not charging',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<OverviewPayload> = {}): OverviewPayload {
  return {
    mode: 'live',
    timestamp: '2026-12-26T18:00:00.000Z',
    hosts: { 'home-ts': makeHost() },
    containers: [],
    discoveredApps: [],
    appHealth: {
      jellyfin: {
        appId: 'jellyfin',
        state: 'healthy',
        reachable: true,
        checkedAt: '2026-12-26T18:00:00.000Z',
      },
    },
    appInsights: {
      'auto-home-ts-frigate': {
        appId: 'auto-home-ts-frigate',
        status: 'ok',
        summary: '2/2 cams live · 3.0 fps',
        metrics: [],
        updatedAt: '2026-12-26T18:00:00.000Z',
      },
    },
    tailscalePeers: [],
    ...overrides,
  };
}

describe('resolveNtfyAlertConfig', () => {
  it('returns null when unset or invalid and parses valid settings safely', () => {
    expect(resolveNtfyAlertConfig({})).toBeNull();
    expect(resolveNtfyAlertConfig({ NTFY_URL: 'file:///etc/passwd' })).toBeNull();
    expect(resolveNtfyAlertConfig({ NTFY_URL: 'http://127.0.0.1:8086/', NTFY_TOPIC: 'bad topic!' })).toBeNull();

    expect(
      resolveNtfyAlertConfig({
        NTFY_URL: 'http://127.0.0.1:8086/',
        NTFY_TOPIC: 'lab-alerts',
        NTFY_TOKEN: 'tk_test',
        NTFY_BATTERY_LOW_PCT: '2',
        NTFY_ALERT_COOLDOWN_MS: '5000',
      }),
    ).toEqual({
      url: 'http://127.0.0.1:8086',
      topic: 'lab-alerts',
      token: 'tk_test',
      batteryLowPct: 5,
      cooldownMs: 10_000,
    });
  });
});

describe('AlertTracker', () => {
  const configuredAppIds = new Set(['jellyfin']);
  const opts = (now: number) => ({ batteryLowPct: 40, cooldownMs: 60_000, configuredAppIds, now });

  it('baselines silently on first snapshot and ignores demo mode', () => {
    const tracker = new AlertTracker();
    expect(tracker.evaluate(makeSnapshot({ mode: 'demo' }), opts(1000))).toEqual([]);
    const initialOffline = makeSnapshot({ hosts: { 'home-ts': makeHost({ online: false }) } });
    expect(tracker.evaluate(initialOffline, opts(2000))).toEqual([]);
  });

  it('debounces host offline/app down/frigate degraded across 2 polls and sends recovery', () => {
    const tracker = new AlertTracker();
    expect(tracker.evaluate(makeSnapshot(), opts(1000))).toEqual([]);

    const downSnap = makeSnapshot({
      hosts: { 'home-ts': makeHost({ online: false }) },
      appInsights: {
        'auto-home-ts-frigate': {
          appId: 'auto-home-ts-frigate',
          status: 'degraded',
          summary: '0/2 cams live · avg 0.0 fps',
          metrics: [],
          updatedAt: '2026-12-26T18:01:00.000Z',
        },
      },
      appHealth: {
        jellyfin: {
          appId: 'jellyfin',
          state: 'unreachable',
          reachable: false,
          checkedAt: '2026-12-26T18:01:00.000Z',
        },
      },
    });

    // First failing poll stays silent (debounce).
    expect(tracker.evaluate(downSnap, opts(2000))).toEqual([]);
    // Second consecutive failing poll fires alerts.
    const fired = tracker.evaluate(downSnap, opts(3000));
    expect(fired.map((e) => e.key).sort()).toEqual([
      'app-down:jellyfin',
      'frigate-degraded:auto-home-ts-frigate',
      'host-offline:home-ts',
    ]);
    // Recovery emits immediately when returning to healthy.
    const recovered = tracker.evaluate(makeSnapshot(), opts(4000));
    expect(recovered.map((e) => e.key).sort()).toEqual([
      'app-down:jellyfin',
      'frigate-degraded:auto-home-ts-frigate',
      'host-offline:home-ts',
    ]);
    expect(recovered.every((e) => e.title.toLowerCase().includes('recover'))).toBe(true);
  });

  it('alerts immediately on SMART failure, bad sectors, and low discharging battery with cooldown', () => {
    const tracker = new AlertTracker();
    expect(tracker.evaluate(makeSnapshot(), opts(1000))).toEqual([]);

    const critSnap = makeSnapshot({
      hosts: {
        'home-ts': makeHost({
          batteryPercent: 35,
          batteryStatus: 'Discharging',
          disks: [
            {
              filesystem: '/dev/sda2',
              mountpoint: '/',
              usedGb: 67,
              totalGb: 914,
              usedPercent: 7,
              smartStatus: 'FAILED',
              smartReallocatedSectors: 3,
              health: 'critical',
            },
          ],
        }),
      },
    });

    const fired = tracker.evaluate(critSnap, opts(2000));
    expect(fired.map((e) => e.key).sort()).toEqual([
      'battery-low:home-ts',
      'disk-smart-fail:home-ts:/',
    ]);

    // Recovery + immediate re-failure within cooldown does not re-fire alert.
    tracker.evaluate(makeSnapshot(), opts(3000));
    expect(tracker.evaluate(critSnap, opts(4000))).toEqual([]);
    // After cooldown expires, re-alerts.
    tracker.evaluate(makeSnapshot(), opts(70_000));
    expect(tracker.evaluate(critSnap, opts(71_000)).map((e) => e.key).sort()).toEqual([
      'battery-low:home-ts',
      'disk-smart-fail:home-ts:/',
    ]);
  });
});

describe('Frigate and WatchYourLAN auto-discovery and insights', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches insightConfig only to frigate (not frigate-notify) and watchyourlan', () => {
    const containers: ContainerInfo[] = [
      {
        id: '1',
        name: 'frigate',
        image: 'ghcr.io/blakeblackshear/frigate:stable',
        serverId: 'home-ts',
        state: 'running',
        status: 'Up',
        ports: ['0.0.0.0:5000->5000/tcp'],
        cpuPercent: null,
        memoryUsedMb: null,
        memoryLimitMb: null,
        networks: [],
        health: 'healthy',
        mounts: [],
      },
      {
        id: '2',
        name: 'frigate-notify',
        image: 'ghcr.io/0x2142/frigate-notify:dev',
        serverId: 'home-ts',
        state: 'running',
        status: 'Up',
        ports: ['8000/tcp'],
        cpuPercent: null,
        memoryUsedMb: null,
        memoryLimitMb: null,
        networks: [],
        health: 'healthy',
        mounts: [],
      },
      {
        id: '3',
        name: 'watchyourlan',
        image: 'aceberg/watchyourlan:latest',
        serverId: 'home-ts',
        state: 'running',
        status: 'Up',
        ports: ['0.0.0.0:8840->8840/tcp'],
        cpuPercent: null,
        memoryUsedMb: null,
        memoryLimitMb: null,
        networks: [],
        health: 'healthy',
        mounts: [],
      },
    ];
    const discovered = buildAutoDiscoveredApps([], containers, [HOME_SERVER]);
    expect(discovered.find((a) => a.containerName === 'frigate')?.insightConfig).toEqual({ type: 'frigate' });
    expect(discovered.find((a) => a.containerName === 'frigate-notify')?.insightConfig).toBeUndefined();
    expect(discovered.find((a) => a.containerName === 'watchyourlan')?.insightConfig).toEqual({ type: 'watchyourlan' });
  });

  it('collects Frigate degraded state and WatchYourLAN counts over SSH loopback fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('timeout'));
    vi.spyOn(sshClient, 'execSshRaw').mockImplementation(async (_srv, _cmd, opts) => {
      const stdin = String(opts?.stdinData ?? '');
      if (stdin.includes('127.0.0.1:5000/api/stats')) {
        return {
          stdout: Buffer.from(
            JSON.stringify({
              cameras: {
                camera_01: { camera_fps: 3.1, connection_quality: 'excellent' },
                camera_02: { camera_fps: 0, connection_quality: 'unusable' },
              },
              detectors: { ov: { inference_speed: 36.4 } },
            }) + '\n__HTTP_CODE__200',
          ),
          stderr: '',
          exitCode: 0,
        };
      }
      if (stdin.includes('127.0.0.1:8840/api/all')) {
        return {
          stdout: Buffer.from(
            JSON.stringify([
              { Now: 1, Known: 1 },
              { Now: 1, Known: 1 },
              { Now: 1, Known: 0 },
              { Now: 0, Known: 0 },
            ]) + '\n__HTTP_CODE__200',
          ),
          stderr: '',
          exitCode: 0,
        };
      }
      return { stdout: Buffer.from('\n__HTTP_CODE__0'), stderr: '', exitCode: 7 };
    });

    const frigateApp: AppConfig = {
      id: 'auto-home-ts-frigate',
      name: 'Frigate',
      description: 'NVR',
      category: 'observability',
      serverId: 'home-ts',
      containerName: 'frigate',
      url: 'http://100.68.44.107:5000',
      icon: 'camera',
      accent: 'sky',
      insightConfig: { type: 'frigate' },
    };
    const fInsight = await collectSingleAppInsight(frigateApp, [], { 'home-ts': makeHost() }, {}, HOME_SERVER);
    expect(fInsight.status).toBe('degraded');
    expect(fInsight.summary).toBe('1/2 cams live · avg 1.6 fps');
    expect(fInsight.metrics).toEqual([
      { label: 'Cameras', value: '1/2' },
      { label: 'Avg FPS', value: '1.6' },
      { label: 'Inference', value: '36ms' },
    ]);

    const wylApp: AppConfig = {
      id: 'watchyourlan',
      name: 'WatchYourLAN',
      description: 'LAN scanner',
      category: 'network',
      serverId: 'home-ts',
      containerName: 'watchyourlan',
      url: 'http://100.68.44.107:8840',
      icon: 'shield',
      accent: 'mint',
      insightConfig: { type: 'watchyourlan' },
    };
    const wInsight = await collectSingleAppInsight(wylApp, [], { 'home-ts': makeHost() }, {}, HOME_SERVER);
    expect(wInsight.status).toBe('ok');
    expect(wInsight.summary).toBe('3/4 online · 2 known · 2 unknown');
    expect(wInsight.metrics).toEqual([
      { label: 'Online', value: '3/4' },
      { label: 'Known', value: '2' },
      { label: 'Unknown', value: '2' },
    ]);
  });
});
