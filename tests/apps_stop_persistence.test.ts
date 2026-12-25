import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Docker from 'dockerode';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildAutoDiscoveredApps } from '../shared/autoApps.js';
import type { AppConfig, ContainerInfo, HomelabConfig, HostTelemetry, ServerConfig } from '../shared/types.js';
import {
  collectContainersViaDockerApi,
  collectContainersViaSshCached,
  extractPortsFromInspect,
  pruneContainerCaches,
} from '../server/collectors/docker.js';
import { AppsAndInsights } from '../client/src/components/AppsAndInsights.js';

const baseServer: ServerConfig = {
  id: 'home-node',
  name: 'Home Node',
  hostname: 'home-node',
  role: 'Primary',
  mascot: 'home-kun',
  accent: 'sky',
  os: 'Ubuntu 24.04',
  arch: 'x64',
  tailscaleIp: '100.64.0.20',
  lanIp: '192.0.2.20',
  specs: { cores: 4, cpuModel: 'x64', memoryGb: 16 },
  docker: { mode: 'tcp', host: '100.64.0.20', port: 2375 },
  metricsMode: 'ssh-linux',
};

function makeContainer(overrides: Partial<ContainerInfo>): ContainerInfo {
  return {
    id: 'home-node-111122223333',
    name: 'vaultwarden',
    serverId: 'home-node',
    image: 'vaultwarden/server:latest',
    state: 'running',
    status: 'Up 2 hours',
    health: 'none',
    ports: ['8222:80/tcp'],
    networks: ['bridge'],
    mounts: [],
    cpuPercent: 0.1,
    memoryUsedMb: 64,
    memoryLimitMb: 1024,
    ...overrides,
  };
}

describe('buildAutoDiscoveredApps stop persistence', () => {
  it('retains stopped containers with known web ports and previously discovered apps with empty ports', () => {
    const running = makeContainer({ state: 'running', ports: ['8222:80/tcp'] });
    const initial = buildAutoDiscoveredApps([], [running], [baseServer], { selfPort: 3000 });
    expect(initial).toHaveLength(1);
    expect(initial[0]?.url).toBe('http://100.64.0.20:8222');

    // Exited container with empty ports stays visible via previousApps
    const exitedEmpty = makeContainer({
      state: 'exited',
      status: 'Exited (0) 5 seconds ago',
      ports: [],
      cpuPercent: null,
      memoryUsedMb: null,
    });
    const retained = buildAutoDiscoveredApps([], [exitedEmpty], [baseServer], {
      selfPort: 3000,
      previousApps: initial,
    });
    expect(retained).toHaveLength(1);
    expect(retained[0]).toMatchObject({
      id: initial[0]?.id,
      containerName: 'vaultwarden',
      url: 'http://100.64.0.20:8222',
      altUrl: 'http://192.0.2.20:8222',
      autoDiscovered: true,
    });

    // Other non-running states with known ports are also discovered directly
    const paused = makeContainer({ id: 'home-node-p1', name: 'paperless', state: 'paused', ports: ['8000:8000/tcp'] });
    const dead = makeContainer({ id: 'home-node-d1', name: 'homepage', state: 'dead', ports: ['3000:3000/tcp'] });
    const created = makeContainer({ id: 'home-node-c1', name: 'n8n', state: 'unknown', status: 'Created', ports: ['5678:5678/tcp'] });
    const selfStopped = makeContainer({
      id: 'home-node-s1',
      name: 'the-house-tour',
      image: 'ghcr.io/demo-org/the-house-tour:latest',
      state: 'exited',
      ports: [],
    });

    const discovered = buildAutoDiscoveredApps([], [paused, dead, created, selfStopped], [baseServer], {
      selfPort: 3003,
    });
    expect(discovered.map((a) => a.containerName)).toEqual(['paperless', 'homepage', 'n8n', 'the-house-tour']);
    expect(discovered.find((a) => a.containerName === 'the-house-tour')?.url).toBe('http://100.64.0.20:3003');
  });

  it('evicts previously discovered apps once their container is removed', () => {
    const running = makeContainer({ state: 'running', ports: ['8222:80/tcp'] });
    const initial = buildAutoDiscoveredApps([], [running], [baseServer]);
    expect(initial).toHaveLength(1);

    const afterRemoval = buildAutoDiscoveredApps([], [], [baseServer], { previousApps: initial });
    expect(afterRemoval).toEqual([]);
  });

  it('keeps infra sidecars and non-web headless containers filtered out', () => {
    const containers = [
      makeContainer({ id: 'home-node-a1', name: 'beszel-agent', image: 'henrygd/beszel-agent:latest', state: 'exited', ports: [] }),
      makeContainer({ id: 'home-node-a2', name: 'immich-postgres', image: 'postgres:16', state: 'exited', ports: ['5432:5432/tcp'] }),
      makeContainer({ id: 'home-node-a3', name: 'custom-broker', image: 'eclipse-mosquitto:2', state: 'exited', ports: ['1883:1883/tcp'] }),
      makeContainer({ id: 'home-node-a4', name: 'host-worker', image: 'busybox:latest', state: 'exited', restartPolicy: 'host', networks: ['host'], ports: [] }),
      makeContainer({ id: 'home-node-a5', name: 'cold-empty', image: 'alpine:latest', state: 'exited', ports: [] }),
    ];
    const roguePrev: AppConfig = {
      id: 'auto-home-node-beszel-agent',
      name: 'Beszel Agent',
      description: 'should still be filtered',
      category: 'observability',
      serverId: 'home-node',
      containerName: 'beszel-agent',
      url: 'http://100.64.0.20:45876',
      icon: 'activity',
      accent: 'sky',
      autoDiscovered: true,
    };

    const discovered = buildAutoDiscoveredApps([], containers, [baseServer], {
      previousApps: [roguePrev],
    });
    expect(discovered).toEqual([]);
  });
});

describe('docker collector port extraction and caching', () => {
  beforeEach(() => {
    pruneContainerCaches(new Set());
  });

  it('extracts published HostConfig.PortBindings and Config.ExposedPorts without duplicates', () => {
    const extracted = extractPortsFromInspect({
      HostConfig: {
        PortBindings: {
          '80/tcp': [
            { HostIp: '0.0.0.0', HostPort: '8083' },
            { HostIp: '::', HostPort: '8083' },
          ],
          '53/udp': [{ HostIp: '', HostPort: '' }],
          '99999/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }],
        },
      },
      Config: {
        ExposedPorts: {
          '80/tcp': {},
          '3000/tcp': {},
          '53/udp': {},
        },
      },
    });
    expect(extracted.ports).toEqual(['8083:80/tcp', '53/udp', '3000/tcp']);
    expect(extracted.portBindings).toContainEqual({
      ip: '0.0.0.0',
      publicPort: 8083,
      privatePort: 80,
      type: 'tcp',
    });
    expect(extracted.portBindings).toContainEqual({
      privatePort: 3000,
      type: 'tcp',
    });
  });

  it('caches last-seen ports for running containers and restores them after stopping', async () => {
    const fullId = '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff';
    const inspectSpy = vi.fn().mockResolvedValue({ HostConfig: {}, Config: {} });
    let running = true;

    const fakeDocker = {
      listContainers: vi.fn(async () => [
        {
          Id: fullId,
          Names: ['/vaultwarden'],
          Image: 'vaultwarden/server:latest',
          ImageID: 'sha256:img1',
          State: running ? 'running' : 'exited',
          Status: running ? 'Up 10 minutes' : 'Exited (0) 2 seconds ago',
          Ports: running ? [{ IP: '0.0.0.0', PublicPort: 8222, PrivatePort: 80, Type: 'tcp' }] : [],
          Labels: {},
          HostConfig: { NetworkMode: 'bridge' },
          NetworkSettings: { Networks: { bridge: {} } },
          Mounts: [],
        },
      ]),
      listImages: vi.fn(async () => []),
      getContainer: vi.fn(() => ({
        stats: vi.fn().mockRejectedValue(new Error('disabled')),
        inspect: inspectSpy,
      })),
    } as unknown as Docker;

    const first = await collectContainersViaDockerApi(baseServer, fakeDocker);
    expect(first[0]?.ports).toEqual(['8222:80/tcp']);

    running = false;
    const second = await collectContainersViaDockerApi(baseServer, fakeDocker);
    expect(second[0]?.state).toBe('exited');
    expect(second[0]?.ports).toEqual(['8222:80/tcp']);
    expect(inspectSpy).not.toHaveBeenCalled();

    // After container is pruned, cached ports are cleared
    pruneContainerCaches(new Set());
    const third = await collectContainersViaDockerApi(baseServer, fakeDocker);
    expect(inspectSpy).toHaveBeenCalledTimes(1);
    expect(third[0]?.ports).toEqual([]);
  });

  it('recovers cold-start stopped container ports via inspect and skips sidecars', async () => {
    const appId = 'aaaa1111222233334444555566667777888899990000aaaabbbbccccddddeeee';
    const exposedOnlyId = 'bbbb1111222233334444555566667777888899990000aaaabbbbccccddddeeee';
    const sidecarId = 'cccc1111222233334444555566667777888899990000aaaabbbbccccddddeeee';
    const inspectedIds: string[] = [];

    const fakeDocker = {
      listContainers: vi.fn(async () => [
        {
          Id: appId,
          Names: ['/adguardhome'],
          Image: 'adguard/adguardhome:latest',
          ImageID: 'sha256:adg',
          State: 'exited',
          Status: 'Exited (0) 1 hour ago',
          Ports: [],
          Labels: {},
          HostConfig: { NetworkMode: 'bridge' },
          NetworkSettings: { Networks: { bridge: {} } },
          Mounts: [],
        },
        {
          Id: exposedOnlyId,
          Names: ['/homepage'],
          Image: 'ghcr.io/gethomepage/homepage:latest',
          ImageID: 'sha256:hp',
          State: 'exited',
          Status: 'Exited (0) 1 hour ago',
          Ports: [],
          Labels: {},
          HostConfig: { NetworkMode: 'bridge' },
          NetworkSettings: { Networks: { bridge: {} } },
          Mounts: [],
        },
        {
          Id: sidecarId,
          Names: ['/immich-postgres'],
          Image: 'postgres:16',
          ImageID: 'sha256:pg',
          State: 'exited',
          Status: 'Exited (0) 1 hour ago',
          Ports: [],
          Labels: {},
          HostConfig: { NetworkMode: 'bridge' },
          NetworkSettings: { Networks: { bridge: {} } },
          Mounts: [],
        },
      ]),
      listImages: vi.fn(async () => []),
      getContainer: vi.fn((id: string) => ({
        stats: vi.fn().mockRejectedValue(new Error('disabled')),
        inspect: vi.fn(async () => {
          inspectedIds.push(id);
          if (id === appId) {
            return {
              HostConfig: { PortBindings: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8083' }] } },
              Config: { ExposedPorts: { '80/tcp': {}, '53/udp': {} } },
            };
          }
          if (id === exposedOnlyId) {
            return {
              HostConfig: { PortBindings: {} },
              Config: { ExposedPorts: { '3000/tcp': {} } },
            };
          }
          throw new Error('should not inspect sidecar');
        }),
      })),
    } as unknown as Docker;

    const containers = await collectContainersViaDockerApi(baseServer, fakeDocker);
    expect(inspectedIds.sort()).toEqual([appId, exposedOnlyId].sort());
    expect(containers.find((c) => c.name === 'adguardhome')?.ports).toEqual(['8083:80/tcp', '53/udp']);
    expect(containers.find((c) => c.name === 'homepage')?.ports).toEqual(['3000/tcp']);

    const discovered = buildAutoDiscoveredApps([], containers, [baseServer]);
    expect(discovered.map((a) => `${a.containerName}:${a.url}`)).toEqual([
      'adguardhome:http://100.64.0.20:8083',
      'homepage:http://100.64.0.20:3000',
    ]);

    // Second poll reuses cached ports without re-inspecting
    await collectContainersViaDockerApi(baseServer, fakeDocker);
    expect(inspectedIds).toHaveLength(2);
  });

  it('recovers stopped container ports via SSH __STOPPEDPORTS__ inspect output', async () => {
    vi.resetModules();
    const execSshCommand = vi.fn(async () =>
      [
        'ddd111222333\tvaultwarden\tvaultwarden/server:latest\texited\tExited (0) 3m ago\t\tvault',
        '__STATS__',
        '__DIGESTS__',
        '__HOSTPORTS__',
        '__STOPPEDPORTS__',
        'ddd111222333444555\t/vaultwarden\t{"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"8222"}]}\t{"80/tcp":{}}',
      ].join('\n'),
    );
    vi.doMock('../server/sshClient.js', () => ({
      execSshCommand,
      setSshClusterServers: vi.fn(),
      closeAllPooledSshClients: vi.fn(),
    }));
    const { collectContainersViaSshCached: collectSshFresh } = await import('../server/collectors/docker.js');
    const result = await collectSshFresh({ ...baseServer, id: 'ssh-cold-node' }, 0);
    expect(result[0]?.state).toBe('exited');
    expect(result[0]?.ports).toEqual(['8222:80/tcp']);
    vi.doUnmock('../server/sshClient.js');
    // Also verify default imported symbol stays callable without breaking type checks
    expect(typeof collectContainersViaSshCached).toBe('function');
  });
});

describe('collectLiveOverview retention across stop and removal', () => {
  it('preserves discoveredApps while container is exited with empty ports, and evicts on removal', async () => {
    vi.resetModules();
    let scenario: 'running' | 'stopped' | 'offline' | 'removed' = 'running';

    const makeHost = (online: boolean): HostTelemetry => ({
      serverId: 'live-node',
      online,
      source: 'live',
      lastUpdated: new Date().toISOString(),
      uptime: '1d',
      cpuPercent: 5,
      memoryUsedGb: 2,
      memoryTotalGb: 8,
      memoryPercent: 25,
      containersRunning: scenario === 'running' ? 1 : 0,
      containersTotal: scenario === 'removed' || scenario === 'offline' ? 0 : 1,
    });

    vi.doMock('../server/collectors/hostCollector.js', () => ({
      buildUnavailableHost: (srv: ServerConfig, error: string) => ({
        ...makeHost(false),
        serverId: srv.id,
        error,
      }),
      collectServerLive: async (srv: ServerConfig) => {
        if (scenario === 'offline') {
          return { host: makeHost(false), containers: [] };
        }
        if (scenario === 'removed') {
          return { host: makeHost(true), containers: [] };
        }
        return {
          host: makeHost(true),
          containers: [
            makeContainer({
              id: `${srv.id}-999988887777`,
              serverId: srv.id,
              name: 'vaultwarden',
              state: scenario === 'running' ? 'running' : 'exited',
              status: scenario === 'running' ? 'Up 1h' : 'Exited (0) 2s ago',
              ports: scenario === 'running' ? ['8222:80/tcp'] : [],
            }),
          ],
        };
      },
      hostHealthCache: new Map(),
      lastSeenByServer: new Map(),
      termuxCache: new Map(),
    }));
    vi.doMock('../server/collectors/tailscaleOverview.js', () => ({
      buildTailscalePeerSignature: () => '',
      collectTailscaleLive: async () => [],
      findMatchingTailnetPeer: () => undefined,
      getTailscaleOverviewCache: () => null,
      extractSubnetRoutes: () => [],
      fetchTailscaleLiveSources: async () => [],
      filterSubnetRoutes: () => [],
      invalidateTailscaleOverviewCache: () => undefined,
      isTailnetReservedOrHostCidr: () => false,
      parseTailscaleApiDevices: () => [],
      parseTailscaleStatusJson: () => [],
    }));
    vi.doMock('../server/collectors/appHealth.js', () => ({
      probeAppHealth: async (app: AppConfig) => ({
        appId: app.id,
        state: scenario === 'running' ? 'healthy' : 'unreachable',
        reachable: scenario === 'running',
        checkedAt: new Date().toISOString(),
      }),
      reconcileServiceHealth: (_app: AppConfig, health: unknown) => health,
    }));
    vi.doMock('../server/appInsights.js', () => ({
      collectAdGuardSnapshot: async () => undefined,
      collectAllAppInsights: async () => ({}),
      collectSyncthingSnapshot: async () => undefined,
    }));
    vi.doMock('../server/beszelMetrics.js', () => ({
      hydrateHostsViaBeszel: async () => undefined,
    }));
    vi.doMock('../server/imageUpdates.js', () => ({
      enrichContainersWithUpdates: async (containers: ContainerInfo[]) => containers,
    }));

    const { collectLiveOverview, invalidateServerCaches } = await import('../server/collectors.js');

    const config: HomelabConfig = {
      brand: { name: 'Lab', subtitle: 'Test', defaultBackdrop: 'graphite', showMascots: false },
      integrations: {},
      servers: [{ ...baseServer, id: 'live-node' }],
      apps: [],
      flows: [],
    };

    const run1 = await collectLiveOverview(config, false, true);
    expect(run1.discoveredApps?.map((a) => `${a.containerName}:${a.url}`)).toEqual([
      'vaultwarden:http://100.64.0.20:8222',
    ]);

    // Simulate user clicking Stop: cache invalidated, container now exited with empty ports
    invalidateServerCaches('live-node');
    scenario = 'stopped';
    const run2 = await collectLiveOverview(config, false, true);
    expect(run2.discoveredApps?.map((a) => `${a.containerName}:${a.url}`)).toEqual([
      'vaultwarden:http://100.64.0.20:8222',
    ]);
    expect(run2.appHealth[run2.discoveredApps![0]!.id]?.state).toBe('unreachable');

    // Transient host blip does not wipe cached previous app
    scenario = 'offline';
    const run3 = await collectLiveOverview(config, false, true);
    expect(run3.discoveredApps).toEqual([]);

    // Host comes back online with container still stopped and empty ports -> still recovered!
    scenario = 'stopped';
    const run4 = await collectLiveOverview(config, false, true);
    expect(run4.discoveredApps?.map((a) => `${a.containerName}:${a.url}`)).toEqual([
      'vaultwarden:http://100.64.0.20:8222',
    ]);

    // Host online and container actually removed -> evicted!
    scenario = 'removed';
    const run5 = await collectLiveOverview(config, false, true);
    expect(run5.discoveredApps).toEqual([]);

    vi.doUnmock('../server/collectors/hostCollector.js');
    vi.doUnmock('../server/collectors/tailscaleOverview.js');
    vi.doUnmock('../server/collectors/appHealth.js');
    vi.doUnmock('../server/appInsights.js');
    vi.doUnmock('../server/beszelMetrics.js');
    vi.doUnmock('../server/imageUpdates.js');
  });
});

describe('AppsAndInsights stopped app & Infra drawer UI', () => {
  it('matches containerName case-insensitively to show Start button and keeps stopped unmapped containers in Infra', () => {
    const server = {
      id: 'home-node',
      name: 'Home Node',
      hostname: 'home-node',
      role: 'Primary',
      mascot: 'home-kun' as const,
      accent: 'sky' as const,
      os: 'Ubuntu',
      arch: 'x64',
      tailscaleIp: '100.64.0.20',
      specs: { cores: 4, cpuModel: 'x64', memoryGb: 16 },
      metricsMode: 'ssh-linux' as const,
      sshEnabled: true,
      dockerEnabled: true,
      dockerMode: 'tcp' as const,
    };
    const stoppedApp: AppConfig = {
      id: 'auto-home-node-vaultwarden',
      name: 'Vaultwarden',
      description: 'Auto-discovered container',
      category: 'productivity',
      serverId: 'home-node',
      containerName: 'VaultWarden',
      url: 'http://100.64.0.20:8222',
      icon: 'box',
      accent: 'lavender',
      autoDiscovered: true,
    };
    const stoppedAppContainer = makeContainer({
      name: 'vaultwarden',
      state: 'exited',
      status: 'Exited (0) 10s ago',
      ports: [],
    });
    const stoppedInfraContainer = makeContainer({
      id: 'home-node-redis',
      name: 'redis-cache',
      image: 'redis:7',
      state: 'exited',
      status: 'Exited (0) 10s ago',
      ports: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(AppsAndInsights, {
        apps: [],
        discoveredApps: [stoppedApp],
        servers: [server],
        containers: [stoppedAppContainer, stoppedInfraContainer],
        appHealth: {
          [stoppedApp.id]: {
            appId: stoppedApp.id,
            state: 'unreachable',
            reachable: false,
            reason: 'Exited (0) 10s ago',
            checkedAt: new Date().toISOString(),
          },
        },
        appInsights: {},
        selectedHostFilter: null,
        searchQuery: '',
        onSelectHostFilter: () => undefined,
        onSearchChange: () => undefined,
        onOpenLogs: () => undefined,
        onControlContainers: async () => undefined,
      }),
    );

    expect(html).toContain('Vaultwarden');
    expect(html).toContain('aria-label="Start Vaultwarden"');
    expect(html).toContain('Infra (1)');
  });
});
