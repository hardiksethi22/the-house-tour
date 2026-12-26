import { sortAuditFindings } from '../../../shared/audit';
import { buildAutoDiscoveredApps } from '../../../shared/autoApps';
import type {
  AdGuardStatsSnapshot,
  AppConfig,
  AppHealthStatus,
  AppInsight,
  AuditFinding,
  AuditHistoryEntry,
  AuditLayerStatus,
  AuditNodeSummary,
  AuditRunCounts,
  AuditRunRequest,
  AuditRunResult,
  ContainerInfo,
  DiagnosticCategory,
  DiagnosticCheckResult,
  DiagnosticsReport,
  FileListResponse,
  FileReadResponse,
  HostServiceCheck,
  HostTelemetry,
  JobKind,
  JobLogsResponse,
  JobScriptResponse,
  JobsSnapshot,
  ManagedJob,
  OverviewPayload,
  SanitizedHomelabConfig,
  SanitizedServerConfig,
  SyncthingStatsSnapshot,
  TailmeshPeer,
  TailmeshPingRequest,
  TailmeshPingResult,
  TailmeshReachabilityCell,
  TailmeshSnapshot,
} from '../../../shared/types';

export const STATIC_DEMO_CONFIG: SanitizedHomelabConfig = {
  demoMode: true,
  readOnly: false,
  authMode: 'none',
  terminalPinRequired: false,
  configuredSecretKeys: [],
  envSecretKeys: [],
  brand: {
    name: 'Homelab Control',
    subtitle: 'Static Demo Preview',
    defaultBackdrop: 'graphite',
    showMascots: true,
  },
  integrations: {
    beszelUrl: 'http://100.64.0.10:8090',
    dozzleUrl: 'http://100.64.0.10:8888',
    uptimeKumaUrl: 'http://100.64.0.10:3001',
    wudUrl: 'http://100.64.0.10:3002',
    adguardUrl: 'http://100.64.0.20:8083',
    syncthingUrl: 'http://100.64.0.10:8384',
  },
  servers: [
    {
      id: 'cloud-node',
      name: 'edge-proxy-01',
      hostname: 'edge-proxy',
      role: 'Edge Reverse Proxy & Apps',
      mascot: 'cloud-chan',
      accent: 'sky',
      os: 'Ubuntu 24.04 LTS',
      arch: 'x86_64',
      tailscaleIp: '100.64.0.10',
      specs: { cores: 4, cpuModel: 'AMD EPYC vCPU', memoryGb: 8, diskGb: 160 },
      metricsMode: 'local-linux',
      mounts: ['/', '/var/lib/docker'],
      externalLinks: {
        consoleUrl: 'http://100.64.0.10:8088',
        consoleLabel: 'CasaOS',
        consoleIcon: 'layout-grid',
      },
      sshEnabled: true,
      sshUsername: 'admin',
      sshTarget: 'admin@100.64.0.10:22',
      dockerEnabled: true,
      dockerMode: 'tcp',
    },
    {
      id: 'home-node',
      name: 'core-server-01',
      hostname: 'lab-core',
      role: 'Media & Compute Node',
      mascot: 'home-kun',
      accent: 'peach',
      os: 'Debian 12 LTS',
      arch: 'x86_64',
      tailscaleIp: '100.64.0.20',
      lanIp: '192.0.2.20',
      specs: { cores: 8, cpuModel: 'Core i5-12400', memoryGb: 32, diskGb: 2000 },
      metricsMode: 'ssh-linux',
      mounts: ['/', '/srv/media'],
      externalLinks: {
        consoleUrl: 'http://100.64.0.20:80',
        consoleLabel: 'Cockpit',
        consoleIcon: 'server',
      },
      sshEnabled: true,
      sshUsername: 'admin',
      sshTarget: 'admin@100.64.0.20:22',
      dockerEnabled: true,
      dockerMode: 'tcp',
    },
    {
      id: 'edge-node',
      name: 'backup-nas-01',
      hostname: 'nas-vault',
      role: 'Encrypted Edge & Sync Node',
      mascot: 'pocket-bot',
      accent: 'mint',
      platform: 'edge-android',
      os: 'Android (Termux)',
      arch: 'aarch64',
      tailscaleIp: '100.64.0.30',
      lanIp: '192.0.2.30',
      specs: { cores: 8, cpuModel: 'Kryo-4XX', memoryGb: 8, diskGb: 128 },
      metricsMode: 'ssh-termux',
      mounts: ['/data', '/sdcard'],
      sshEnabled: true,
      sshUsername: 'u0_a286',
      sshTarget: 'u0_a286@100.64.0.30:8022',
      sshJumpHost: 'home-node',
      dockerEnabled: false,
      dockerMode: 'none',
    },
  ],
  apps: [
    {
      id: 'immich',
      name: 'Immich',
      description: 'Photo & video AI gallery',
      category: 'photos',
      serverId: 'cloud-node',
      containerName: 'immich-server',
      url: 'http://100.64.0.10:2283',
      icon: 'camera',
      accent: 'peach',
      featured: true,
      insightConfig: { type: 'immich' },
    },
    {
      id: 'jellyfin',
      name: 'Jellyfin',
      description: 'Media streaming server',
      category: 'media',
      serverId: 'home-node',
      containerName: 'jellyfin',
      url: 'http://100.64.0.20:8096',
      altUrl: 'http://192.0.2.20:8096',
      icon: 'tv',
      accent: 'lavender',
      featured: true,
      insightConfig: { type: 'jellyfin' },
    },
    {
      id: 'uptime-kuma',
      name: 'Uptime Kuma',
      description: 'Service uptime monitors',
      category: 'observability',
      serverId: 'cloud-node',
      containerName: 'uptime-kuma',
      url: 'http://100.64.0.10:3001',
      icon: 'heart-pulse',
      accent: 'mint',
      featured: true,
      insightConfig: { type: 'uptime-kuma' },
    },
    {
      id: 'beszel',
      name: 'Beszel',
      description: 'Host & container metrics',
      category: 'observability',
      serverId: 'cloud-node',
      containerName: 'beszel',
      url: 'http://100.64.0.10:8090',
      icon: 'activity',
      accent: 'sky',
      featured: true,
      insightConfig: { type: 'beszel' },
    },
  ],
  flows: [
    {
      id: 'demo-flow',
      label: 'Core Mesh',
      description: 'Reverse proxy ingress to self-hosted media & photos stack',
      nodes: [
        {
          id: 'caddy',
          label: 'Caddy Ingress',
          sublabel: 'TLS Edge',
          kind: 'external',
          serverId: 'cloud-node',
          boundContainerId: 'caddy',
          icon: 'globe',
          accent: 'sky',
          x: 60,
          y: 110,
        },
        {
          id: 'immich',
          label: 'Immich',
          sublabel: 'Photos + NFS',
          kind: 'app',
          serverId: 'cloud-node',
          appId: 'immich',
          boundContainerId: 'immich-server',
          url: 'http://100.64.0.10:2283',
          icon: 'camera',
          accent: 'peach',
          x: 340,
          y: 50,
        },
        {
          id: 'jellyfin',
          label: 'Jellyfin',
          sublabel: 'Media Vault',
          kind: 'app',
          serverId: 'home-node',
          appId: 'jellyfin',
          boundContainerId: 'jellyfin',
          url: 'http://100.64.0.20:8096',
          icon: 'tv',
          accent: 'lavender',
          x: 340,
          y: 190,
        },
      ],
      edges: [
        { id: 'e1', source: 'caddy', target: 'immich', label: '2283/tcp', accent: 'peach', animated: true },
        { id: 'e2', source: 'caddy', target: 'jellyfin', label: 'Tailnet', accent: 'lavender', animated: true },
      ],
    },
  ],
  tailscale: {
    tailnetName: 'example.ts.net',
    peers: [
      { id: 'cloud-node', name: 'edge-proxy-01', tailscaleIp: '100.64.0.10', os: 'linux', role: 'Edge Proxy' },
      { id: 'home-node', name: 'core-server-01', tailscaleIp: '100.64.0.20', os: 'linux', role: 'Compute & Media' },
      { id: 'edge-node', name: 'backup-nas-01', tailscaleIp: '100.64.0.30', os: 'termux', role: 'Backup Vault' },
    ],
    routes: [],
  },
};

export function buildStaticDemoOverview(cfg: SanitizedHomelabConfig): OverviewPayload {
  const now = new Date().toISOString();
  const phase = Date.now() / 2200;

  const hosts: Record<string, HostTelemetry> = {};
  const containers: ContainerInfo[] = [];
  const appHealth: Record<string, AppHealthStatus> = {};
  const appInsights: Record<string, AppInsight> = {};

  cfg.servers.forEach((srv: SanitizedServerConfig, idx: number) => {
    const cpu = Number((12 + idx * 5 + Math.sin(phase + idx) * 4).toFixed(1));
    const memTotal = srv.specs.memoryGb || 8;
    const memUsed = Number((memTotal * 0.34 + Math.cos(phase + idx) * 0.25).toFixed(2));
    const diskTotal = srv.specs.diskGb || 200;
    const diskUsed = Math.round(diskTotal * (idx === 0 ? 0.18 : 0.32));

    const isEdge =
      srv.platform === 'edge-android' ||
      srv.platform === 'android' ||
      srv.metricsMode === 'ssh-termux';
    const healthChecks: HostServiceCheck[] = isEdge
      ? [
          {
            id: 'nord-status',
            name: 'Edge Archive Watchdog (:8099)',
            status: 'healthy',
            summary: '142 staged files · 486.4 MB',
            detail: 'Next cleanup: 3h 40m',
            checkedAt: now,
          },
          {
            id: 'syncthing-edge',
            name: 'Syncthing Sync Engine',
            status: 'healthy',
            summary: 'REST health OK · :22000/:8384 active',
            checkedAt: now,
          },
          {
            id: 'beszel-agent',
            name: 'Beszel Agent (:45876)',
            status: 'healthy',
            summary: 'Agent process running',
            checkedAt: now,
          },
          {
            id: 'root-wakelock',
            name: 'Root & Wake-Lock Guard',
            status: 'healthy',
            summary: 'Magisk root active · wake-lock held',
            checkedAt: now,
          },
        ]
      : idx === 1
        ? [
            {
              id: 'home-healthcheck',
              name: 'Systemd Healthcheck Timer',
              status: 'healthy',
              summary: 'home-healthcheck.timer active · last run OK',
              checkedAt: now,
            },
            {
              id: 'tailscale-corpdns',
              name: 'Tailscale MagicDNS Loop Guard',
              status: 'healthy',
              summary: 'CorpDNS: false (DNS loop safe)',
              checkedAt: now,
            },
            {
              id: 'adguard-dns',
              name: 'AdGuard DNS & WebUI',
              status: 'healthy',
              summary: 'DNS :53 listening · UI :8083 up',
              checkedAt: now,
            },
            {
              id: 'docker-autoupdate',
              name: 'Weekly Docker Auto-Update',
              status: 'healthy',
              summary: 'Sundays 04:00 UTC · 14 checked · 1 updated · 1 pinned',
              checkedAt: now,
            },
          ]
        : [
            {
              id: 'docker-daemon',
              name: 'Docker Engine',
              status: 'healthy',
              summary: 'Containers active & healthy',
              checkedAt: now,
            },
            {
              id: 'docker-autoupdate',
              name: 'Weekly Docker Auto-Update',
              status: 'healthy',
              summary: 'Sundays 03:30 UTC · 18 checked · 1 updated · 5 pinned',
              checkedAt: now,
            },
          ];

    hosts[srv.id] = {
      serverId: srv.id,
      online: true,
      source: 'demo',
      lastUpdated: now,
      lastSeen: now,
      connectionPath:
        srv.metricsMode === 'local-linux'
          ? 'local'
          : srv.sshJumpHost
            ? `jump:${srv.sshJumpHost}`
            : 'direct',
      uptime: idx === 0 ? 'up 1w 4d' : idx === 1 ? 'up 2w 1d' : 'up 12d 14h',
      loadAvg: [0.24, 0.28, 0.21],
      cpuPercent: cpu,
      memoryUsedGb: memUsed,
      memoryTotalGb: memTotal,
      memoryPercent: Math.round((memUsed / memTotal) * 100),
      diskUsedGb: diskUsed,
      diskTotalGb: diskTotal,
      diskPercent: Math.round((diskUsed / diskTotal) * 100),
      disks: [
        {
          filesystem: isEdge ? '/dev/block/dm-45' : '/dev/sda1',
          mountpoint: isEdge ? '/data' : '/',
          fsType: isEdge ? 'f2fs' : 'ext4',
          usedGb: diskUsed,
          totalGb: diskTotal,
          usedPercent: Math.round((diskUsed / diskTotal) * 100),
          ...(isEdge ? {} : { smartStatus: 'PASSED' as const }),
          health: 'healthy',
        },
      ],
      ...(isEdge
        ? {
            batteryPercent: 69,
            batteryStatus: 'Not charging',
            temperatureC: 29.3,
            android: {
              batteryVoltageMv: 3923,
              batteryCurrentMa: 0,
              batteryTempC: 29.3,
              batteryHealth: 'Good',
              rootGranted: true,
              wakeLockActive: true,
              tailscaleState: `Connected (${srv.tailscaleIp})`,
              syncthingRunning: true,
              syncthingApiReachable: true,
              beszelAgentRunning: true,
              storage: {
                stagedFilesCount: 142,
                stagedSizeMb: 486.4,
                oldestFile: 'IMG_20261119_084210.jpg',
                oldestAgeDays: 28,
                daysUntilCleanup: 2,
                nextCleanupIn: '3h 40m',
                cleanupStatus: 'OK',
                healthUrlReachable: true,
              },
            },
          }
        : idx === 1
          ? { swapUsedGb: 0.65, swapTotalGb: 4, batteryPercent: 100, batteryStatus: 'Full', temperatureC: 44.2 }
          : { temperatureC: 38.6 }),
      healthChecks,
      ...(!isEdge
        ? {
            autoUpdate: {
              host: srv.hostname,
              schedule: idx === 1 ? 'Sundays 04:00 UTC' : 'Sundays 03:30 UTC',
              scheduler: idx === 1 ? ('cron' as const) : ('systemd' as const),
              timerActive: true,
              lastRunAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString(),
              nextRunAt: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
              durationSec: idx === 1 ? 18.4 : 14.1,
              status: 'ok' as const,
              checkedCount: idx === 1 ? 15 : 20,
              updatedCount: 1,
              upToDateCount: idx === 1 ? 13 : 14,
              skippedPinnedCount: idx === 1 ? 1 : 5,
              errorCount: 0,
              updated: [
                idx === 1
                  ? { name: 'radarr', image: 'lscr.io/linuxserver/radarr:latest', kind: 'compose' }
                  : { name: 'dozzle', image: 'amir20/dozzle:latest', kind: 'standalone' },
              ],
              pinned: [],
              errors: [],
              prunedSpace: idx === 1 ? '412 MB' : '680 MB',
            },
          }
        : {}),
      containersRunning: 0,
      containersTotal: 0,
    };

    if (srv.dockerEnabled) {
      cfg.apps
        .filter((a: AppConfig) => a.serverId === srv.id && a.containerName)
        .forEach((a: AppConfig, cIdx: number) => {
          const isImmich = a.containerName === 'immich-server';
          containers.push({
            id: `${srv.id}-${a.containerName}`,
            name: a.containerName!,
            serverId: srv.id,
            image: isImmich
              ? 'ghcr.io/immich-app/immich-server:v1.124.2'
              : `ghcr.io/example/${a.id}:latest`,
            imageUpdate: isImmich
              ? {
                  status: 'update-available',
                  currentTag: 'v1.124.2',
                  latestTag: 'v1.125.0',
                  source: 'demo',
                  checkedAt: now,
                }
              : {
                  status: 'up-to-date',
                  currentTag: 'latest',
                  source: 'demo',
                  checkedAt: now,
                },
            state: 'running',
            status: 'Up 8 days (healthy)',
            health: 'healthy',
            project: 'homelab',
            ports: ['8080:8080/tcp'],
            networks: ['homelab_default'],
            mounts: [],
            cpuPercent: Number((0.4 + cIdx * 0.3).toFixed(1)),
            memoryUsedMb: 128 + cIdx * 64,
            memoryLimitMb: memTotal * 1024,
          });
        });
    }
  });

  // Unmapped demo containers to demonstrate automatic discovery
  const homeSrv = cfg.servers[1] || cfg.servers[0];
  const cloudSrv = cfg.servers[0];
  const edgeSrv = cfg.servers[2] || cloudSrv;

  if (cloudSrv?.dockerEnabled) {
    containers.push({
      id: `${cloudSrv.id}-the-house-tour`,
      name: 'the-house-tour',
      serverId: cloudSrv.id,
      image: 'ghcr.io/demo-org/the-house-tour:latest',
      imageUpdate: {
        status: 'up-to-date',
        currentTag: 'latest',
        source: 'demo',
        checkedAt: now,
      },
      state: 'running',
      status: 'Up 8 days (healthy)',
      health: 'healthy',
      project: 'monitoring',
      ports: ['3000:3000/tcp'],
      networks: ['host'],
      mounts: [],
      cpuPercent: 0.2,
      memoryUsedMb: 52,
      memoryLimitMb: 4096,
    });
  }

  if (homeSrv?.dockerEnabled) {
    containers.push({
      id: `${homeSrv.id}-adguardhome`,
      name: 'adguardhome',
      serverId: homeSrv.id,
      image: 'adguard/adguardhome:v0.107.55',
      imageUpdate: {
        status: 'update-available',
        currentTag: 'v0.107.55',
        latestTag: 'v0.107.56',
        source: 'demo',
        checkedAt: now,
      },
      state: 'running',
      status: 'Up 8 days (healthy)',
      health: 'healthy',
      project: 'network',
      ports: ['8083:80/tcp', '53/udp'],
      networks: ['bridge'],
      mounts: [],
      cpuPercent: 0.2,
      memoryUsedMb: 74,
      memoryLimitMb: 4096,
    });
  }

  // Recompute container counts from actual containers array per host
  for (const srv of cfg.servers) {
    const srvContainers = containers.filter((c) => c.serverId === srv.id);
    if (hosts[srv.id]) {
      hosts[srv.id].containersTotal = srvContainers.length;
      hosts[srv.id].containersRunning = srvContainers.filter((c) => c.state === 'running').length;
    }
  }

  const discoveredApps = buildAutoDiscoveredApps(cfg.apps, containers, cfg.servers, {
    selfPort: 3000,
  });
  discoveredApps.forEach((a: AppConfig, idx: number) => {
    appHealth[a.id] = {
      appId: a.id,
      state: 'healthy',
      reachable: true,
      statusCode: 200,
      latencyMs: 8 + idx * 4,
      reason: 'HTTP 200 (auto-discovered)',
      checkedAt: now,
    };
  });

  cfg.apps.forEach((a: AppConfig, idx: number) => {
    const degraded = a.id === 'beszel';
    const isAclDockerFallback = a.id === 'jellyfin' || a.serverId === 'home-node';
    appHealth[a.id] = {
      appId: a.id,
      state: degraded ? 'degraded' : 'healthy',
      reachable: true,
      ...(isAclDockerFallback && !degraded
        ? {
            probeSource: 'docker-fallback' as const,
            reason: 'via Docker · HTTP blocked by ACL',
          }
        : {
            statusCode: 200,
            latencyMs: 9 + idx * 5,
            probeSource: 'http' as const,
            reason: degraded ? 'Awaiting telemetry response' : 'HTTP 200',
          }),
      checkedAt: now,
    };
    const insightKind = a.insightConfig?.type || a.id;
    const pingLabel = `${9 + idx * 5}ms`;
    let summary: string;
    let metrics: AppInsight['metrics'];

    if (degraded) {
      summary = 'Waiting for Beszel API auth';
      metrics = [];
    } else if (isAclDockerFallback) {
      summary =
        insightKind === 'jellyfin'
          ? 'Media server running (ACL blocks HTTP API)'
          : 'Container running (ACL blocks HTTP API)';
      metrics = [
        { label: 'Status', value: 'Running' },
        { label: 'Probe', value: 'Docker' },
      ];
    } else if (insightKind === 'immich') {
      summary = '14,820 photos · 1,142 videos';
      metrics = [
        { label: 'Library', value: '184 GB' },
        { label: 'Ping', value: pingLabel },
      ];
    } else if (insightKind === 'uptime-kuma') {
      summary = '24/24 monitors up · 99.98% 30d';
      metrics = [
        { label: 'Up', value: '24/24' },
        { label: 'Ping', value: pingLabel },
      ];
    } else if (insightKind === 'jellyfin') {
      summary = '412 movies · 68 series · 0 active streams';
      metrics = [
        { label: 'Streams', value: '0' },
        { label: 'Ping', value: pingLabel },
      ];
    } else {
      summary = 'Service healthy · responding normally';
      metrics = [
        { label: 'Status', value: 'Online' },
        { label: 'Ping', value: pingLabel },
      ];
    }

    appInsights[a.id] = {
      appId: a.id,
      status: degraded ? 'degraded' : 'ok',
      summary,
      metrics,
      updatedAt: now,
    };
  });

  const demoTailmesh = buildStaticDemoTailmeshSnapshot(cfg);

  const adguard: AdGuardStatsSnapshot = {
    appId: `${homeSrv.id}-adguardhome`,
    serverId: homeSrv.id,
    url: cfg.integrations.adguardUrl || `http://${homeSrv.tailscaleIp}:8083`,
    status: 'ok',
    summary: '148,920 queries · 21.4% blocked · 11.8ms avg',
    protectionEnabled: true,
    running: true,
    version: 'v0.107.55',
    dnsPort: 53,
    ratelimit: 0,
    totalQueries: 148920,
    blockedFiltering: 31868,
    blockedPercent: 21.4,
    replacedSafebrowsing: 14,
    replacedParental: 0,
    avgProcessingMs: 11.8,
    topQueriedDomains: [
      { name: 'api.github.com', count: 14210 },
      { name: 'registry-1.docker.io', count: 9840 },
      { name: 'immich.internal', count: 6510 },
      { name: 'connectivitycheck.gstatic.com', count: 5280 },
    ],
    topBlockedDomains: [
      { name: 'doubleclick.net', count: 8420 },
      { name: 'app-measurement.com', count: 6190 },
      { name: 'graph.instagram.com', count: 4310 },
      { name: 'pagead2.googlesyndication.com', count: 2940 },
    ],
    topClients: [
      { name: homeSrv.tailscaleIp, count: 48200 },
      { name: cloudSrv.tailscaleIp, count: 39150 },
      { name: edgeSrv.tailscaleIp, count: 28410 },
    ],
    upstreamServers: ['https://dns.quad9.net/dns-query', 'https://cloudflare-dns.com/dns-query'],
    dnsQueriesSeries: [4200, 4650, 5100, 4800, 5400, 6100, 5900, 6400, 6800, 7200, 6900, 7450],
    blockedSeries: [890, 940, 1120, 1010, 1180, 1340, 1290, 1410, 1480, 1520, 1470, 1590],
    updatedAt: now,
  };

  const syncthing: SyncthingStatsSnapshot = {
    appId: 'syncthing',
    serverId: cloudSrv.id,
    nodeName: cloudSrv.name,
    url: cfg.integrations.syncthingUrl || `http://${cloudSrv.tailscaleIp}:8384`,
    status: 'ok',
    summary: '2/2 peers connected · 100% synced',
    myId: 'DEMO-SYNCTHING-CLOUD',
    version: 'v1.29.2',
    uptimeSec: 1249200,
    connectedDevices: 2,
    totalDevices: 2,
    overallCompletionPercent: 100,
    outOfSyncItems: 0,
    folders: [
      {
        id: 'edge-camera-roll',
        label: 'Camera Roll (Edge)',
        state: 'idle',
        completionPercent: 100,
        needItems: 0,
        globalFiles: 4218,
        localFiles: 4218,
        path: '/mnt/shared-storage/mobile-staging',
      },
      {
        id: 'immich-ingest',
        label: 'Immich External Library',
        state: 'idle',
        completionPercent: 100,
        needItems: 0,
        globalFiles: 14820,
        localFiles: 14820,
        path: '/mnt/shared-storage/immich-library',
      },
    ],
    devices: [
      {
        deviceId: 'EDGE-DEVICE-01',
        name: edgeSrv.name,
        connected: true,
        address: `${edgeSrv.tailscaleIp}:22000`,
        clientVersion: 'v1.29.2',
      },
      {
        deviceId: 'HOME-DEVICE-01',
        name: homeSrv.name,
        connected: true,
        address: `${homeSrv.tailscaleIp}:22000`,
        clientVersion: 'v1.29.2',
      },
    ],
    edgeSyncRunning: true,
    edgeSyncTarget: edgeSrv.name,
    updatedAt: now,
  };

  return {
    mode: 'demo',
    timestamp: now,
    hosts,
    containers,
    discoveredApps,
    appHealth,
    appInsights,
    adguard,
    syncthing,
    tailscalePeers: demoTailmesh.peers.map((p) => ({
      hostName: p.hostName,
      dnsName: p.dnsName,
      tailscaleIp: p.tailscaleIp,
      tailscaleIps: p.tailscaleIps,
      os: p.os,
      online: p.online,
      active: p.active,
      isSelf: p.connectionType === 'self',
      curAddr: p.curAddr,
      relay: p.relay,
      tags: p.tags,
      userLogin: p.userLogin,
      advertisedRoutes: p.advertisedRoutes,
      approvedRoutes: p.approvedRoutes,
      txBytes: p.txBytes,
      rxBytes: p.rxBytes,
    })),
  };
}

export function buildStaticDemoFiles(serverId: string, rawPath?: string): FileListResponse {
  const clean = !rawPath || rawPath === '~' ? '/home/admin' : rawPath;
  return {
    serverId,
    path: clean,
    parentPath: clean === '/' ? null : '/',
    homePath: '/home/admin',
    source: 'demo',
    entries: [
      {
        name: 'docker-compose.yml',
        path: `${clean === '/' ? '' : clean}/docker-compose.yml`,
        kind: 'file',
        isDir: false,
        size: 412,
        modifiedAt: new Date().toISOString(),
        permissions: '-rw-r--r--',
      },
      {
        name: '.env',
        path: `${clean === '/' ? '' : clean}/.env`,
        kind: 'file',
        isDir: false,
        size: 128,
        modifiedAt: new Date().toISOString(),
        permissions: '-rw-------',
      },
    ],
  };
}

export function buildStaticDemoFileContent(serverId: string, filePath: string): FileReadResponse {
  const isEnv = filePath.endsWith('.env');
  const content = isEnv
    ? 'DEMO_SECRET_TOKEN=example-placeholder-value\nADMIN_USER=admin\n'
    : 'services:\n  homelab:\n    image: ghcr.io/example/service:latest\n    restart: unless-stopped\n';
  return {
    serverId,
    path: filePath,
    name: filePath.split('/').pop() || 'file.txt',
    size: content.length,
    modifiedAt: new Date().toISOString(),
    mimeType: 'text/plain; charset=utf-8',
    isBinary: false,
    isImage: false,
    truncated: false,
    isSensitive: isEnv,
    content,
    source: 'demo',
  };
}

export function buildStaticDemoTailmeshSnapshot(cfg: SanitizedHomelabConfig): TailmeshSnapshot {
  const now = new Date().toISOString();
  const tailnetName = cfg.tailscale?.tailnetName || 'example.ts.net';
  const srvCloud = cfg.servers.find((s) => s.id === 'cloud-node') || cfg.servers[0];
  const srvHome = cfg.servers.find((s) => s.id === 'home-node') || cfg.servers[1];
  const srvEdge = cfg.servers.find((s) => s.id === 'edge-node') || cfg.servers[2];

  const peers: TailmeshPeer[] = [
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
      hostName: srvCloud?.name || 'edge-proxy-01',
      dnsName: `${srvCloud?.hostname || 'edge-proxy'}.${tailnetName}`,
      tailscaleIp: srvCloud?.tailscaleIp || '100.64.0.10',
      os: 'linux',
      role: srvCloud?.role || 'Edge Reverse Proxy',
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
      exposedPorts: ['80/443 Caddy', '3000 Dashboard'],
    },
    {
      id: srvHome?.id || 'home-node',
      nodeId: srvHome?.id || 'home-node',
      hostName: srvHome?.name || 'core-server-01',
      dnsName: `${srvHome?.hostname || 'lab-core'}.${tailnetName}`,
      tailscaleIp: srvHome?.tailscaleIp || '100.64.0.20',
      os: 'linux',
      role: srvHome?.role || 'Media & Compute Node',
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
      exposedPorts: ['443 Internal Web', '8096 Jellyfin', '9090 Prometheus'],
    },
    {
      id: srvEdge?.id || 'edge-node',
      nodeId: srvEdge?.id || 'edge-node',
      hostName: srvEdge?.name || 'backup-nas-01',
      dnsName: `${srvEdge?.hostname || 'nas-vault'}.${tailnetName}`,
      tailscaleIp: srvEdge?.tailscaleIp || '100.64.0.30',
      os: 'termux',
      role: srvEdge?.role || 'Encrypted Sync Target',
      connectionType: 'derp',
      relay: 'nyc',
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
      exposedPorts: ['8384 Syncthing'],
    },
    {
      id: 'phone-android',
      hostName: 'pixel-phone',
      dnsName: `pixel-phone.${tailnetName}`,
      tailscaleIp: '100.64.0.45',
      os: 'android',
      role: 'Personal Mobile Client',
      connectionType: 'offline',
      tags: [],
      userLogin: 'ops@example.com',
      expiryDisabled: false,
      keyExpiry: new Date(Date.now() + 140 * 86400_000).toISOString(),
      advertisedRoutes: [],
      approvedRoutes: [],
      online: false,
      active: false,
      txBytes: 12_400_000,
      rxBytes: 48_900_000,
      zone: 'admin',
    },
  ];

  const cloudId = peers[1].id;
  const homeId = peers[2].id;
  const edgeId = peers[3].id;
  const subnetId = `subnet:${homeId}:192.168.1.0/24`;

  const isolationChecks: TailmeshSnapshot['isolationChecks'] = [
    {
      id: 'demo-cloud-to-home-ssh-blocked',
      name: 'Edge -> Core SSH (:22)',
      fromNodeId: cloudId,
      targetHost: peers[2].tailscaleIp,
      port: 22,
      expect: 'blocked',
      status: 'pass',
      detail: 'TCP connect timed out after 3000ms (verified blocked)',
      checkedAt: now,
    },
    {
      id: 'demo-cloud-to-lan-blocked',
      name: 'Edge -> Core LAN (192.168.1.0/24)',
      fromNodeId: cloudId,
      targetHost: '192.168.1.1',
      port: 22,
      expect: 'blocked',
      status: 'pass',
      detail: 'TCP connect timed out after 3000ms (LAN subnet blocked)',
      checkedAt: now,
    },
    {
      id: 'demo-cloud-to-home-metrics-allowed',
      name: 'Edge -> Core Metrics (:9090)',
      fromNodeId: cloudId,
      targetHost: peers[2].tailscaleIp,
      port: 9090,
      expect: 'allowed',
      status: 'pass',
      detail: 'TCP handshake succeeded in 28.4ms',
      checkedAt: now,
    },
  ];

  const rules: TailmeshSnapshot['policySummary']['rules'] = [
    { index: 0, ruleType: 'acl', action: 'accept', src: ['autogroup:member'], dst: ['*:*'], ports: ['*'] },
    { index: 1, ruleType: 'acl', action: 'accept', src: ['tag:cloud'], dst: ['tag:homeserver:443,8080,9090,3100'], ports: ['443', '8080', '9090', '3100'] },
    { index: 2, ruleType: 'acl', action: 'accept', src: ['tag:edge'], dst: ['tag:cloud:443,8384'], ports: ['443', '8384'] },
    {
      index: 3,
      ruleType: 'grant',
      action: 'accept',
      src: ['tag:cloud'],
      dst: ['tag:homeserver'],
      ports: ['443', '8080', '9090', '3100'],
      grantApps: {
        'tailscale.com/cap/drive': [{ shares: ['media-ro'], access: 'ro' }],
      },
    },
    {
      index: 4,
      ruleType: 'grant',
      action: 'accept',
      src: ['tag:edge'],
      dst: ['tag:homeserver'],
      ports: ['22000'],
      srcPosture: ['posture:stableClient'],
    },
  ];

  const peerIds = peers.map((p) => p.id);
  const cells: TailmeshReachabilityCell[][] = peers.map((src) =>
    peers.map((dst) => {
      if (src.id === dst.id) {
        return { srcPeerId: src.id, dstPeerId: dst.id, access: 'self', ports: [], ruleTypes: [], matchingRules: [], isolationChecks: [] };
      }
      if (src.id === 'workstation') {
        return { srcPeerId: src.id, dstPeerId: dst.id, access: 'full', ports: ['*'], ruleTypes: ['acl'], matchingRules: [rules[0]], isolationChecks: [] };
      }
      if (src.id === cloudId && dst.id === homeId) {
        return {
          srcPeerId: src.id,
          dstPeerId: dst.id,
          access: 'scoped',
          ports: ['443', '8080', '9090', '3100'],
          ruleTypes: ['acl', 'grant'],
          matchingRules: [rules[1], rules[3]],
          isolationChecks,
        };
      }
      if (src.id === edgeId && dst.id === homeId) {
        return {
          srcPeerId: src.id,
          dstPeerId: dst.id,
          access: 'scoped',
          ports: ['22000'],
          ruleTypes: ['grant'],
          matchingRules: [rules[4]],
          isolationChecks: [],
          conditional: true,
          conditions: ['Requires device posture posture:stableClient'],
        };
      }
      if (src.id === edgeId && dst.id === cloudId) {
        return {
          srcPeerId: src.id,
          dstPeerId: dst.id,
          access: 'scoped',
          ports: ['443', '8384'],
          ruleTypes: ['acl'],
          matchingRules: [rules[2]],
          isolationChecks: [],
        };
      }
      return { srcPeerId: src.id, dstPeerId: dst.id, access: 'denied', ports: [], ruleTypes: [], matchingRules: [], isolationChecks: [] };
    }),
  );

  return {
    self: peers[0],
    peers,
    subnetZones: [
      {
        id: subnetId,
        cidr: '192.168.1.0/24',
        routerPeerId: homeId,
        routerNodeId: peers[2].nodeId,
        routerName: peers[2].hostName,
        approved: true,
        reachableFromPeers: ['workstation'],
      },
    ],
    edges: [
      { id: `p-ws-c`, sourcePeerId: 'workstation', targetPeerId: cloudId, kind: 'policy', connectionType: 'direct', ports: ['*'], ruleType: 'acl', fullAccess: true, allowed: true, latencyMs: 14.2, label: '*:*' },
      { id: `p-ws-h`, sourcePeerId: 'workstation', targetPeerId: homeId, kind: 'policy', connectionType: 'direct', ports: ['*'], ruleType: 'acl', fullAccess: true, allowed: true, latencyMs: 28.6, label: '*:*' },
      { id: `p-ws-e`, sourcePeerId: 'workstation', targetPeerId: edgeId, kind: 'policy', connectionType: 'derp', relay: 'nyc', ports: ['*'], ruleType: 'acl', fullAccess: true, allowed: true, latencyMs: 46.8, label: '*:*' },
      { id: `p-c-h`, sourcePeerId: cloudId, targetPeerId: homeId, kind: 'policy', connectionType: 'direct', ports: ['443', '8080', '9090', '3100'], ruleType: 'grant', fullAccess: false, allowed: true, latencyMs: 28.6, label: ':443, :8080, :9090, :3100' },
      { id: `p-e-c`, sourcePeerId: edgeId, targetPeerId: cloudId, kind: 'policy', connectionType: 'derp', relay: 'nyc', ports: ['443', '8384'], ruleType: 'acl', fullAccess: false, allowed: true, latencyMs: 46.8, label: ':443, :8384' },
      { id: `p-e-h`, sourcePeerId: edgeId, targetPeerId: homeId, kind: 'policy', connectionType: 'derp', relay: 'nyc', ports: ['22000'], ruleType: 'grant', fullAccess: false, allowed: true, conditional: true, latencyMs: 46.8, label: ':22000' },
      { id: `sub-h`, sourcePeerId: homeId, targetPeerId: subnetId, kind: 'subnet', connectionType: 'direct', ports: ['*'], allowed: true, label: 'Subnet 192.168.1.0/24' },
      { id: `iso-ssh`, sourcePeerId: cloudId, targetPeerId: homeId, kind: 'isolation-blocked', ports: ['22'], ruleType: 'isolation', allowed: false, isolationRuleId: 'demo-cloud-to-home-ssh-blocked', isolationStatus: 'pass', label: 'Blocked: :22' },
      { id: `iso-lan`, sourcePeerId: cloudId, targetPeerId: subnetId, kind: 'isolation-blocked', ports: ['22'], ruleType: 'isolation', allowed: false, isolationRuleId: 'demo-cloud-to-lan-blocked', isolationStatus: 'pass', label: 'Blocked: LAN (192.168.1.0/24)' },
    ],
    policySummary: {
      loaded: true,
      source: 'demo',
      groupsCount: 2,
      hostsCount: 2,
      tagOwnersCount: 3,
      aclsCount: 3,
      grantsCount: 2,
      sshCount: 2,
      testsCount: 2,
      tags: ['tag:cloud', 'tag:homeserver', 'tag:edge'],
      tagOwners: {
        'tag:cloud': ['autogroup:admin', 'group:admins'],
        'tag:homeserver': ['autogroup:admin'],
        'tag:edge': ['group:admins'],
      },
      groups: {
        'group:admins': ['ops@example.com'],
        'group:operators': ['ops@example.com', 'oncall@example.com'],
      },
      hosts: {
        'home-lan': '192.168.1.0/24',
        'nas-vault': '100.64.0.20',
      },
      rules,
      sshRules: [
        {
          index: 0,
          action: 'check',
          src: ['group:admins'],
          dst: ['tag:homeserver', 'tag:cloud'],
          users: ['autogroup:nonroot', 'root'],
          checkPeriod: '12h',
        },
        {
          index: 1,
          action: 'accept',
          src: ['autogroup:member'],
          dst: ['tag:edge'],
          users: ['autogroup:nonroot'],
        },
      ],
      autoApprovers: {
        routes: {
          '192.168.1.0/24': ['tag:homeserver'],
        },
        exitNode: ['tag:cloud', 'tag:homeserver'],
      },
      nodeAttrs: [
        { target: ['tag:cloud'], attr: ['funnel'] },
        { target: ['autogroup:member'], attr: ['taildrop'] },
      ],
      postures: {
        'posture:latestMac': ["node:os == 'macos'", "node:tsReleaseTrack == 'stable'"],
        'posture:stableClient': ["node:tsReleaseTrack == 'stable'"],
      },
      policyTests: [
        {
          index: 0,
          src: 'tag:cloud',
          accept: ['tag:homeserver:443', 'tag:homeserver:9090'],
          deny: ['tag:homeserver:22', 'home-lan:22'],
        },
        {
          index: 1,
          src: 'tag:edge',
          accept: ['tag:cloud:443', 'tag:cloud:8384'],
          deny: ['tag:homeserver:443', 'tag:homeserver:22'],
        },
      ],
      warnings: [],
    },
    reachabilityMatrix: { peerIds, cells },
    isolationChecks,
    collectedAt: now,
    source: 'demo',
    tailnetName,
    warnings: [],
  };
}

export function simulateStaticDemoPing(req: TailmeshPingRequest, cfg: SanitizedHomelabConfig): TailmeshPingResult {
  const snap = buildStaticDemoTailmeshSnapshot(cfg);
  const peer = snap.peers.find((p) => p.tailscaleIp === req.targetIp);
  const rtt = peer?.latencyMs ?? 19.2;
  const isDerp = peer?.connectionType === 'derp';
  return {
    targetIp: req.targetIp,
    fromNodeId: req.fromNodeId,
    reachable: true,
    connectionType: peer?.connectionType === 'self' ? 'local' : isDerp ? 'derp' : 'direct',
    latencyMs: rtt,
    endpoint: isDerp ? undefined : peer?.curAddr,
    relay: isDerp ? peer?.relay || 'nyc' : undefined,
    samples: [{ latencyMs: rtt, via: isDerp ? `DERP(${peer?.relay || 'nyc'})` : peer?.curAddr || 'direct' }],
    checkedAt: new Date().toISOString(),
  };
}

export function buildStaticDemoAuditLatest(
  cfg: SanitizedHomelabConfig,
  acks: Record<string, { reason: string; expiresAt?: string }> = {},
): AuditRunResult {
  const now = new Date().toISOString();
  const cloud = cfg.servers[0];
  const home = cfg.servers[1] || cloud;
  const edge = cfg.servers[2] || cloud;

  const baseFindings: AuditFinding[] = [
    {
      id: `${cloud.id}:public-exposure:closed-22`,
      nodeId: cloud.id,
      nodeLabel: cloud.name,
      category: 'public-exposure',
      layer: 'public-internet',
      severity: 'pass',
      title: 'Public port :22 unreachable (timeout)',
      summary: 'External TCP probe to 198.51.100.10:22 timed out after 3000ms as expected.',
      evidence: 'TCP connect to 198.51.100.10:22 timed out after 3000ms',
      checkedAt: now,
    },
    {
      id: `${cloud.id}:ssh:key-only`,
      nodeId: cloud.id,
      nodeLabel: cloud.name,
      category: 'ssh',
      layer: 'cloud-edge',
      severity: 'pass',
      title: 'SSH key-only authentication enforced',
      summary: 'PasswordAuthentication=no, KbdInteractiveAuthentication=no, PermitRootLogin=no.',
      evidence: 'passwordauthentication no\nkbdinteractiveauthentication no\npermitrootlogin no',
      checkedAt: now,
    },
    {
      id: `${cloud.id}:docker:wildcard-ports`,
      nodeId: cloud.id,
      nodeLabel: cloud.name,
      category: 'docker',
      layer: 'cloud-edge',
      severity: 'warn',
      title: 'Docker containers publishing wildcard ports (2)',
      summary: '2 container(s) bind 0.0.0.0/:: behind the upstream firewall perimeter.',
      evidence: 'immich-server: 0.0.0.0:2283->2283/tcp\nuptime-kuma: 0.0.0.0:3001->3001/tcp',
      remediation: {
        explanation: 'Bind published Docker ports explicitly to your overlay IP or 127.0.0.1 in Compose.',
        commands: [`ports:\n  - "${cloud.tailscaleIp}:2283:2283"`],
      },
      acceptedRisk: {
        reason: 'Upstream cloud firewall drops non-HTTP ingress before container host bridges',
        source: 'config',
      },
      checkedAt: now,
    },
    {
      id: 'demo:provider:tls-cert',
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Edge Firewall Policy',
      category: 'cloud',
      layer: 'cloud-edge',
      severity: 'info',
      title: 'TLS certificate auto-renewal active (68 days remaining)',
      summary: 'ACME TLS 1.3 leaf certificate valid with OCSP stapling enabled.',
      checkedAt: now,
    },
    {
      id: 'isolation:demo-cloud-to-lan-blocked',
      nodeId: cloud.id,
      nodeLabel: cloud.name,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified blocked: Edge -> Core LAN (192.168.1.0/24)',
      summary: `${cloud.name} -> 192.168.1.1:22 blocked as expected (timeout).`,
      checkedAt: now,
    },
    {
      id: 'isolation:demo-cloud-to-home-metrics-allowed',
      nodeId: cloud.id,
      nodeLabel: cloud.name,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'pass',
      title: 'Verified allowed: Edge -> Core Metrics (:9090)',
      summary: `${cloud.name} -> ${home.tailscaleIp}:9090 reachable as required.`,
      checkedAt: now,
    },
    {
      id: `${home.id}:firewall:active`,
      nodeId: home.id,
      nodeLabel: home.name,
      category: 'firewall',
      layer: 'home-lan',
      severity: 'pass',
      title: 'Host firewall active (default deny inbound)',
      summary: 'UFW active with default-deny inbound rules.',
      checkedAt: now,
    },
    {
      id: `${home.id}:firewall:ipv6-unfiltered`,
      nodeId: home.id,
      nodeLabel: home.name,
      category: 'firewall',
      layer: 'home-lan',
      severity: 'crit',
      title: 'UFW IPv6 filtering disabled (IPV6=no)',
      summary: 'Host holds a global IPv6 address while UFW IPv6 rules are disabled.',
      evidence: 'eth0 inet6 2001:db8:8001::20/128 scope global · /etc/default/ufw: IPV6=no',
      remediation: {
        explanation: 'Enable IPV6=yes in /etc/default/ufw and reload UFW so IPv6 ingress is filtered.',
        commands: ['sudo sed -i "s/^IPV6=no/IPV6=yes/" /etc/default/ufw && sudo ufw reload'],
      },
      drift: 'new',
      checkedAt: now,
    },
    {
      id: `${home.id}:docker:wildcard-ports`,
      nodeId: home.id,
      nodeLabel: home.name,
      category: 'docker',
      layer: 'home-lan',
      severity: 'warn',
      title: 'Docker containers publishing wildcard ports (1)',
      summary: '1 container(s) bind 0.0.0.0/:: (mitigated by private LAN NAT).',
      evidence: 'jellyfin: 0.0.0.0:8096->8096/tcp',
      remediation: {
        explanation: 'Bind Jellyfin explicitly to your overlay IP in Compose.',
        commands: [`ports:\n  - "${home.tailscaleIp}:8096:8096"`],
      },
      drift: 'persisting',
      checkedAt: now,
    },
    {
      id: `${edge.id}:ssh:key-only`,
      nodeId: edge.id,
      nodeLabel: edge.name,
      category: 'ssh',
      layer: 'home-lan',
      severity: 'pass',
      title: 'SSH key-only authentication enforced',
      summary: 'PasswordAuthentication=no and PermitRootLogin=no verified via sshd -T.',
      checkedAt: now,
    },
  ];

  const findings = sortAuditFindings(
    baseFindings.map((f) =>
      acks[f.id] && f.severity !== 'pass'
        ? { ...f, acceptedRisk: { reason: acks[f.id].reason, expiresAt: acks[f.id].expiresAt, source: 'ui' as const } }
        : f,
    ),
  );

  const counts: AuditRunCounts = {
    crit: findings.filter((f) => !f.acceptedRisk && f.severity === 'crit').length,
    warn: findings.filter((f) => !f.acceptedRisk && f.severity === 'warn').length,
    pass: findings.filter((f) => f.severity === 'pass').length,
    info: findings.filter((f) => !f.acceptedRisk && f.severity === 'info').length,
    accepted: findings.filter((f) => Boolean(f.acceptedRisk)).length,
    total: findings.length,
  };

  const layerIds: Array<{ id: AuditLayerStatus['id']; label: string; subtitle: string }> = [
    { id: 'public-internet', label: 'Public Internet', subtitle: 'External TCP ingress probes' },
    { id: 'cloud-edge', label: 'Cloud / Edge', subtitle: 'VCN, cloud host & edge hardening' },
    { id: 'tailnet-mesh', label: 'Tailnet Mesh', subtitle: 'WireGuard ACLs & isolation rules' },
    { id: 'home-lan', label: 'Home LAN & Hosts', subtitle: 'UFW, SSH, listeners & containers' },
  ];
  const layers: AuditLayerStatus[] = layerIds.map((m) => {
    const items = findings.filter((f) => f.layer === m.id);
    const critCount = items.filter((f) => !f.acceptedRisk && f.severity === 'crit').length;
    const warnCount = items.filter((f) => !f.acceptedRisk && f.severity === 'warn').length;
    const passCount = items.filter((f) => f.severity === 'pass').length;
    const acceptedCount = items.filter((f) => Boolean(f.acceptedRisk)).length;
    return {
      ...m,
      status: critCount > 0 ? 'exposed' : warnCount > 0 ? 'warning' : passCount > 0 || acceptedCount > 0 ? 'verified' : 'unknown',
      critCount,
      warnCount,
      passCount,
      acceptedCount,
    };
  });

  const nodeSummaries: AuditNodeSummary[] = cfg.servers.map((s) => {
    const nf = findings.filter((f) => f.nodeId === s.id);
    const categories: AuditNodeSummary['categories'] = {};
    for (const f of nf) {
      categories[f.category] = f.acceptedRisk ? 'pass' : f.severity;
    }
    return {
      nodeId: s.id,
      nodeLabel: s.name,
      role: s.role,
      reachable: true,
      counts: {
        crit: nf.filter((f) => !f.acceptedRisk && f.severity === 'crit').length,
        warn: nf.filter((f) => !f.acceptedRisk && f.severity === 'warn').length,
        pass: nf.filter((f) => f.severity === 'pass').length,
        info: nf.filter((f) => !f.acceptedRisk && f.severity === 'info').length,
        accepted: nf.filter((f) => Boolean(f.acceptedRisk)).length,
      },
      categories,
      checkedAt: now,
    };
  });

  return {
    runId: 'audit-demo-003',
    startedAt: now,
    finishedAt: now,
    durationMs: 920,
    mode: 'demo',
    counts,
    layers,
    nodeSummaries,
    findings,
    diff: {
      previousRunId: 'audit-demo-002',
      resolvedIds: ['home-node:docker:privileged-container'],
      newIds: [`${home.id}:firewall:ipv6-unfiltered`],
      resolvedTitles: [
        { id: 'home-node:docker:privileged-container', title: 'Privileged sandbox container retired and replaced with rootless worker', nodeLabel: home.name, severity: 'crit' },
      ],
      deltaCrit: counts.crit - 1,
      deltaWarn: counts.warn - 2,
      deltaPass: counts.pass - 5,
    },
  };
}

export function buildStaticDemoAuditHistory(cfg: SanitizedHomelabConfig): AuditHistoryEntry[] {
  const latest = buildStaticDemoAuditLatest(cfg);
  const t1 = new Date(Date.now() - 48 * 3600_000).toISOString();
  const t2 = new Date(Date.now() - 24 * 3600_000).toISOString();
  return [
    { runId: latest.runId, startedAt: latest.startedAt, finishedAt: latest.finishedAt, durationMs: latest.durationMs, mode: 'demo', counts: latest.counts, diff: latest.diff },
    { runId: 'audit-demo-002', startedAt: t2, finishedAt: t2, durationMs: 1120, mode: 'demo', counts: { crit: 1, warn: 2, pass: 5, info: 1, accepted: 1, total: 10 }, diff: { previousRunId: 'audit-demo-001', resolvedIds: ['cloud-node:tls:legacy-tls11'], newIds: [], deltaCrit: -1, deltaWarn: -1, deltaPass: 2 } },
    { runId: 'audit-demo-001', startedAt: t1, finishedAt: t1, durationMs: 1350, mode: 'demo', counts: { crit: 2, warn: 3, pass: 3, info: 1, accepted: 0, total: 9 }, diff: { resolvedIds: [], newIds: ['cloud-node:tls:legacy-tls11', 'home-node:docker:privileged-container'], deltaCrit: 2, deltaWarn: 3 } },
  ];
}

let nextStaticDemoAuditSeq = 4;

export function runStaticDemoAudit(
  cfg: SanitizedHomelabConfig,
  _req?: AuditRunRequest,
  acks: Record<string, { reason: string; expiresAt?: string }> = {},
): AuditRunResult {
  const base = buildStaticDemoAuditLatest(cfg, acks);
  const seq = nextStaticDemoAuditSeq++;
  const runId = `audit-demo-${String(seq).padStart(3, '0')}-${Date.now().toString(36)}`;
  return {
    ...base,
    runId,
    diff: base.diff
      ? {
          ...base.diff,
          previousRunId: 'audit-demo-003',
        }
      : undefined,
  };
}

export function buildStaticDemoDiagnosticsReport(
  cfg: SanitizedHomelabConfig,
  opt?: { category?: DiagnosticCategory; serverId?: string },
): DiagnosticsReport {
  const now = new Date().toISOString();
  const cloud = cfg.servers[0];
  const home = cfg.servers[1] || cloud;
  const edge = cfg.servers[2] || cloud;
  const allChecks: DiagnosticCheckResult[] = [
    {
      id: `dns-corpdns:${home.id}`,
      category: 'dns-tailscale',
      serverId: home.id,
      title: `${home.name}: Tailscale CorpDNS Flag`,
      status: 'pass',
      summary: 'CorpDNS: false (DNS loop safe)',
      command: 'tailscale debug prefs | grep CorpDNS',
      output: '"CorpDNS": false',
      latencyMs: 32,
      checkedAt: now,
    },
    {
      id: 'dns-resolve:magicdns',
      category: 'dns-tailscale',
      serverId: home.id,
      title: 'Tailscale MagicDNS (100.100.100.100)',
      status: 'pass',
      summary: 'Resolved via 100.100.100.100 in 4ms',
      latencyMs: 4,
      checkedAt: now,
    },
    {
      id: `adguard-ratelimit:${home.id}`,
      category: 'dns-tailscale',
      serverId: home.id,
      title: 'AdGuard Home Rate Limit & Protection',
      status: 'pass',
      summary: 'ratelimit: 0 (Docker NAT safe) · Protection active',
      checkedAt: now,
    },
    {
      id: `docker-oom:${cloud.id}`,
      category: 'docker-network',
      serverId: cloud.id,
      title: `${cloud.name}: OOMKilled & Restart Loops`,
      status: 'pass',
      summary: 'All inspected containers healthy · 0 OOMKilled · 0 restart loops',
      latencyMs: 38,
      checkedAt: now,
    },
    {
      id: `syncthing-sync:${cloud.id}`,
      category: 'syncthing-edge',
      serverId: cloud.id,
      title: 'Syncthing Completion & Peer Sync',
      status: 'pass',
      summary: '2/2 peers connected · 100% synced',
      checkedAt: now,
    },
    {
      id: `edge-archive:${edge.id}`,
      category: 'syncthing-edge',
      serverId: edge.id,
      title: `${edge.name}: Edge Battery & 30d Archive`,
      status: 'pass',
      summary: '69% (Not charging) · 29.3°C · 142 staged (486.4 MB)',
      checkedAt: now,
    },
    {
      id: `host-hc:${home.id}:home-healthcheck`,
      category: 'host-health',
      serverId: home.id,
      title: `${home.name}: Systemd Healthcheck Timer`,
      status: 'pass',
      summary: 'home-healthcheck.timer active · last run OK',
      checkedAt: now,
    },
  ];
  const checks = allChecks.filter(
    (c) =>
      (!opt?.category || c.category === opt.category) &&
      (!opt?.serverId || !c.serverId || c.serverId === opt.serverId),
  );

  return {
    runId: `diag-static-${Date.now()}`,
    mode: 'demo',
    readOnly: Boolean(cfg.readOnly),
    startedAt: now,
    finishedAt: now,
    counts: {
      pass: checks.filter((c) => c.status === 'pass').length,
      warn: checks.filter((c) => c.status === 'warn').length,
      fail: checks.filter((c) => c.status === 'fail').length,
      skipped: checks.filter((c) => c.status === 'skipped').length,
    },
    checks,
  };
}

export function buildStaticDemoJobsSnapshot(cfg: SanitizedHomelabConfig): JobsSnapshot {
  const now = Date.now();
  const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();
  const cloud = cfg.servers[0];
  const home = cfg.servers[1] || cloud;
  const jobs: ManagedJob[] = [];

  if (cloud) {
    jobs.push(
      {
        id: `${cloud.id}:systemd-timer:docker-autoupdate.timer`,
        serverId: cloud.id,
        serverName: cloud.name,
        name: 'docker-autoupdate',
        kind: 'systemd-timer',
        scope: 'system',
        schedule: '30 3 * * 0',
        command: '/usr/bin/python3 /usr/local/bin/docker-autoupdate.py',
        target: 'docker-autoupdate.timer',
        serviceUnit: 'docker-autoupdate.service',
        scriptPath: '/usr/local/bin/docker-autoupdate.py',
        enabled: true,
        status: 'active',
        isSystem: false,
        managedByUi: false,
        nextRunAt: iso(60 * 52),
        lastRunAt: iso(-60 * 116),
        lastResult: 'success',
        lastExitCode: 0,
        description: 'Weekly floating-tag Docker image updater',
      },
      {
        id: `${cloud.id}:cron:immich-mirror`,
        serverId: cloud.id,
        serverName: cloud.name,
        name: 'immich-nfs-mirror',
        kind: 'cron',
        scope: 'user',
        schedule: '15 3 * * *',
        command: 'rsync -az --delete /srv/immich/media/ backup:/data/immich-mirror/ >> /var/log/immich-sync.log 2>&1',
        target: 'immich-mirror',
        enabled: true,
        status: 'active',
        isSystem: false,
        managedByUi: true,
        lastRunAt: iso(-60 * 17),
        nextRunAt: iso(60 * 7),
        lastResult: 'success',
        lastExitCode: 0,
        logFile: '/var/log/immich-sync.log',
        description: 'Nightly rsync mirror to storage vault',
      },
      {
        id: `${cloud.id}:systemd-timer:db-snapshot.timer`,
        serverId: cloud.id,
        serverName: cloud.name,
        name: 'postgres-snapshot',
        kind: 'systemd-timer',
        scope: 'system',
        schedule: '0 2 * * *',
        command: '/usr/local/bin/pg-snapshot.sh',
        target: 'db-snapshot.timer',
        serviceUnit: 'db-snapshot.service',
        scriptPath: '/usr/local/bin/pg-snapshot.sh',
        enabled: true,
        status: 'running',
        isSystem: false,
        managedByUi: false,
        lastRunAt: iso(-2),
        nextRunAt: iso(60 * 24 - 2),
        description: 'Automated Postgres dump & checksum',
      },
      {
        id: `${cloud.id}:systemd-timer:apt-daily-upgrade.timer`,
        serverId: cloud.id,
        serverName: cloud.name,
        name: 'apt-daily-upgrade',
        kind: 'systemd-timer',
        scope: 'system',
        schedule: '0 6 * * *',
        command: '/usr/lib/apt/apt.systemd.daily install',
        target: 'apt-daily-upgrade.timer',
        serviceUnit: 'apt-daily-upgrade.service',
        enabled: true,
        status: 'active',
        isSystem: true,
        managedByUi: false,
        nextRunAt: iso(60 * 9),
        lastRunAt: iso(-60 * 15),
        lastResult: 'success',
        lastExitCode: 0,
        description: 'Daily unattended apt security upgrades',
      },
    );
  }

  if (home && home.id !== cloud?.id) {
    jobs.push(
      {
        id: `${home.id}:systemd-timer:home-healthcheck.timer`,
        serverId: home.id,
        serverName: home.name,
        name: 'home-healthcheck',
        kind: 'systemd-timer',
        scope: 'system',
        schedule: '*/5 * * * *',
        command: '/usr/local/bin/home-healthcheck.sh',
        target: 'home-healthcheck.timer',
        serviceUnit: 'home-healthcheck.service',
        scriptPath: '/usr/local/bin/home-healthcheck.sh',
        enabled: true,
        status: 'active',
        isSystem: false,
        managedByUi: false,
        nextRunAt: iso(3),
        lastRunAt: iso(-2),
        lastResult: 'success',
        lastExitCode: 0,
        description: 'Monitors DNS, media endpoints & SMART health',
      },
      {
        id: `${home.id}:cron:docker-autoupdate-home`,
        serverId: home.id,
        serverName: home.name,
        name: 'docker-autoupdate',
        kind: 'cron',
        scope: 'user',
        schedule: '0 4 * * 0',
        command: '/usr/bin/python3 ~/bin/docker-autoupdate.py --schedule-utc sun@04:00 >> ~/.local/state/docker-autoupdate/cron.log 2>&1',
        target: 'docker-autoupdate-home',
        enabled: true,
        status: 'active',
        isSystem: false,
        managedByUi: true,
        lastRunAt: iso(-60 * 115),
        nextRunAt: iso(60 * 53),
        lastResult: 'success',
        lastExitCode: 0,
        logFile: '/home/user/.local/state/docker-autoupdate/cron.log',
        description: 'Weekly floating-tag Docker image updater',
      },
      {
        id: `${home.id}:cron:backup-verify`,
        serverId: home.id,
        serverName: home.name,
        name: 'vault-verify',
        kind: 'cron',
        scope: 'user',
        schedule: '30 5 * * 3',
        command: '/usr/local/bin/verify-backups.sh',
        target: 'backup-verify',
        enabled: false,
        status: 'disabled',
        isSystem: false,
        managedByUi: true,
        lastRunAt: iso(-60 * 24 * 6),
        lastResult: 'success',
        lastExitCode: 0,
        description: 'Weekly snapshot scrub (currently paused)',
      },
      {
        id: `${home.id}:systemd-timer:fstrim.timer`,
        serverId: home.id,
        serverName: home.name,
        name: 'fstrim',
        kind: 'systemd-timer',
        scope: 'system',
        schedule: '0 1 * * 1',
        command: '/sbin/fstrim --listed-in /etc/fstab:/proc/self/mountinfo',
        target: 'fstrim.timer',
        serviceUnit: 'fstrim.service',
        enabled: true,
        status: 'active',
        isSystem: true,
        managedByUi: false,
        nextRunAt: iso(60 * 98),
        lastRunAt: iso(-60 * 70),
        lastResult: 'success',
        lastExitCode: 0,
        description: 'Discard unused SSD blocks weekly',
      },
    );
  }

  return {
    jobs,
    serverErrors: {},
    collectedAt: new Date().toISOString(),
    source: 'demo',
  };
}

export function buildStaticDemoJobLogs(jobId: string, target: string, kind: JobKind): JobLogsResponse {
  const now = new Date();
  const ts = (secAgo: number) => new Date(now.getTime() - secAgo * 1000).toISOString();
  return {
    jobId,
    source: 'demo',
    logTarget: kind === 'systemd-timer' ? target.replace(/\.timer$/, '.service') : `~/.local/state/house-tour-jobs/${target}.log`,
    lines: [
      `${ts(142)} [INFO]  Starting ${target} (${kind})`,
      `${ts(140)} [INFO]  Preflight passed · lock acquired`,
      `${ts(136)} [OK]    Mesh link direct · 12.8ms RTT`,
      `${ts(130)} [INFO]  Evaluated 16 containers · 7 stopped skipped · 2 pinned`,
      `${ts(124)} [OK]    Completed cleanly · 0 errors`,
      `${ts(123)} [DONE]  Exit code 0 (18.4s)`,
    ],
  };
}

export function buildStaticDemoJobScript(serverId: string, scriptPath: string, jobId = ''): JobScriptResponse {
  const isPython = /\.py$/i.test(scriptPath);
  const content = isPython
    ? [
        '#!/usr/bin/env python3',
        '"""Automated maintenance script (demo preview)."""',
        'import datetime',
        '',
        'print(f"[INFO] Running at {datetime.datetime.now(datetime.timezone.utc).isoformat()}")',
        'print("[OK] Done")',
        '',
      ].join('\n')
    : [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        '',
        'echo "[INFO] Starting job at $(date -u +%Y-%m-%dT%H:%M:%SZ)"',
        '# Add your commands below',
        'echo "[OK] Completed cleanly"',
        '',
      ].join('\n');
  return {
    jobId,
    serverId,
    path: scriptPath,
    content,
    writable: true,
    exists: true,
    language: isPython ? 'python' : 'bash',
    source: 'demo',
  };
}
