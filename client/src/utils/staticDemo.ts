import { buildAutoDiscoveredApps } from '../../../shared/autoApps';
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  FileListResponse,
  FileReadResponse,
  HostTelemetry,
  OverviewPayload,
  SanitizedHomelabConfig,
  SanitizedServerConfig,
} from '../../../shared/types';

export const STATIC_DEMO_CONFIG: SanitizedHomelabConfig = {
  demoMode: true,
  readOnly: false,
  authMode: 'none',
  terminalPinRequired: false,
  configuredSecretKeys: [],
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
  },
  servers: [
    {
      id: 'cloud-node',
      name: 'cloud-arm-01',
      hostname: 'cloud-control',
      role: 'Cloud Control & Photos',
      mascot: 'cloud-chan',
      accent: 'sky',
      os: 'Ubuntu 22.04 LTS',
      arch: 'aarch64',
      tailscaleIp: '100.64.0.10',
      specs: { cores: 4, cpuModel: 'Neoverse-N1', memoryGb: 12, diskGb: 200 },
      metricsMode: 'local-linux',
      mounts: ['/', '/mnt/shared-storage'],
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
      name: 'home-node-01',
      hostname: 'home-vault',
      role: 'Media Stack & Storage Vault',
      mascot: 'home-kun',
      accent: 'peach',
      os: 'Ubuntu 24.04 LTS',
      arch: 'x86_64',
      tailscaleIp: '100.64.0.20',
      lanIp: '192.0.2.20',
      specs: { cores: 4, cpuModel: 'x86_64 Quad-Core', memoryGb: 16, diskGb: 1000 },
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
      name: 'edge-node-01',
      hostname: 'mobile-edge',
      role: 'Edge Backup Client',
      mascot: 'pocket-bot',
      accent: 'mint',
      os: 'Android (Termux)',
      arch: 'aarch64',
      tailscaleIp: '100.64.0.30',
      specs: { cores: 8, cpuModel: 'ARMv8', memoryGb: 8, diskGb: 128 },
      metricsMode: 'ssh-termux',
      sshEnabled: true,
      sshUsername: 'edge',
      sshTarget: 'edge@100.64.0.30:8022',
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
      { id: 'cloud-node', name: 'cloud-arm-01', tailscaleIp: '100.64.0.10', os: 'linux', role: 'Cloud Control' },
      { id: 'home-node', name: 'home-node-01', tailscaleIp: '100.64.0.20', os: 'linux', role: 'Storage Vault' },
      { id: 'edge-node', name: 'edge-node-01', tailscaleIp: '100.64.0.30', os: 'android', role: 'Mobile Edge' },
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

    hosts[srv.id] = {
      serverId: srv.id,
      online: true,
      source: 'demo',
      lastUpdated: now,
      uptime: idx === 0 ? 'up 1w 4d' : idx === 1 ? 'up 2w 1d' : 'up 9h 14m',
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
          filesystem: '/dev/sda1',
          mountpoint: '/',
          fsType: 'ext4',
          usedGb: diskUsed,
          totalGb: diskTotal,
          usedPercent: Math.round((diskUsed / diskTotal) * 100),
          smartStatus: 'PASSED',
          health: 'healthy',
        },
      ],
      ...(srv.metricsMode === 'ssh-termux'
        ? { batteryPercent: 86, batteryStatus: 'CHARGING', temperatureC: 33.4 }
        : idx === 1
          ? { batteryPercent: 100, batteryStatus: 'Full', swapUsedGb: 0.65, swapTotalGb: 4, temperatureC: 45.8 }
          : { temperatureC: 39.4 }),
      containersRunning: srv.dockerEnabled ? 2 : 0,
      containersTotal: srv.dockerEnabled ? 2 : 0,
    };

    if (srv.dockerEnabled) {
      cfg.apps
        .filter((a: AppConfig) => a.serverId === srv.id && a.containerName)
        .forEach((a: AppConfig, cIdx: number) => {
          containers.push({
            id: `${srv.id}-${a.containerName}`,
            name: a.containerName!,
            serverId: srv.id,
            image: `ghcr.io/example/${a.id}:latest`,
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
  if (cfg.servers[0]?.dockerEnabled) {
    containers.push(
      {
        id: `${cfg.servers[0].id}-the-house-tour`,
        name: 'the-house-tour',
        serverId: cfg.servers[0].id,
        image: 'ghcr.io/demo-org/the-house-tour:latest',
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
      },
      {
        id: `${cfg.servers[0].id}-adguardhome`,
        name: 'adguardhome',
        serverId: cfg.servers[0].id,
        image: 'adguard/adguardhome:latest',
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
      },
    );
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
    appHealth[a.id] = {
      appId: a.id,
      state: degraded ? 'degraded' : 'healthy',
      reachable: true,
      statusCode: 200,
      latencyMs: 9 + idx * 5,
      reason: degraded ? 'Awaiting telemetry response' : 'HTTP 200',
      checkedAt: now,
    };
    appInsights[a.id] = {
      appId: a.id,
      status: degraded ? 'degraded' : 'ok',
      summary: degraded ? 'Waiting for Beszel API auth' : '14,820 photos · 1,142 videos',
      metrics: degraded
        ? []
        : [
            { label: 'Status', value: 'Online' },
            { label: 'Ping', value: `${9 + idx * 5}ms` },
          ],
      updatedAt: now,
    };
  });

  return {
    mode: 'demo',
    timestamp: now,
    hosts,
    containers,
    discoveredApps,
    appHealth,
    appInsights,
    tailscalePeers: cfg.servers.map((s) => ({
      hostName: s.name,
      dnsName: `${s.name}.example.ts.net`,
      tailscaleIp: s.tailscaleIp,
      os: s.os,
      online: true,
      curAddr: '192.0.2.10:41641',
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
