import path from 'node:path';
import { buildAutoDiscoveredApps } from '../shared/autoApps.js';
import { buildDemoTailmeshSnapshot } from './collectors/tailmesh/demo.js';
import type {
  AdGuardStatsSnapshot,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  DiagnosticCategory,
  DiagnosticsReport,
  DiskMountHealth,
  FileEntry,
  FileListResponse,
  FileReadResponse,
  HomelabConfig,
  HostAutoUpdateStatus,
  HostServiceCheck,
  HostTelemetry,
  JobKind,
  JobLogsResponse,
  JobScriptResponse,
  JobsSnapshot,
  ManagedJob,
  OverviewPayload,
  ServerConfig,
  SyncthingStatsSnapshot,
  TailscaleLivePeer,
} from '../shared/types.js';

interface DemoContainerTemplate {
  name: string;
  image: string;
  project?: string;
  ports: string[];
  cpu: number;
  memMb: number;
  health?: 'healthy' | 'none';
}

const KNOWN_IMAGE_MAP: Record<string, { image: string; project?: string; ports: string[]; cpu: number; memMb: number; health?: 'healthy' | 'none' }> = {
  caddy: { image: 'caddy:2-alpine', project: 'proxy', ports: ['80/tcp', '443/tcp'], cpu: 0.04, memMb: 22 },
  'immich-server': { image: 'ghcr.io/immich-app/immich-server:v1.124.2', project: 'immich', ports: ['2283/tcp'], cpu: 0.35, memMb: 840, health: 'healthy' },
  syncthing: { image: 'syncthing/syncthing:latest', project: 'sync', ports: ['8384/tcp', '22000/tcp'], cpu: 0.08, memMb: 67, health: 'healthy' },
  vaultwarden: { image: 'vaultwarden/server:latest', ports: ['8085/tcp'], cpu: 0.02, memMb: 64, health: 'healthy' },
  nextcloud: { image: 'nextcloud:30.0.4', project: 'nextcloud', ports: ['8080/tcp'], cpu: 0.14, memMb: 290 },
  n8n: { image: 'n8nio/n8n:1.76.0', project: 'automation', ports: ['5678/tcp'], cpu: 0.21, memMb: 420 },
  'uptime-kuma': { image: 'louislam/uptime-kuma:1', project: 'monitoring', ports: ['3001/tcp'], cpu: 0.48, memMb: 210, health: 'healthy' },
  dozzle: { image: 'amir20/dozzle:latest', project: 'monitoring', ports: ['8888/tcp'], cpu: 0.06, memMb: 68 },
  beszel: { image: 'henrygd/beszel:latest', project: 'monitoring', ports: ['8090/tcp'], cpu: 0.42, memMb: 48 },
  wud: { image: 'getwud/wud:latest', project: 'monitoring', ports: ['3002/tcp'], cpu: 0.16, memMb: 118, health: 'healthy' },
  ntfy: { image: 'binwiederhier/ntfy:latest', ports: ['8086/tcp'], cpu: 0.06, memMb: 54 },
  portainer: { image: 'portainer/portainer-ce:latest', ports: ['9443/tcp'], cpu: 0.04, memMb: 110 },
  jellyfin: { image: 'lscr.io/linuxserver/jellyfin:latest', project: 'media-stack', ports: ['8096/tcp'], cpu: 1.4, memMb: 283 },
  seerr: { image: 'ghcr.io/seerr-team/seerr:latest', project: 'media-stack', ports: ['5055/tcp'], cpu: 0.09, memMb: 153 },
  radarr: { image: 'lscr.io/linuxserver/radarr:latest', project: 'media-stack', ports: ['7878/tcp'], cpu: 0.12, memMb: 209 },
  sonarr: { image: 'lscr.io/linuxserver/sonarr:latest', project: 'media-stack', ports: ['8989/tcp'], cpu: 0.11, memMb: 156 },
  prowlarr: { image: 'lscr.io/linuxserver/prowlarr:latest', project: 'media-stack', ports: ['9696/tcp'], cpu: 0.09, memMb: 188 },
  qbittorrent: { image: 'lscr.io/linuxserver/qbittorrent:latest', project: 'media-stack', ports: ['8080/tcp', '6881/tcp'], cpu: 0.38, memMb: 84 },
};

function jitter(base: number, span: number, seed: number): number {
  const wave = Math.sin(Date.now() / 2200 + seed) * span;
  return Math.max(0.1, Number((base + wave).toFixed(2)));
}

function buildDemoContainersForServer(server: ServerConfig, config: HomelabConfig): DemoContainerTemplate[] {
  if (server.docker.mode === 'none') return [];

  const seen = new Set<string>();
  const list: DemoContainerTemplate[] = [];

  for (const app of config.apps) {
    if (app.serverId !== server.id || !app.containerName || seen.has(app.containerName)) continue;
    seen.add(app.containerName);
    const meta = KNOWN_IMAGE_MAP[app.containerName];
    list.push({
      name: app.containerName,
      image: meta?.image ?? `${app.id}:latest`,
      project: meta?.project ?? 'homelab',
      ports: meta?.ports ?? ['80/tcp'],
      cpu: meta?.cpu ?? 0.18,
      memMb: meta?.memMb ?? 128,
      health: meta?.health ?? 'healthy',
    });
  }

  for (const flow of config.flows) {
    for (const node of flow.nodes) {
      if (node.serverId !== server.id || !node.containerName || seen.has(node.containerName)) continue;
      seen.add(node.containerName);
      const meta = KNOWN_IMAGE_MAP[node.containerName];
      list.push({
        name: node.containerName,
        image: meta?.image ?? `${node.containerName}:latest`,
        project: meta?.project ?? 'homelab',
        ports: meta?.ports ?? [],
        cpu: meta?.cpu ?? 0.12,
        memMb: meta?.memMb ?? 96,
        health: meta?.health ?? 'healthy',
      });
    }
  }

  if (!seen.has('the-house-tour') && config.servers[0]?.id === server.id) {
    list.push({ name: 'the-house-tour', image: 'ghcr.io/demo-org/the-house-tour:latest', project: 'monitoring', ports: ['3000:3000/tcp'], cpu: 0.22, memMb: 54, health: 'healthy' });
  }
  if (!seen.has('beszel-agent')) {
    list.push({ name: 'beszel-agent', image: 'henrygd/beszel-agent:latest', project: 'monitoring', ports: [], cpu: 0.04, memMb: 18, health: 'healthy' });
  }
  const globallyConfiguredAdguard = config.apps.some(
    (a) => a.containerName?.toLowerCase() === 'adguardhome' || a.insightConfig?.type === 'adguard',
  );
  if (!globallyConfiguredAdguard && !seen.has('adguardhome') && config.servers[0]?.id === server.id) {
    list.push({ name: 'adguardhome', image: 'adguard/adguardhome:latest', project: 'network', ports: ['8083:80/tcp', '53/udp'], cpu: 0.14, memMb: 72, health: 'healthy' });
  }

  return list;
}

function buildDemoDisks(server: ServerConfig, config: HomelabConfig, idx: number): DiskMountHealth[] {
  if (server.metricsMode === 'ssh-termux') {
    const total = server.specs.diskGb ?? 128;
    const used = Math.round(total * 0.45);
    return [
      {
        filesystem: '/dev/fuse',
        mountpoint: '/data',
        fsType: 'fuse',
        usedGb: used,
        totalGb: total,
        usedPercent: Math.round((used / total) * 100),
        health: 'healthy',
      },
    ];
  }

  const rootTotal = server.specs.diskGb ?? (idx === 0 ? 200 : 914);
  const rootUsed = Math.max(12, Math.round(rootTotal * (idx === 0 ? 0.18 : 0.34)));
  const disks: DiskMountHealth[] = [
    {
      filesystem: idx === 0 ? '/dev/sda1' : '/dev/mapper/ubuntu--vg-ubuntu--lv',
      mountpoint: '/',
      fsType: 'ext4',
      usedGb: rootUsed,
      totalGb: rootTotal,
      usedPercent: Math.round((rootUsed / rootTotal) * 100),
      smartStatus: 'PASSED',
      health: 'healthy',
    },
  ];

  const peerStorageHost = config.servers.find(
    (s) => s.id !== server.id && s.metricsMode !== 'ssh-termux',
  );
  if (idx === 0 && peerStorageHost) {
    const nfsTotal = peerStorageHost.specs.diskGb ?? 914;
    const nfsUsed = Math.max(24, Math.round(nfsTotal * 0.28));
    disks.push({
      filesystem: `${peerStorageHost.tailscaleIp}:/srv/storage`,
      mountpoint: '/mnt/shared-storage',
      fsType: 'nfs4',
      usedGb: nfsUsed,
      totalGb: nfsTotal,
      usedPercent: Math.round((nfsUsed / nfsTotal) * 100),
      health: 'healthy',
      isNetworkMount: true,
    });
  }

  return disks;
}

function buildDemoInsight(appId: string, now: string, config: HomelabConfig): AppInsight {
  const linuxHosts = config.servers.filter((s) => s.metricsMode !== 'ssh-termux').length || config.servers.length;
  const totalContainers = Math.max(config.apps.length, 8);

  const map: Record<string, { summary: string; metrics: Array<{ label: string; value: string }> }> = {
    immich: {
      summary: '14,820 photos · 1,142 videos · 48.2 GB',
      metrics: [
        { label: 'Photos', value: '14,820' },
        { label: 'Videos', value: '1,142' },
        { label: 'Storage', value: '48.2 GB' },
      ],
    },
    'uptime-kuma': {
      summary: '18/18 monitors up · avg 14ms',
      metrics: [
        { label: 'Monitors Up', value: '18/18' },
        { label: 'Avg Ping', value: '14ms' },
        { label: '24h Uptime', value: '99.98%' },
      ],
    },
    jellyfin: {
      summary: '142 movies · 28 series · 1 active stream',
      metrics: [
        { label: 'Movies', value: '142' },
        { label: 'Series', value: '28' },
        { label: 'Streams', value: '1' },
      ],
    },
    qbittorrent: {
      summary: `↓ ${jitter(4.2, 1.4, 2)} MB/s · ↑ ${jitter(1.1, 0.4, 3)} MB/s`,
      metrics: [
        { label: 'DL Speed', value: `${jitter(4.2, 1.4, 2)} MB/s` },
        { label: 'UL Speed', value: `${jitter(1.1, 0.4, 3)} MB/s` },
        { label: 'Seeding', value: '19' },
      ],
    },
    radarr: {
      summary: '142/148 movies · 1 queued · 312 GB',
      metrics: [
        { label: 'Movies', value: '142/148' },
        { label: 'Queue', value: '1' },
        { label: 'Library', value: '312 GB' },
      ],
    },
    sonarr: {
      summary: '28 series · 1,084 episodes · 2 queued',
      metrics: [
        { label: 'Series', value: '28' },
        { label: 'Episodes', value: '1,084' },
        { label: 'Queue', value: '2' },
      ],
    },
    prowlarr: {
      summary: '11/12 indexers healthy',
      metrics: [{ label: 'Indexers', value: '11/12' }],
    },
    seerr: {
      summary: '2 pending · 49 available requests',
      metrics: [
        { label: 'Pending', value: '2' },
        { label: 'Available', value: '49' },
      ],
    },
    wud: {
      summary: `${totalContainers} watched · 2 image updates ready`,
      metrics: [
        { label: 'Watched', value: String(totalContainers) },
        { label: 'Updates', value: '2' },
      ],
    },
    beszel: {
      summary: `${linuxHosts}/${linuxHosts} servers reporting metrics`,
      metrics: [{ label: 'Systems', value: `${linuxHosts}/${linuxHosts}` }],
    },
    dozzle: {
      summary: `Streaming ${totalContainers} containers across ${linuxHosts} hosts`,
      metrics: [{ label: 'Streams', value: String(totalContainers) }],
    },
    syncthing: {
      summary: '3/3 peers connected · 100% synced',
      metrics: [
        { label: 'Peers', value: '3/3' },
        { label: 'Synced', value: '100%' },
        { label: 'Folders', value: '2' },
      ],
    },
    adguardhome: {
      summary: '148,920 queries · 21.4% blocked · 11.8ms',
      metrics: [
        { label: 'Queries', value: '148,920' },
        { label: 'Blocked', value: '21.4%' },
        { label: 'Latency', value: '11.8ms' },
        { label: 'Ratelimit', value: '0/s' },
      ],
    },
    nextcloud: {
      summary: 'Nextcloud 30.0.4 · Ready',
      metrics: [{ label: 'Version', value: '30.0.4' }],
    },
    vaultwarden: {
      summary: 'Vault encrypted & healthy',
      metrics: [{ label: 'Status', value: 'Healthy' }],
    },
    n8n: {
      summary: '6 active automations',
      metrics: [{ label: 'Workflows', value: '6' }],
    },
    ntfy: {
      summary: 'Push alert relay active',
      metrics: [{ label: 'Topics', value: '4' }],
    },
    portainer: {
      summary: `${linuxHosts} environments · 6 compose stacks`,
      metrics: [{ label: 'Stacks', value: '6' }],
    },
  };

  const entry = map[appId] || {
    summary: 'Service online & reachable',
    metrics: [{ label: 'Status', value: 'Ready' }],
  };

  return {
    appId,
    status: 'ok',
    summary: entry.summary,
    metrics: entry.metrics,
    updatedAt: now,
  };
}

export function buildDemoOverview(config: HomelabConfig): OverviewPayload {
  const now = new Date().toISOString();
  const hosts: Record<string, HostTelemetry> = {};
  const containers: ContainerInfo[] = [];
  const appHealth: Record<string, AppHealthStatus> = {};
  const appInsights: Record<string, AppInsight> = {};

  config.servers.forEach((server, idx) => {
    const templates = buildDemoContainersForServer(server, config);

    templates.forEach((tpl, cIdx) => {
      const hasUpdate = tpl.name === 'dozzle' || tpl.name === 'radarr' || tpl.name === 'immich-server';
      const tag = tpl.image.includes(':') ? tpl.image.split(':').pop() || 'latest' : 'latest';
      containers.push({
        id: `${server.id}-${tpl.name}`,
        name: tpl.name,
        serverId: server.id,
        image: tpl.image,
        imageUpdate: {
          status: hasUpdate ? 'update-available' : 'up-to-date',
          currentTag: tag,
          latestTag: hasUpdate && tag !== 'latest' ? 'v1.125.0' : undefined,
          source: 'demo',
          checkedAt: now,
        },
        state: 'running',
        status: 'Up 8 days' + (tpl.health === 'healthy' ? ' (healthy)' : ''),
        health: tpl.health ?? 'none',
        project: tpl.project,
        restartPolicy: 'unless-stopped',
        ports: tpl.ports,
        networks: [tpl.project ? `${tpl.project}_default` : 'bridge'],
        mounts: [],
        cpuPercent: jitter(tpl.cpu, tpl.cpu * 0.25 + 0.05, idx * 10 + cIdx),
        memoryUsedMb: Math.round(tpl.memMb + Math.sin(Date.now() / 6000 + cIdx) * 4),
        memoryLimitMb: Math.round(server.specs.memoryGb * 1024),
      });
    });

    const isMobile =
      server.platform === 'android' ||
      server.platform === 'edge-android' ||
      server.metricsMode === 'ssh-termux';
    const isHome = !isMobile && idx === 1;
    const baseCpu = isMobile ? 14 : isHome ? 18 : 9;
    const totalMem = server.specs.memoryGb || 8;
    const baseMem = Math.max(1.2, Number((totalMem * (idx === 0 ? 0.32 : 0.38)).toFixed(1)));
    const memUsed = Number(Math.min(totalMem - 0.3, jitter(baseMem, 0.35, idx)).toFixed(2));
    const disks = buildDemoDisks(server, config, idx);
    const primaryDisk = disks[0];
    const demoUptimes = ['up 1w 23h 45m', 'up 1w 4d 4h', 'up 12d 14h'];

    const jumpSource = server.ssh?.jumpHost;
    const connectionPath =
      server.metricsMode === 'local-linux'
        ? 'local'
        : jumpSource
          ? `jump:${jumpSource}`
          : 'direct';

    const healthChecks: HostServiceCheck[] = isMobile
      ? [
          {
            id: 'nord-status',
            name: 'Edge Archive Watchdog (:8099)',
            status: 'healthy',
            summary: '142 staged files · 486.4 MB',
            detail: 'Next cleanup: 3h 40m (oldest expires in 2d)',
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
            id: 'tailscale-edge',
            name: 'Tailscale Edge Mesh',
            status: 'healthy',
            summary: `Connected (${server.tailscaleIp})`,
            checkedAt: now,
          },
          {
            id: 'root-wakelock',
            name: 'Root & Wake-Lock Guard',
            status: 'healthy',
            summary: 'Magisk root active · wake-lock held',
            detail: 'Boot scripts: 90-beszel-agent.sh 95-tailscale-watchdog.sh',
            checkedAt: now,
          },
        ]
      : isHome
        ? [
            {
              id: 'home-healthcheck',
              name: 'Systemd Healthcheck Timer',
              status: 'healthy',
              summary: 'home-healthcheck.timer active · last run OK',
              detail: 'Last run: 4m ago',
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
              id: 'storage-smart',
              name: 'Storage & SMART Health',
              status: 'healthy',
              summary: `/ at ${primaryDisk?.usedPercent ?? 34}% (PASSED)`,
              checkedAt: now,
            },
            {
              id: 'docker-autoupdate',
              name: 'Weekly Docker Auto-Update',
              status: 'healthy',
              summary: 'Sundays 04:00 UTC · 14 checked · 1 updated · 1 pinned',
              detail: 'Updated: radarr',
              checkedAt: now,
            },
          ]
        : [
            {
              id: 'docker-daemon',
              name: 'Docker Engine',
              status: 'healthy',
              summary: `${templates.length}/${templates.length} running`,
              checkedAt: now,
            },
            {
              id: 'tailscale-corpdns',
              name: 'Tailscale MagicDNS Loop Guard',
              status: 'healthy',
              summary: 'CorpDNS: false (cloud relay clean)',
              checkedAt: now,
            },
            {
              id: 'docker-autoupdate',
              name: 'Weekly Docker Auto-Update',
              status: 'healthy',
              summary: 'Sundays 03:30 UTC · 18 checked · 1 updated · 5 pinned',
              detail: 'Updated: dozzle',
              checkedAt: now,
            },
          ];

    const autoUpdate: HostAutoUpdateStatus | undefined = isMobile
      ? undefined
      : isHome
        ? {
            host: server.hostname,
            schedule: 'Sundays 04:00 UTC',
            scheduler: 'cron',
            timerActive: true,
            lastRunAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString(),
            nextRunAt: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
            durationSec: 18.4,
            status: 'ok',
            checkedCount: templates.length,
            updatedCount: 1,
            upToDateCount: Math.max(0, templates.length - 2),
            skippedPinnedCount: 1,
            errorCount: 0,
            updated: [{ name: 'radarr', image: 'lscr.io/linuxserver/radarr:latest', kind: 'compose' }],
            pinned: [{ name: 'filedrop', image: 'noecl/filedrop:1.0.1' }],
            errors: [],
            prunedSpace: '412 MB',
            recentRuns: [
              {
                runAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString(),
                status: 'ok',
                updatedCount: 1,
                errorCount: 0,
                durationSec: 18.4,
                updatedNames: ['radarr'],
              },
              {
                runAt: new Date(Date.now() - 11 * 24 * 3600 * 1000).toISOString(),
                status: 'ok',
                updatedCount: 0,
                errorCount: 0,
                durationSec: 9.2,
                updatedNames: [],
              },
            ],
          }
        : {
            host: server.hostname,
            schedule: 'Sundays 03:30 UTC',
            scheduler: 'systemd',
            timerActive: true,
            lastRunAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString(),
            nextRunAt: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
            durationSec: 14.1,
            status: 'ok',
            checkedCount: templates.length,
            updatedCount: 1,
            upToDateCount: Math.max(0, templates.length - 6),
            skippedPinnedCount: 5,
            errorCount: 0,
            updated: [{ name: 'dozzle', image: 'amir20/dozzle:latest', kind: 'standalone' }],
            pinned: [
              { name: 'immich-server', image: 'ghcr.io/immich-app/immich-server:v4.0.0' },
              { name: 'n8n', image: 'n8nio/n8n:3.7.4' },
            ],
            errors: [],
            prunedSpace: '680 MB',
            recentRuns: [
              {
                runAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString(),
                status: 'ok',
                updatedCount: 1,
                errorCount: 0,
                durationSec: 14.1,
                updatedNames: ['dozzle'],
              },
            ],
          };

    hosts[server.id] = {
      serverId: server.id,
      online: true,
      source: 'demo',
      lastUpdated: now,
      lastSeen: now,
      connectionPath,
      uptime: demoUptimes[idx % demoUptimes.length],
      loadAvg: [jitter(0.32, 0.12, idx), 0.28, 0.24],
      cpuPercent: jitter(baseCpu, 4.5, idx),
      memoryUsedGb: memUsed,
      memoryTotalGb: totalMem,
      memoryPercent: Math.round((memUsed / totalMem) * 100),
      ...(idx === 1 ? { swapUsedGb: 0.65, swapTotalGb: 4 } : {}),
      diskUsedGb: primaryDisk?.usedGb,
      diskTotalGb: primaryDisk?.totalGb,
      diskPercent: primaryDisk?.usedPercent,
      disks,
      ...(isMobile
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
              tailscaleState: `Connected (${server.tailscaleIp})`,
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
          ? { batteryPercent: 100, batteryStatus: 'Full', temperatureC: 46.2 }
          : { temperatureC: 39.8 }),
      healthChecks,
      ...(autoUpdate ? { autoUpdate } : {}),
      containersRunning: templates.length,
      containersTotal: templates.length,
    };
  });

  config.apps.forEach((app, i) => {
    const isAclDockerFallback = app.id === 'jellyfin' || app.serverId === 'home-node';
    appHealth[app.id] = {
      appId: app.id,
      state: 'healthy',
      reachable: true,
      ...(isAclDockerFallback
        ? {
            probeSource: 'docker-fallback' as const,
            reason: 'via Docker · HTTP blocked by ACL',
          }
        : {
            statusCode: 200,
            latencyMs: 6 + ((i * 7) % 29),
            probeSource: 'http' as const,
            reason: 'HTTP 200',
          }),
      checkedAt: now,
    };
    appInsights[app.id] = buildDemoInsight(app.id, now, config);
  });

  const discoveredApps = buildAutoDiscoveredApps(config.apps, containers, config.servers, {
    selfPort: Number(process.env.PORT) || 3000,
  });

  discoveredApps.forEach((app, i) => {
    appHealth[app.id] = {
      appId: app.id,
      state: 'healthy',
      reachable: true,
      statusCode: 200,
      latencyMs: 9 + ((i * 5) % 19),
      probeSource: 'http',
      reason: 'HTTP 200 (auto-discovered)',
      checkedAt: now,
    };
  });

  const demoTailmesh = buildDemoTailmeshSnapshot(config);
  const tailscalePeers: TailscaleLivePeer[] = demoTailmesh.peers.map((p) => ({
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
  }));

  const demoAdguard = buildDemoAdGuardSnapshot(config, now);
  const demoSyncthing = buildDemoSyncthingSnapshot(config, now);
  if (demoAdguard && appInsights[demoAdguard.appId]) {
    appInsights[demoAdguard.appId] = {
      appId: demoAdguard.appId,
      status: 'ok',
      summary: demoAdguard.summary,
      metrics: [
        { label: 'Queries', value: (demoAdguard.totalQueries ?? 0).toLocaleString() },
        { label: 'Blocked', value: `${demoAdguard.blockedPercent ?? 0}%` },
        { label: 'Latency', value: `${demoAdguard.avgProcessingMs ?? 0}ms` },
      ],
      updatedAt: now,
    };
  }

  return {
    mode: 'demo',
    timestamp: now,
    hosts,
    containers,
    discoveredApps,
    appHealth,
    appInsights,
    adguard: demoAdguard,
    syncthing: demoSyncthing,
    tailscalePeers,
  };
}

export function buildDemoAdGuardSnapshot(
  config: HomelabConfig,
  now = new Date().toISOString(),
): AdGuardStatsSnapshot {
  const homeSrv = config.servers[1] || config.servers[0];
  const matchedApp = config.apps.find(
    (a) => a.insightConfig?.type === 'adguard' || /adguard/i.test(`${a.id} ${a.name}`),
  );
  return {
    appId: matchedApp?.id || `auto-${homeSrv?.id || 'home-node'}-adguardhome`,
    serverId: matchedApp?.serverId || homeSrv?.id || 'home-node',
    url: matchedApp?.url || `http://${homeSrv?.tailscaleIp || '100.64.0.20'}:8083`,
    status: 'ok',
    summary: '148,920 queries · 21.4% blocked · 11.8ms avg',
    protectionEnabled: true,
    running: true,
    version: 'v0.107.56',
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
      { name: 'time.apple.com', count: 4120 },
    ],
    topBlockedDomains: [
      { name: 'doubleclick.net', count: 8420 },
      { name: 'app-measurement.com', count: 6190 },
      { name: 'graph.instagram.com', count: 4310 },
      { name: 'metrics.icloud.com', count: 3880 },
      { name: 'pagead2.googlesyndication.com', count: 2940 },
    ],
    topClients: [
      { name: homeSrv?.tailscaleIp || '100.64.0.20', count: 48200 },
      { name: config.servers[0]?.tailscaleIp || '100.64.0.10', count: 39150 },
      { name: config.servers[2]?.tailscaleIp || '100.64.0.30', count: 28410 },
      { name: '192.168.1.1', count: 19320 },
    ],
    upstreamServers: ['https://dns.quad9.net/dns-query', 'https://cloudflare-dns.com/dns-query'],
    dnsQueriesSeries: [4200, 4650, 5100, 4800, 5400, 6100, 5900, 6400, 6800, 7200, 6900, 7450],
    blockedSeries: [890, 940, 1120, 1010, 1180, 1340, 1290, 1410, 1480, 1520, 1470, 1590],
    updatedAt: now,
  };
}

export function buildDemoSyncthingSnapshot(
  config: HomelabConfig,
  now = new Date().toISOString(),
): SyncthingStatsSnapshot {
  const cloudSrv = config.servers[0];
  const homeSrv = config.servers[1];
  const edgeSrv = config.servers.find(
    (s) => s.platform === 'android' || s.platform === 'edge-android' || s.metricsMode === 'ssh-termux',
  );
  const matchedApp = config.apps.find(
    (a) => a.insightConfig?.type === 'syncthing' || /syncthing/i.test(`${a.id} ${a.name}`),
  );
  return {
    appId: matchedApp?.id || 'syncthing',
    serverId: matchedApp?.serverId || cloudSrv?.id || 'cloud-node',
    nodeName: cloudSrv?.name || 'Cloud Server',
    url: matchedApp?.url || `http://${cloudSrv?.tailscaleIp || '100.64.0.10'}:8384`,
    status: 'ok',
    summary: '3/3 peers connected · 100% synced',
    myId: 'DEMO123-SYNCTHING-CLOUD-NODE',
    version: 'v1.29.2',
    uptimeSec: 1249200,
    connectedDevices: 2,
    totalDevices: 2,
    overallCompletionPercent: 100,
    outOfSyncItems: 0,
    folders: [
      {
        id: 'nord-camera-roll',
        label: 'Camera Roll (Edge)',
        state: 'idle',
        completionPercent: 100,
        needItems: 0,
        needBytes: 0,
        globalFiles: 4218,
        localFiles: 4218,
        path: '/mnt/shared-storage/mobile-staging',
      },
      {
        id: 'immich-ingest',
        label: 'Immich External Import',
        state: 'idle',
        completionPercent: 100,
        needItems: 0,
        needBytes: 0,
        globalFiles: 14820,
        localFiles: 14820,
        path: '/mnt/shared-storage/immich-library',
      },
    ],
    devices: [
      {
        deviceId: 'NORD-EDGE-01',
        name: edgeSrv?.name || 'Edge Phone',
        connected: true,
        address: `${edgeSrv?.tailscaleIp || '100.64.0.30'}:22000`,
        clientVersion: 'v1.29.2',
      },
      {
        deviceId: 'HOME-NAS-01',
        name: homeSrv?.name || 'Home Server',
        connected: true,
        address: `${homeSrv?.tailscaleIp || '100.64.0.20'}:22000`,
        clientVersion: 'v1.29.2',
      },
    ],
    edgeSyncRunning: true,
    edgeSyncTarget: edgeSrv?.name || 'Edge Phone',
    updatedAt: now,
  };
}

export function buildDemoDiagnosticsReport(
  config: HomelabConfig,
  opt?: { category?: DiagnosticCategory; serverId?: string },
): DiagnosticsReport {
  const now = new Date().toISOString();
  const cloud = config.servers[0];
  const home = config.servers[1] || cloud;
  const edge =
    config.servers.find(
      (s) => s.platform === 'android' || s.platform === 'edge-android' || s.metricsMode === 'ssh-termux',
    ) || config.servers[2];

  const allChecks: DiagnosticsReport['checks'] = [
    {
      id: `dns-corpdns:${home.id}`,
      category: 'dns-tailscale',
      serverId: home.id,
      title: `${home.name}: Tailscale CorpDNS Flag`,
      status: 'pass',
      summary: 'CorpDNS: false (DNS loop safe)',
      command: 'tailscale debug prefs | grep CorpDNS',
      output: '"CorpDNS": false',
      latencyMs: 38,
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
      id: 'dns-resolve:adguard-dns',
      category: 'dns-tailscale',
      serverId: home.id,
      title: `AdGuard Home DNS (${home.tailscaleIp}:53)`,
      status: 'pass',
      summary: `Resolved via ${home.tailscaleIp} in 11ms`,
      latencyMs: 11,
      checkedAt: now,
    },
    {
      id: 'dns-resolve:public-failover',
      category: 'dns-tailscale',
      title: 'Public Failover DNS (94.140.14.14)',
      status: 'pass',
      summary: 'Resolved via 94.140.14.14 in 18ms',
      latencyMs: 18,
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
      summary: '9 containers inspected · 0 OOMKilled · 0 restart loops',
      latencyMs: 42,
      checkedAt: now,
    },
    {
      id: `disk-pressure:${home.id}`,
      category: 'docker-network',
      serverId: home.id,
      title: `${home.name}: Disk Pressure (>85% Guard)`,
      status: 'pass',
      summary: 'All mounts healthy · peak / at 34%',
      checkedAt: now,
    },
    {
      id: `port-conflicts:${home.id}`,
      category: 'docker-network',
      serverId: home.id,
      title: `${home.name}: Published Port Conflicts`,
      status: 'pass',
      summary: 'No conflicting published container ports',
      checkedAt: now,
    },
    {
      id: `syncthing-sync:${cloud.id}`,
      category: 'syncthing-edge',
      serverId: cloud.id,
      title: 'Syncthing Completion & Peer Sync',
      status: 'pass',
      summary: '2/2 peers connected · 100% synced (0 pending)',
      checkedAt: now,
    },
    ...(edge
      ? [
          {
            id: `edge-thermal:${edge.id}`,
            category: 'syncthing-edge' as const,
            serverId: edge.id,
            title: `${edge.name}: Battery & Thermal Guard`,
            status: 'pass' as const,
            summary: '69% (Not charging) · 29.3°C · 3923mV',
            checkedAt: now,
          },
          {
            id: `edge-archive:${edge.id}`,
            category: 'syncthing-edge' as const,
            serverId: edge.id,
            title: `${edge.name}: Edge Storage & 30d Archive`,
            status: 'pass' as const,
            summary: '142 staged (486.4 MB) · /data 45% used · cleanup in 2d',
            checkedAt: now,
          },
        ]
      : []),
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
    runId: `diag-demo-${Date.now()}`,
    mode: 'demo',
    readOnly: false,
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

export function buildDemoLogs(container: string, serverId: string): string[] {
  const ts = () => new Date().toISOString();
  return [
    `${ts()} INFO  [${serverId}/${container}] starting health supervisor loop`,
    `${ts()} INFO  [${serverId}/${container}] tailscale mesh peer check OK (RTT 14.2ms)`,
    `${ts()} INFO  [${serverId}/${container}] HTTP listener ready; serving metrics & API`,
    `${ts()} DEBUG [${serverId}/${container}] background worker heartbeat completed in 4ms`,
  ];
}

export function handleDemoShellCommand(
  server: ServerConfig,
  rawLine: string,
  config?: HomelabConfig,
): string {
  const cmd = rawLine.trim();
  if (!cmd) return '';
  if (cmd === 'help') {
    return [
      'Available preview commands (Demo Mode):',
      '  uname -a   uptime   free -h   df -h   docker ps   tailscale status   clear',
    ].join('\r\n');
  }
  if (cmd === 'uname -a') {
    return `Linux ${server.hostname} 6.8.0-homelab ${server.arch} GNU/Linux (${server.os})`;
  }
  if (cmd === 'uptime') {
    return ` 21:58:12 up 11 days,  4:48,  1 user,  load average: 0.24, 0.29, 0.27`;
  }
  if (cmd === 'free -h') {
    return `               total        used        free      shared  buff/cache   available\r\nMem:           ${server.specs.memoryGb}Gi       2.8Gi       1.2Gi       154Mi       5.1Gi       ${(server.specs.memoryGb - 2.8).toFixed(1)}Gi`;
  }
  if (cmd === 'df -h') {
    return `Filesystem      Size  Used Avail Use% Mounted on\r\n/dev/sda1       ${server.specs.diskGb ?? 128}G   48G  ${(server.specs.diskGb ?? 128) - 48}G  24% /`;
  }
  if (cmd === 'docker ps') {
    if (server.docker.mode === 'none') return 'zsh: command not found: docker';
    const list = config ? buildDemoContainersForServer(server, config) : [];
    return ['NAMES\tSTATUS\tIMAGE', ...list.slice(0, 8).map((c) => `${c.name}\tUp 8 days\t${c.image}`)].join('\r\n');
  }
  if (cmd === 'tailscale status') {
    return `${server.tailscaleIp}  ${server.hostname}  active; direct mesh`;
  }
  if (cmd === 'clear') return '\x1bc';
  return `[demo-shell] executed: ${cmd}\r\n(Tip: switch to live mode with SSH keys mounted for real ${server.name} shell)`;
}

function buildDemoTree(config: HomelabConfig, server: ServerConfig): {
  homePath: string;
  files: Record<string, string>;
} {
  const user = server.ssh?.username || 'homelab';
  const isTermux = server.metricsMode === 'ssh-termux';
  const homePath = isTermux ? '/data/data/com.termux/files/home' : `/home/${user}`;
  const serverApps = config.apps.filter((a) => a.serverId === server.id);

  const composeServices = serverApps
    .filter((a) => a.containerName)
    .slice(0, 6)
    .map(
      (a) =>
        `  ${a.containerName}:\n    image: ${KNOWN_IMAGE_MAP[a.containerName!]?.image || `${a.id}:latest`}\n    restart: unless-stopped`,
    )
    .join('\n');

  const files: Record<string, string> = {
    '/etc/os-release': `PRETTY_NAME="${server.os}"\nNAME="${server.os.split(' ')[0]}"\nARCH="${server.arch}"\n`,
    '/etc/hosts': `127.0.0.1 localhost\n${server.tailscaleIp} ${server.hostname} ${server.name}\n`,
    '/var/log/syslog': [
      `2026-12-03T18:00:01Z ${server.hostname} systemd[1]: Started Tailscale node agent (${server.tailscaleIp}).`,
      `2026-12-03T18:05:12Z ${server.hostname} healthd[412]: CPU load nominal · ${server.specs.cores} cores online`,
      `2026-12-03T18:10:00Z ${server.hostname} backup[891]: Snapshot sync verified cleanly`,
    ].join('\n'),
    [`${homePath}/.bashrc`]: `# ${server.name} shell profile\nexport EDITOR=vim\nalias ll='ls -la'\n`,
    [`${homePath}/.env`]: `# Sample environment file\nDEMO_API_TOKEN=example-redacted-token\n`,
    [`${homePath}/README.md`]: `# ${server.name}\n\n- Role: ${server.role}\n- Hostname: ${server.hostname}\n- Tailscale IP: ${server.tailscaleIp}\n- OS: ${server.os} (${server.arch})\n`,
  };

  if (server.docker.mode !== 'none') {
    files[`${homePath}/stacks/docker-compose.yml`] = composeServices
      ? `services:\n${composeServices}\n`
      : `services:\n  watchtower:\n    image: containrrr/watchtower:latest\n    restart: unless-stopped\n`;
    files['/srv/docker/Caddyfile'] = serverApps
      .slice(0, 4)
      .map((a) => `# ${a.name}\nhttp://${server.tailscaleIp} {\n  reverse_proxy ${a.containerName || 'localhost'}:80\n}`)
      .join('\n\n') || ':80 {\n  respond "OK"\n}\n';
  }

  if (isTermux) {
    files['/data/storage/backups/sync-status.json'] = JSON.stringify(
      {
        node: server.name,
        tailscaleIp: server.tailscaleIp,
        lastSync: '2026-12-03T18:12:00Z',
        status: 'healthy',
      },
      null,
      2,
    );
  } else {
    files['/mnt/shared-storage/README.txt'] = `Shared NFS4 vault mounted across mesh nodes.\nPrimary host: ${server.hostname} (${server.tailscaleIp})\n`;
  }

  return { homePath, files };
}

export function buildDemoFileList(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath?: string,
): FileListResponse {
  const { homePath, files } = buildDemoTree(config, server);
  const vPath = !rawPath || rawPath.trim() === '' || rawPath.trim() === '~'
    ? homePath
    : path.posix.resolve('/', rawPath.trim());

  const now = new Date().toISOString();
  const dirSet = new Set<string>();
  const entryMap = new Map<string, FileEntry>();

  const allPaths = Object.keys(files);
  const existsAsDir = vPath === '/' || allPaths.some((fp) => fp.startsWith(`${vPath}/`));
  if (!existsAsDir) {
    throw new Error(`Directory not found: ${vPath}`);
  }

  for (const fp of allPaths) {
    if (vPath !== '/' && !fp.startsWith(`${vPath}/`)) continue;
    const rel = vPath === '/' ? fp.slice(1) : fp.slice(vPath.length + 1);
    if (!rel) continue;
    const slashIdx = rel.indexOf('/');
    if (slashIdx === -1) {
      entryMap.set(rel, {
        name: rel,
        path: path.posix.join(vPath, rel),
        kind: 'file',
        isDir: false,
        size: Buffer.byteLength(files[fp], 'utf8'),
        modifiedAt: now,
        permissions: '-rw-r--r--',
      });
    } else {
      const childDir = rel.slice(0, slashIdx);
      if (!dirSet.has(childDir)) {
        dirSet.add(childDir);
        entryMap.set(childDir, {
          name: childDir,
          path: path.posix.join(vPath, childDir),
          kind: 'dir',
          isDir: true,
          size: 4096,
          modifiedAt: now,
          permissions: 'drwxr-xr-x',
        });
      }
    }
  }

  const entries = [...entryMap.values()].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    serverId: server.id,
    path: vPath,
    parentPath: vPath === '/' ? null : path.posix.dirname(vPath),
    homePath,
    entries,
    source: 'demo',
  };
}

export function buildDemoFileRead(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath: string,
): FileReadResponse {
  const { files } = buildDemoTree(config, server);
  const vPath = path.posix.resolve('/', (rawPath || '').trim() || '/');
  const content = files[vPath];
  if (content === undefined) {
    throw new Error(`File not found: ${vPath}`);
  }
  const name = path.posix.basename(vPath);
  return {
    serverId: server.id,
    path: vPath,
    name,
    size: Buffer.byteLength(content, 'utf8'),
    modifiedAt: new Date().toISOString(),
    mimeType: name.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    isBinary: false,
    isImage: false,
    truncated: false,
    content,
    source: 'demo',
  };
}

export function buildDemoRawFile(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath: string,
): { name: string; mimeType: string; data: Buffer } {
  const read = buildDemoFileRead(config, server, rawPath);
  return {
    name: read.name,
    mimeType: read.mimeType,
    data: Buffer.from(read.content || '', 'utf8'),
  };
}

export function buildDemoJobsSnapshot(config: HomelabConfig): JobsSnapshot {
  const now = Date.now();
  const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();
  const cloud = config.servers.find((s) => s.metricsMode === 'local-linux') || config.servers[0];
  const home = config.servers.find((s) => s.id !== cloud?.id && s.metricsMode === 'ssh-linux') || config.servers[1] || cloud;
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
        schedule: 'Sun *-*-* 03:30:00 UTC',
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
        description: 'Weekly Docker image auto-update (floating tags)',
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
        description: 'Nightly encrypted rsync mirror to storage vault',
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
        description: 'Nightly Postgres dump & integrity verification',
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
        description: 'Checks DNS, endpoints, and container health',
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
        id: `${home.id}:cron:keepalive`,
        serverId: home.id,
        serverName: home.name,
        name: 'edge-keepalive',
        kind: 'cron',
        scope: 'user',
        schedule: '0 9 */4 * *',
        command: '/bin/bash -lc "$HOME/keepalive.sh" >> $HOME/keepalive.log 2>&1',
        target: 'keepalive',
        enabled: true,
        status: 'active',
        isSystem: false,
        managedByUi: false,
        lastRunAt: iso(-60 * 58),
        nextRunAt: iso(60 * 38),
        lastResult: 'success',
        lastExitCode: 0,
        description: 'Lightweight mesh heartbeat ping',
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

export function buildDemoJobLogs(jobId: string, target: string, kind: JobKind): JobLogsResponse {
  const now = new Date();
  const ts = (secAgo: number) => new Date(now.getTime() - secAgo * 1000).toISOString();
  return {
    jobId,
    source: 'demo',
    logTarget: kind === 'systemd-timer' ? target.replace(/\.timer$/, '.service') : `~/.local/state/house-tour-jobs/${target}.log`,
    lines: [
      `${ts(128)} [INFO]  Starting job ${target} (${kind})`,
      `${ts(126)} [INFO]  Checking preflight locks and environment…`,
      `${ts(121)} [OK]    Host reachability verified (mesh direct, 14.2ms)`,
      `${ts(118)} [INFO]  Scanning 16 targets · 7 stopped (skipped cleanly) · 2 pinned`,
      `${ts(112)} [OK]    No errors encountered · reclaimed 0 B`,
      `${ts(111)} [DONE]  Finished in 17.2s (exit code 0)`,
    ],
  };
}

export function buildDemoJobScript(serverId: string, scriptPath: string, jobId = ''): JobScriptResponse {
  const isPython = /\.py$/i.test(scriptPath);
  const content = isPython
    ? [
        '#!/usr/bin/env python3',
        '"""Automated maintenance script (demo preview)."""',
        'import datetime',
        'import json',
        '',
        'def main() -> None:',
        '    print(json.dumps({"ts": datetime.datetime.now(datetime.timezone.utc).isoformat(), "status": "ok"}))',
        '',
        'if __name__ == "__main__":',
        '    main()',
        '',
      ].join('\n')
    : [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        '',
        'echo "[INFO] Starting job at $(date -u +%Y-%m-%dT%H:%M:%SZ)"',
        '# Add your maintenance commands below',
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
