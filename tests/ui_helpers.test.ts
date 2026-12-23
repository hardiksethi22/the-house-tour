import { describe, expect, it } from 'vitest';
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostTelemetry,
  SanitizedServerConfig,
} from '../shared/types.js';
import { ALLOWED_SECRET_KEYS } from '../server/secrets.js';
import { resolveAppAttentionBadge } from '../client/src/components/AppsAndInsights.js';
import { resolveContainerNetworkMode } from '../client/src/components/ContainerDetailDrawer.js';
import { WORKSPACE_NAV_GROUPS, WORKSPACE_NAV_ITEMS } from '../client/src/components/LeftNavRail.js';
import { buildClusterAttentionItems } from '../client/src/components/OverviewInsights.js';
import {
  formatAutoUpdateUtc,
  formatConnectionPathLabel,
  getAutoUpdateBadge,
  getMediaStackStates,
  getServiceHealthPresentation,
  isAppInKilledMediaStack,
  isInsightAuthAttention,
  isKilledMediaStackContainer,
} from '../client/src/utils/health.js';
import {
  buildStaticDemoAuditLatest,
  buildStaticDemoDiagnosticsReport,
  buildStaticDemoOverview,
  STATIC_DEMO_CONFIG,
} from '../client/src/utils/staticDemo.js';
import {
  INTEGRATION_SECRET_GROUPS,
  getIntegrationSecretMeta,
  getSecretKeyForInsightType,
  orderIntegrationGroupsForConfig,
} from '../client/src/utils/integrations.js';

describe('UI Navigation & Container Inspector Helpers', () => {
  it('groups WORKSPACE_NAV_ITEMS into 3 semantic sections covering all 9 workspace views', () => {
    expect(WORKSPACE_NAV_GROUPS.map((g) => g.label)).toEqual([
      'Monitor',
      'Network & Posture',
      'Infrastructure',
    ]);
    expect(WORKSPACE_NAV_GROUPS[0].items.map((i) => i.id)).toEqual(['overview', 'apps', 'flows']);
    expect(WORKSPACE_NAV_GROUPS[1].items.map((i) => i.id)).toEqual(['tailmesh', 'audit']);
    expect(WORKSPACE_NAV_GROUPS[2].items.map((i) => i.id)).toEqual([
      'servers',
      'jobs',
      'files',
      'terminals',
    ]);

    const ids = WORKSPACE_NAV_ITEMS.map((i) => i.id);
    expect(ids).toHaveLength(9);
    expect(new Set(ids).size).toBe(9);
  });

  it('resolveContainerNetworkMode treats HostConfig.NetworkMode accurately and guards restart policy literals', () => {
    expect(resolveContainerNetworkMode({ restartPolicy: 'host', networks: ['host'] })).toBe('host');
    expect(resolveContainerNetworkMode({ restartPolicy: 'bridge', networks: ['bridge'] })).toBe(
      'bridge',
    );
    expect(
      resolveContainerNetworkMode({ restartPolicy: 'homelab_default', networks: ['homelab_default'] }),
    ).toBe('homelab_default');
    expect(
      resolveContainerNetworkMode({ restartPolicy: undefined, networks: ['proxy', 'internal'] }),
    ).toBe('proxy, internal');
    expect(
      resolveContainerNetworkMode({ restartPolicy: 'unless-stopped', networks: ['homelab_default'] }),
    ).toBe('homelab_default');
    expect(resolveContainerNetworkMode({ restartPolicy: undefined, networks: [] })).toBe('default');
  });
});

describe('Integration Secrets Metadata Helpers', () => {
  it('maps every backend ALLOWED_SECRET_KEYS entry to a human label and service group without duplicates', () => {
    const mappedKeys = INTEGRATION_SECRET_GROUPS.flatMap((group) =>
      group.fields.map((field) => field.key),
    );

    expect(mappedKeys).toHaveLength(ALLOWED_SECRET_KEYS.length);
    expect(new Set(mappedKeys)).toEqual(new Set(ALLOWED_SECRET_KEYS));

    for (const key of ALLOWED_SECRET_KEYS) {
      const meta = getIntegrationSecretMeta(key);
      expect(meta).not.toBeNull();
      expect(meta?.field.key).toBe(key);
      expect(meta?.field.label.trim().length).toBeGreaterThan(0);
      expect(meta?.group.name.trim().length).toBeGreaterThan(0);
      expect(meta?.primaryKey).toBe(meta?.group.fields[0].key);
    }
  });

  it('resolves insightConfig.type and tailscale lookups and returns null/undefined for unmapped types', () => {
    expect(getSecretKeyForInsightType('immich')).toBe('IMMICH_API_KEY');
    expect(getSecretKeyForInsightType('jellyfin')).toBe('JELLYFIN_API_KEY');
    expect(getSecretKeyForInsightType('radarr')).toBe('RADARR_API_KEY');
    expect(getSecretKeyForInsightType('sonarr')).toBe('SONARR_API_KEY');
    expect(getSecretKeyForInsightType('prowlarr')).toBe('PROWLARR_API_KEY');
    expect(getSecretKeyForInsightType('seerr')).toBe('SEERR_API_KEY');
    expect(getSecretKeyForInsightType('beszel')).toBe('BESZEL_EMAIL');
    expect(getSecretKeyForInsightType('qbittorrent')).toBe('QBIT_USERNAME');
    expect(getSecretKeyForInsightType('uptime-kuma')).toBe('UPTIME_KUMA_SLUG');
    expect(getSecretKeyForInsightType('wud')).toBe('WUD_USERNAME');
    expect(getSecretKeyForInsightType('tailscale')).toBe('TAILSCALE_API_KEY');
    expect(getSecretKeyForInsightType('adguard')).toBe('ADGUARD_USERNAME');
    expect(getSecretKeyForInsightType('syncthing')).toBe('SYNCTHING_API_KEY');

    const beszelMeta = getIntegrationSecretMeta('beszel');
    expect(beszelMeta?.group.id).toBe('beszel');
    expect(beszelMeta?.group.fields.map((f) => f.key)).toEqual([
      'BESZEL_EMAIL',
      'BESZEL_PASSWORD',
    ]);

    const beszelPassMeta = getIntegrationSecretMeta('BESZEL_PASSWORD');
    expect(beszelPassMeta?.group.id).toBe('beszel');
    expect(beszelPassMeta?.field.key).toBe('BESZEL_PASSWORD');
    expect(beszelPassMeta?.primaryKey).toBe('BESZEL_EMAIL');

    for (const unmapped of ['nextcloud', 'vaultwarden', 'n8n', 'dozzle', '', 'unknown']) {
      expect(getIntegrationSecretMeta(unmapped)).toBeNull();
      expect(getSecretKeyForInsightType(unmapped)).toBeUndefined();
    }
    expect(getSecretKeyForInsightType(undefined)).toBeUndefined();
  });

  it('orders configured stack services first while preserving all integration groups', () => {
    const stackApps: AppConfig[] = [
      {
        id: 'immich',
        name: 'Immich',
        description: 'Photos',
        category: 'photos',
        serverId: 'cloud',
        url: 'http://100.64.0.10:2283',
        icon: 'camera',
        accent: 'peach',
        insightConfig: { type: 'immich' },
      },
      {
        id: 'jellyfin',
        name: 'Jellyfin',
        description: 'Media',
        category: 'media',
        serverId: 'home',
        url: 'http://100.64.0.20:8096',
        icon: 'tv',
        accent: 'lavender',
        insightConfig: { type: 'jellyfin' },
      },
    ];
    const ordered = orderIntegrationGroupsForConfig({
      apps: stackApps,
      integrations: {
        wudUrl: 'http://100.64.0.10:3002',
      },
      tailscale: {
        tailnetName: 'example.ts.net',
        peers: [],
        routes: [],
      },
    });

    expect(ordered).toHaveLength(INTEGRATION_SECRET_GROUPS.length);
    const activeIds = ordered.filter((entry) => entry.activeInStack).map((entry) => entry.group.id);
    const inactiveIds = ordered
      .filter((entry) => !entry.activeInStack)
      .map((entry) => entry.group.id);

    expect(activeIds).toEqual(['immich', 'jellyfin', 'wud', 'tailscale']);
    expect(ordered.slice(0, activeIds.length).map((e) => e.group.id)).toEqual(activeIds);
    expect(inactiveIds).not.toContain('immich');
    expect(inactiveIds).not.toContain('wud');
    expect(inactiveIds).not.toContain('tailscale');
  });
});

describe('Service Health Presentation & Cluster Attention Triage', () => {
  const sampleApp: AppConfig = {
    id: 'radarr',
    name: 'Radarr',
    description: 'Automated movie collection',
    category: 'media',
    serverId: 'home-node',
    containerName: 'radarr',
    url: 'http://100.64.0.20:7878',
    icon: 'film',
    accent: 'amber',
    insightConfig: { type: 'radarr' },
  };

  const sampleContainer: ContainerInfo = {
    id: 'home-node-radarr',
    name: 'radarr',
    serverId: 'home-node',
    image: 'lscr.io/linuxserver/radarr:latest',
    state: 'running',
    status: 'Up 8 days (healthy)',
    health: 'healthy',
    ports: ['7878/tcp'],
    networks: ['media_default'],
    mounts: [],
    cpuPercent: 0.4,
    memoryUsedMb: 209,
    memoryLimitMb: 4096,
  };

  it('returns calm non-timeout summary for docker-fallback while preserving reason for detail drawer', () => {
    const now = '2026-12-10T18:00:00.000Z';
    const dockerFallbackHealth: AppHealthStatus = {
      appId: 'radarr',
      state: 'healthy',
      reachable: true,
      probeSource: 'docker-fallback',
      reason: 'via Docker · HTTP blocked by ACL',
      checkedAt: now,
    };
    const timeoutInsight: AppInsight = {
      appId: 'radarr',
      status: 'degraded',
      summary: 'Awaiting telemetry (Timeout (1.9s))',
      metrics: [
        { label: 'CPU', value: '0.4%' },
        { label: 'RAM', value: '209 MiB' },
      ],
      updatedAt: now,
    };

    const pres = getServiceHealthPresentation(
      sampleApp,
      dockerFallbackHealth,
      timeoutInsight,
      sampleContainer,
      true,
    );

    expect(pres.state).toBe('healthy');
    expect(pres.label).toBe('Healthy');
    expect(pres.reason).toBe('via Docker · HTTP blocked by ACL');
    expect(pres.summary).toBe('Automated movie collection');
    expect(pres.summary).not.toContain('Timeout');
    expect(pres.summary).not.toContain('Awaiting telemetry');

    const minimalDockerFallback = getServiceHealthPresentation(
      { ...sampleApp, description: '' },
      {
        appId: 'radarr',
        reachable: true,
        probeSource: 'docker-fallback',
        checkedAt: now,
      } as AppHealthStatus,
      timeoutInsight,
      sampleContainer,
      true,
    );
    expect(minimalDockerFallback.state).toBe('healthy');
    expect(minimalDockerFallback.summary).toBe('Up 8 days (healthy)');
    expect(minimalDockerFallback.summary).not.toContain('Timeout');
    expect(minimalDockerFallback.reason).not.toContain('Timeout');

    const basicNoKey = getServiceHealthPresentation(
      sampleApp,
      {
        appId: 'radarr',
        state: 'basic',
        reachable: true,
        statusCode: 200,
        reason: 'Set RADARR_API_KEY in .env for inner telemetry',
        checkedAt: now,
      },
      {
        appId: 'radarr',
        status: 'auth-needed',
        summary: 'Set RADARR_API_KEY in .env for inner telemetry',
        metrics: [],
        updatedAt: now,
      },
      sampleContainer,
      true,
    );
    expect(basicNoKey.state).toBe('basic');
    expect(basicNoKey.summary).toBe('Automated movie collection');
    expect(basicNoKey.summary).not.toContain('.env');
    expect(basicNoKey.reason).toContain('RADARR_API_KEY');

    const okMetrics = getServiceHealthPresentation(
      sampleApp,
      {
        appId: 'radarr',
        state: 'healthy',
        reachable: true,
        statusCode: 200,
        checkedAt: now,
      },
      {
        appId: 'radarr',
        status: 'ok',
        summary: '142/148 movies · 1 queued',
        metrics: [
          { label: 'Movies', value: '142/148' },
          { label: 'Queue', value: '1' },
        ],
        updatedAt: now,
      },
    );
    expect(okMetrics.summary).toBe('142/148 movies · 1 queue');
  });

  it('buildClusterAttentionItems returns empty when healthy and aggregates triage items in priority order', () => {
    const servers: SanitizedServerConfig[] = [
      {
        id: 'cloud',
        name: 'edge-proxy-01',
        hostname: 'edge-proxy',
        role: 'Edge',
        mascot: 'cloud-chan',
        accent: 'sky',
        os: 'Ubuntu 24.04',
        arch: 'x86_64',
        tailscaleIp: '100.64.0.10',
        specs: { cores: 4, cpuModel: 'EPYC', memoryGb: 8 },
        metricsMode: 'local-linux',
        sshEnabled: true,
        dockerEnabled: true,
        dockerMode: 'socket',
      },
      {
        id: 'home',
        name: 'core-server-01',
        hostname: 'lab-core',
        role: 'Media',
        mascot: 'home-kun',
        accent: 'peach',
        os: 'Debian 12',
        arch: 'x86_64',
        tailscaleIp: '100.64.0.20',
        specs: { cores: 8, cpuModel: 'Core i5', memoryGb: 32 },
        metricsMode: 'ssh-linux',
        sshEnabled: true,
        dockerEnabled: true,
        dockerMode: 'tcp',
      },
    ];

    const healthyHosts: Record<string, HostTelemetry> = {
      cloud: {
        serverId: 'cloud',
        online: true,
        source: 'live',
        lastUpdated: '2026-12-10T18:00:00Z',
        uptime: 'up 5d',
        cpuPercent: 12,
        memoryUsedGb: 3,
        memoryTotalGb: 8,
        memoryPercent: 38,
        disks: [
          {
            filesystem: '/dev/sda1',
            mountpoint: '/',
            usedGb: 30,
            totalGb: 100,
            usedPercent: 30,
            health: 'healthy',
          },
        ],
        containersRunning: 1,
        containersTotal: 1,
      },
      home: {
        serverId: 'home',
        online: true,
        source: 'live',
        lastUpdated: '2026-12-10T18:00:00Z',
        uptime: 'up 10d',
        cpuPercent: 20,
        memoryUsedGb: 10,
        memoryTotalGb: 32,
        memoryPercent: 31,
        disks: [
          {
            filesystem: '/dev/nvme0n1',
            mountpoint: '/',
            usedGb: 200,
            totalGb: 1000,
            usedPercent: 20,
            health: 'healthy',
          },
        ],
        containersRunning: 1,
        containersTotal: 1,
      },
    };

    const healthyContainers: ContainerInfo[] = [
      {
        ...sampleContainer,
        serverId: 'cloud',
        imageUpdate: {
          status: 'up-to-date',
          currentTag: 'latest',
          source: 'registry',
          checkedAt: '2026-12-10T18:00:00Z',
        },
      },
    ];

    const healthyApps: AppConfig[] = [
      sampleApp,
      {
        ...sampleApp,
        id: 'beszel',
        name: 'Beszel',
        serverId: 'cloud',
        insightConfig: { type: 'beszel' },
      },
    ];

    const healthyAppHealth: Record<string, AppHealthStatus> = {
      radarr: {
        appId: 'radarr',
        state: 'healthy',
        reachable: true,
        checkedAt: '2026-12-10T18:00:00Z',
      },
      beszel: {
        appId: 'beszel',
        state: 'basic',
        reachable: true,
        checkedAt: '2026-12-10T18:00:00Z',
      },
    };

    expect(
      buildClusterAttentionItems({
        servers,
        hosts: healthyHosts,
        containers: healthyContainers,
        apps: healthyApps,
        appHealth: healthyAppHealth,
        auditCriticalCount: 0,
        auditWarningCount: 0,
      }),
    ).toEqual([]);

    const warningsOnly = buildClusterAttentionItems({
      servers,
      hosts: healthyHosts,
      containers: healthyContainers,
      apps: healthyApps,
      appHealth: healthyAppHealth,
      auditWarningCount: 2,
    });
    expect(warningsOnly).toEqual([
      expect.objectContaining({ kind: 'audit-warnings', tone: 'warning', count: 2, label: '2 audit warnings', target: 'audit' }),
    ]);

    const items = buildClusterAttentionItems({
      servers,
      hosts: {
        cloud: {
          ...healthyHosts.cloud,
          online: false,
        },
        home: {
          ...healthyHosts.home,
          disks: [
            {
              filesystem: '/dev/nvme0n1',
              mountpoint: '/',
              usedGb: 920,
              totalGb: 1000,
              usedPercent: 92,
              health: 'warning',
            },
          ],
        },
      },
      containers: [
        {
          ...sampleContainer,
          serverId: 'home',
          imageUpdate: {
            status: 'update-available',
            currentTag: '5.10.0',
            latestTag: '5.11.0',
            source: 'registry',
            checkedAt: '2026-12-10T18:00:00Z',
          },
        },
      ],
      apps: healthyApps,
      appHealth: {
        radarr: {
          appId: 'radarr',
          state: 'unreachable',
          reachable: false,
          checkedAt: '2026-12-10T18:00:00Z',
        },
        beszel: {
          appId: 'beszel',
          state: 'degraded',
          reachable: true,
          checkedAt: '2026-12-10T18:00:00Z',
        },
      },
      auditCriticalCount: 2,
      redactHostName: (id) => `node-${id}`,
    });

    expect(items.map((item) => item.kind)).toEqual([
      'offline-hosts',
      'down-apps',
      'audit-critical',
      'disk-warnings',
      'degraded-apps',
      'container-updates',
    ]);
    expect(items[0]).toMatchObject({
      kind: 'offline-hosts',
      tone: 'critical',
      count: 1,
      target: 'servers',
      serverId: 'cloud',
      label: 'node-cloud offline',
    });
    expect(items[1]).toMatchObject({
      kind: 'down-apps',
      tone: 'critical',
      count: 1,
      target: 'services-drawer',
    });
    expect(items[2]).toMatchObject({
      kind: 'audit-critical',
      tone: 'critical',
      count: 2,
      target: 'audit',
      label: '2 critical audit findings',
    });
    expect(items[3]).toMatchObject({
      kind: 'disk-warnings',
      tone: 'warning',
      count: 1,
      target: 'servers',
      serverId: 'home',
      label: 'Storage warning (node-home)',
    });
    expect(items[4]).toMatchObject({
      kind: 'degraded-apps',
      tone: 'warning',
      count: 1,
      target: 'services-drawer',
    });
    expect(items[5]).toMatchObject({
      kind: 'container-updates',
      tone: 'warning',
      count: 1,
      target: 'updates',
      label: '1 container update ready',
    });
  });

  it('isInsightAuthAttention gates API key CTA strictly on auth-needed or auth error summaries', () => {
    const now = '2026-12-10T18:00:00.000Z';
    expect(isInsightAuthAttention(undefined)).toBe(false);
    expect(isInsightAuthAttention({ appId: 'immich', status: 'ok', summary: '100 photos', metrics: [], updatedAt: now })).toBe(false);
    expect(isInsightAuthAttention({ appId: 'radarr', status: 'degraded', summary: 'Awaiting telemetry (Timeout (1.9s))', metrics: [], updatedAt: now })).toBe(false);
    expect(isInsightAuthAttention({ appId: 'immich', status: 'auth-needed', summary: 'Set IMMICH_API_KEY in .env', metrics: [], updatedAt: now })).toBe(true);
    expect(isInsightAuthAttention({ appId: 'beszel', status: 'degraded', summary: 'Waiting for Beszel API auth', metrics: [], updatedAt: now })).toBe(true);
    expect(isInsightAuthAttention({ appId: 'wud', status: 'degraded', summary: 'WUD auth error (HTTP 401)', metrics: [], updatedAt: now })).toBe(true);
    expect(isInsightAuthAttention({ appId: 'qbit', status: 'degraded', summary: 'qBittorrent auth error (invalid credentials)', metrics: [], updatedAt: now })).toBe(true);
    expect(getSecretKeyForInsightType('nextcloud')).toBeUndefined();
    expect(getSecretKeyForInsightType('beszel')).toBe('BESZEL_EMAIL');
  });

  it('staticDemo fixtures surface pending container updates and critical audit findings for Cluster Attention', () => {
    const overview = buildStaticDemoOverview(STATIC_DEMO_CONFIG);
    const auditLatest = buildStaticDemoAuditLatest(STATIC_DEMO_CONFIG);
    const items = buildClusterAttentionItems({
      servers: STATIC_DEMO_CONFIG.servers,
      hosts: overview.hosts,
      containers: overview.containers,
      apps: [...STATIC_DEMO_CONFIG.apps, ...(overview.discoveredApps || [])],
      appHealth: overview.appHealth,
      auditCriticalCount: auditLatest.counts.crit,
    });

    expect(
      overview.containers.filter((c) => c.imageUpdate?.status === 'update-available').length,
    ).toBeGreaterThanOrEqual(1);
    expect(auditLatest.counts.crit).toBeGreaterThanOrEqual(1);
    expect(items.some((i) => i.kind === 'audit-critical')).toBe(true);
    expect(items.some((i) => i.kind === 'degraded-apps')).toBe(true);
    expect(items.some((i) => i.kind === 'container-updates')).toBe(true);
  });

  it('resolveAppAttentionBadge prioritizes unreachable/offline outages ahead of image updates', () => {
    const containerWithUpdate: ContainerInfo = {
      ...sampleContainer,
      imageUpdate: {
        status: 'update-available',
        currentTag: 'v1.124.2',
        latestTag: 'v1.125.0',
        source: 'demo',
        checkedAt: '2026-12-10T18:00:00.000Z',
      },
    };

    expect(
      resolveAppAttentionBadge(
        { state: 'unreachable', label: 'Unreachable', reason: 'Connection refused' },
        containerWithUpdate,
        false,
      ),
    ).toEqual({
      label: 'Unreachable',
      className: 'pill-err border',
      title: 'Connection refused',
    });

    expect(
      resolveAppAttentionBadge(
        { state: 'offline', label: 'Offline', reason: 'Host offline' },
        containerWithUpdate,
        false,
      ),
    ).toEqual({
      label: 'Offline',
      className: 'pill-err border',
      title: 'Host offline',
    });

    expect(
      resolveAppAttentionBadge(
        { state: 'healthy', label: 'Healthy', reason: 'HTTP 200' },
        containerWithUpdate,
        false,
      ),
    ).toEqual({
      label: 'Update',
      className: 'pill-warn border',
      title: 'v1.124.2 → v1.125.0',
    });

    expect(
      resolveAppAttentionBadge(
        { state: 'basic', label: 'No API', reason: 'HTTP 200' },
        sampleContainer,
        false,
      ),
    ).toBeNull();

    expect(
      resolveAppAttentionBadge(
        { state: 'degraded', label: 'Degraded', reason: 'Waiting for Beszel API auth' },
        sampleContainer,
        true,
      ),
    ).toEqual({
      label: 'Auth',
      className: 'pill-warn border',
      title: 'Waiting for Beszel API auth',
    });

    expect(
      resolveAppAttentionBadge(
        { state: 'degraded', label: 'Degraded', reason: 'Telemetry timeout' },
        sampleContainer,
        false,
      ),
    ).toEqual({
      label: 'Degraded',
      className: 'pill-warn border',
      title: 'Telemetry timeout',
    });
  });

  it('formats SSH connection route badges and exposes static demo AdGuard, Syncthing, Edge Archive & Doctor fixtures', () => {
    expect(formatConnectionPathLabel('direct')).toEqual({ label: 'Direct', isFallback: false });
    expect(formatConnectionPathLabel('jump:home-ts')).toEqual({
      label: 'Via home-ts',
      isFallback: true,
    });
    expect(formatConnectionPathLabel('fallback:beszel')).toEqual({
      label: 'Beszel Fallback',
      isFallback: true,
    });
    expect(formatConnectionPathLabel(undefined, 'home-node')).toEqual({
      label: 'Jump home-node',
      isFallback: true,
    });

    const ov = buildStaticDemoOverview(STATIC_DEMO_CONFIG);
    expect(ov.adguard?.totalQueries).toBeGreaterThan(0);
    expect(ov.syncthing?.folders.length).toBeGreaterThan(0);
    expect(ov.hosts['edge-node']?.android?.storage?.stagedFilesCount).toBeGreaterThan(0);
    expect(ov.hosts['home-node']?.healthChecks?.some((h) => h.id === 'home-healthcheck')).toBe(
      true,
    );
    expect(ov.hosts['home-node']?.autoUpdate?.schedule).toBe('Sundays 04:00 UTC');

    expect(
      getAutoUpdateBadge({
        schedule: 'Sundays 03:30 UTC',
        timerActive: true,
        status: 'ok',
        checkedCount: 15,
        updatedCount: 2,
        upToDateCount: 12,
        skippedPinnedCount: 1,
        errorCount: 0,
        updated: [],
        pinned: [],
        errors: [],
      }),
    ).toEqual({ label: '2 updated', pillClass: 'pill-ok' });

    expect(
      getAutoUpdateBadge({
        schedule: 'Sundays 03:30 UTC',
        timerActive: false,
        status: 'scheduled',
        checkedCount: 0,
        updatedCount: 0,
        upToDateCount: 0,
        skippedPinnedCount: 0,
        errorCount: 0,
        updated: [],
        pinned: [],
        errors: [],
      }),
    ).toEqual({ label: 'timer off', pillClass: 'pill-err' });

    expect(formatAutoUpdateUtc('2026-12-20T03:30:00+00:00')).toBe('2026-12-20 03:30 UTC');

    const killedContainers: ContainerInfo[] = [
      { ...sampleContainer, id: 'home-node-jellyfin', name: 'jellyfin', project: 'media-stack', state: 'exited' },
      { ...sampleContainer, id: 'home-node-radarr', name: 'radarr', project: 'media-stack', state: 'exited' },
      { ...sampleContainer, id: 'home-node-warp', name: 'warp', image: 'caomingjun/warp:latest', project: 'media-stack', state: 'exited' },
    ];
    const mediaStates = getMediaStackStates(killedContainers);
    expect(mediaStates).toEqual([
      { serverId: 'home-node', stack: 'media-stack', total: 3, running: 0, killed: true },
    ]);
    const killedSet = new Set(mediaStates.filter((s) => s.killed).map((s) => s.serverId));
    expect(isKilledMediaStackContainer(killedContainers[0], killedSet)).toBe(true);
    expect(isKilledMediaStackContainer(killedContainers[2], killedSet)).toBe(true);
    expect(
      isAppInKilledMediaStack({ serverId: 'home-node', containerName: 'radarr' }, killedContainers, killedSet),
    ).toBe(true);

    const attentionWhenKilled = buildClusterAttentionItems({
      servers: [
        {
          id: 'home-node',
          name: 'Home',
          hostname: 'home',
          role: 'Media',
          mascot: 'home-kun',
          accent: 'peach',
          os: 'Ubuntu',
          arch: 'x86_64',
          tailscaleIp: '100.64.0.20',
          specs: { cores: 4, cpuModel: 'i5', memoryGb: 16 },
          metricsMode: 'ssh-linux',
          sshEnabled: true,
          dockerEnabled: true,
          dockerMode: 'tcp',
        },
      ],
      hosts: {
        'home-node': {
          serverId: 'home-node',
          online: true,
          source: 'live',
          lastUpdated: '2026-12-19T18:00:00Z',
          uptime: 'up 5d',
          cpuPercent: 10,
          memoryUsedGb: 4,
          memoryTotalGb: 16,
          memoryPercent: 25,
          containersRunning: 0,
          containersTotal: 2,
        },
      },
      containers: killedContainers,
      apps: [
        {
          id: 'radarr',
          name: 'Radarr',
          description: 'Movies',
          category: 'media',
          serverId: 'home-node',
          containerName: 'radarr',
          url: 'http://100.64.0.20:7878',
          icon: 'film',
          accent: 'amber',
        },
      ],
      appHealth: {
        radarr: {
          appId: 'radarr',
          state: 'unreachable',
          reachable: false,
          checkedAt: '2026-12-19T18:00:00Z',
        },
      },
    });
    expect(attentionWhenKilled.find((item) => item.kind === 'down-apps')).toBeUndefined();

    const doc = buildStaticDemoDiagnosticsReport(STATIC_DEMO_CONFIG, {
      category: 'syncthing-edge',
    });
    expect(doc.checks.length).toBeGreaterThan(0);
    expect(doc.checks.every((c) => c.category === 'syncthing-edge')).toBe(true);
  });
});
