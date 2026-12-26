// Overview orchestration and polling. Collection concerns live in ./collectors/*; this module
// re-exports their public API so existing `./collectors.js` imports keep working.
import type {
  AdGuardStatsSnapshot,
  AppConfig,
  AppHealthStatus,
  ContainerInfo,
  EdgeStorageStats,
  HomelabConfig,
  HostServiceCheck,
  HostTelemetry,
  OverviewPayload,
  SyncthingStatsSnapshot,
} from '../shared/types.js';
import { buildAutoDiscoveredApps } from '../shared/autoApps.js';
import { clearAppIconCache } from './appIcons.js';
import {
  collectAdGuardSnapshot,
  collectAllAppInsights,
  collectSyncthingSnapshot,
} from './appInsights.js';
import { buildDemoOverview } from './demoData.js';
import { probeHttpEndpoint } from './httpProbe.js';
import { enrichContainersWithUpdates } from './imageUpdates.js';
import { processAlertTransitions } from './ntfyAlerts.js';
import { closeAllPooledSshClients, setSshClusterServers } from './sshClient.js';
import { hydrateHostsViaBeszel } from './beszelMetrics.js';
import { probeAppHealth, reconcileServiceHealth } from './collectors/appHealth.js';
import {
  HOST_COLLECTION_DEADLINE_MS,
  MIN_FORCED_REFRESH_INTERVAL_MS,
  withDeadline,
} from './collectors/deadline.js';
import { pruneContainerCaches, sshDockerCache } from './collectors/docker.js';
import {
  buildUnavailableHost,
  collectServerLive,
  hostHealthCache,
  lastSeenByServer,
  termuxCache,
} from './collectors/hostCollector.js';
import { isAndroidServer } from './collectors/hostProbe.js';
import {
  buildTailscalePeerSignature,
  collectTailscaleLive,
  findMatchingTailnetPeer,
  getTailscaleOverviewCache,
} from './collectors/tailscaleOverview.js';

export { probeAppHealth, reconcileServiceHealth } from './collectors/appHealth.js';
export type { ProbeAppHealthOptions } from './collectors/appHealth.js';
export {
  HOST_COLLECTION_DEADLINE_MS,
  MIN_FORCED_REFRESH_INTERVAL_MS,
  withDeadline,
} from './collectors/deadline.js';
export {
  createDockerClient,
  DOCKER_CONNECT_TIMEOUT_MS,
  DOCKER_REQUEST_TIMEOUT_MS,
  getContainerCacheSizes,
  pruneContainerCaches,
  seedContainerCachesForTest,
} from './collectors/docker.js';
export {
  buildFastProbeScript,
  isAndroidServer,
  parseAndroidEdgeHealth,
  parseCpuPercent,
  parseLinuxHostHealth,
  parseLinuxHostHealthReport,
  parseProbeOutput,
} from './collectors/hostProbe.js';
export {
  extractSubnetRoutes,
  fetchTailscaleLiveSources,
  filterSubnetRoutes,
  invalidateTailscaleOverviewCache,
  isTailnetReservedOrHostCidr,
  parseTailscaleApiDevices,
  parseTailscaleStatusJson,
} from './collectors/tailscaleOverview.js';
export type { TailscalePeerSourceKind } from './collectors/tailscaleOverview.js';

const TAILSCALE_LOCAL_WATCH_MS = 2500;
const APP_PROBE_CACHE_TTL_MS = 20 * 1000;
const POLL_INTERVAL_BUCKETS_MS = [
  3000, 4000, 5000, 6000, 8000, 10000, 12000, 15000, 20000, 25000, 30000, 45000, 60000,
] as const;

function snapPollIntervalMs(rawMs: number): (typeof POLL_INTERVAL_BUCKETS_MS)[number] {
  const target = Number.isFinite(rawMs) ? Math.min(60000, Math.max(3000, rawMs)) : 15000;
  let best: (typeof POLL_INTERVAL_BUCKETS_MS)[number] = POLL_INTERVAL_BUCKETS_MS[0];
  let bestDiff = Math.abs(target - best);
  for (const bucket of POLL_INTERVAL_BUCKETS_MS) {
    const diff = Math.abs(target - bucket);
    if (diff < bestDiff) {
      best = bucket;
      bestDiff = diff;
    }
  }
  return best;
}
const lastContainerIdsByServer = new Map<string, string[]>();
const lastDiscoveredAppsByKey = new Map<string, AppConfig>();
const prevTailnetOnline = new Map<string, boolean>();

let appProbeCache: {
  appHealth: Record<string, AppHealthStatus>;
  appInsights: OverviewPayload['appInsights'];
  adguard?: AdGuardStatsSnapshot;
  syncthing?: SyncthingStatsSnapshot;
  discoveredApps: AppConfig[];
  discoveredSig: string;
  fetchedAt: number;
} | null = null;

/**
 * Drops per-server Docker, host health, and app probe caches after a user-initiated stack toggle.
 */
export function invalidateServerCaches(serverId: string): void {
  sshDockerCache.delete(serverId);
  hostHealthCache.delete(serverId);
  termuxCache.delete(serverId);
  clearAppIconCache();
  appProbeCache = null;
}

export async function collectLiveOverview(
  config: HomelabConfig,
  forceImageCheck = false,
  bypassProbeCaches = false,
): Promise<OverviewPayload> {
  setSshClusterServers(config.servers);
  const tailscalePeers = await collectTailscaleLive(config, bypassProbeCaches);

  // If a peer just transitioned online on Tailnet, bust any cached host/docker state immediately
  for (const srv of config.servers) {
    const peer = findMatchingTailnetPeer(srv, tailscalePeers);
    if (peer) {
      const prev = prevTailnetOnline.get(srv.id);
      if (prev === false && peer.online) {
        termuxCache.delete(srv.id);
        sshDockerCache.delete(srv.id);
      }
      prevTailnetOnline.set(srv.id, peer.online);
    }
  }

  const hostResults = await Promise.all(
    config.servers.map((srv) =>
      withDeadline(
        collectServerLive(srv, bypassProbeCaches).catch((err: unknown) => ({
          host: buildUnavailableHost(srv, err instanceof Error ? err.message : String(err)),
          containers: [] as ContainerInfo[],
        })),
        HOST_COLLECTION_DEADLINE_MS,
        () => ({
          host: buildUnavailableHost(
            srv,
            `Collection timed out after ${Math.round(HOST_COLLECTION_DEADLINE_MS / 1000)}s`,
          ),
          containers: [] as ContainerInfo[],
        }),
      ),
    ),
  );
  // Offline hosts keep their last-known container IDs so their CPU baselines survive a blip.
  for (const r of hostResults) {
    if (r.host.online || r.containers.length > 0) {
      lastContainerIdsByServer.set(r.host.serverId, r.containers.map((c) => c.id.slice(-12)));
    }
  }
  for (const serverId of lastContainerIdsByServer.keys()) {
    if (!config.servers.some((srv) => srv.id === serverId)) lastContainerIdsByServer.delete(serverId);
  }
  pruneContainerCaches(new Set([...lastContainerIdsByServer.values()].flat()));
  const hosts: Record<string, HostTelemetry> = {};
  const rawContainers: ContainerInfo[] = [];

  for (const res of hostResults) {
    const srv = config.servers.find((s) => s.id === res.host.serverId);
    const peer = srv ? findMatchingTailnetPeer(srv, tailscalePeers) : undefined;
    hosts[res.host.serverId] = peer
      ? {
          ...res.host,
          lastSeen: res.host.lastSeen || (!res.host.online ? peer.lastSeen : res.host.lastUpdated),
          tailnetOnline: peer.online,
          tailnetEndpoint: !peer.online
            ? 'Offline'
            : peer.curAddr
              ? 'Direct'
              : peer.relay
                ? `DERP ${peer.relay}`
                : undefined,
        }
      : res.host;
    rawContainers.push(...res.containers);
  }

  await hydrateHostsViaBeszel(config, hosts);
  await Promise.all(
    config.servers
      .filter((srv) => isAndroidServer(srv) && !hosts[srv.id]?.android?.storage)
      .map(async (srv) => {
        const urls = [srv.tailscaleIp, srv.lanIp]
          .filter((ip, idx, arr): ip is string => Boolean(ip) && arr.indexOf(ip) === idx)
          .map((ip) => `http://${ip}:8099`);
        for (const base of urls) {
          const res = await probeHttpEndpoint(`${base}/`, { timeoutMs: 1400, readBody: true });
          if (res.status >= 200 && res.status < 400 && res.bodyText?.trim().startsWith('{')) {
            try {
              const data = JSON.parse(res.bodyText) as Record<string, unknown>;
              const num = (k1: string, k2?: string): number | undefined => {
                const v = data[k1] ?? (k2 ? data[k2] : undefined);
                return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
              };
              const str = (k1: string, k2?: string): string | undefined => {
                const v = data[k1] ?? (k2 ? data[k2] : undefined);
                return typeof v === 'string' && v.trim() ? v.trim() : undefined;
              };
              const healthRes = await probeHttpEndpoint(`${base}/health`, { timeoutMs: 1100 });
              const healthy = healthRes.status >= 200 && healthRes.status < 400;
              const storage: EdgeStorageStats = {
                stagedFilesCount: num('staged_files_count', 'stagedFilesCount') ?? num('file_count'),
                stagedSizeMb: num('staged_size_mb', 'stagedSizeMb') ?? num('total_size_mb'),
                oldestFile: str('oldest_file', 'oldestFile'),
                oldestAgeDays: num('oldest_age_days', 'oldestAgeDays'),
                daysUntilCleanup: num('days_until_oldest_file_deleted', 'daysUntilCleanup'),
                nextCleanupIn: str('next_cleanup_check_in', 'nextCleanupIn'),
                cleanupStatus: str('status', 'cleanup_status') || (healthy ? 'OK' : undefined),
                healthUrlReachable: healthy,
              };
              const current = hosts[srv.id];
              if (current) {
                const existingChecks = current.healthChecks || [];
                const statusCheck: HostServiceCheck = {
                  id: 'nord-status',
                  name: 'Edge Archive Watchdog (:8099)',
                  status: healthy ? 'healthy' : 'degraded',
                  summary: healthy
                    ? `${storage.stagedFilesCount ?? 0} staged files · ${storage.stagedSizeMb ?? 0} MB`
                    : `HTTP ${healthRes.status || 'unreachable'}`,
                  detail: storage.nextCleanupIn ? `Next cleanup: ${storage.nextCleanupIn}` : undefined,
                  checkedAt: new Date().toISOString(),
                };
                hosts[srv.id] = {
                  ...current,
                  android: { ...current.android, storage },
                  healthChecks: [
                    statusCheck,
                    ...existingChecks.filter((c) => c.id !== 'nord-status'),
                  ],
                };
              }
              break;
            } catch {
              // ignore invalid JSON
            }
          }
        }
      }),
  );
  for (const h of Object.values(hosts)) {
    if (h.online && h.lastSeen) {
      lastSeenByServer.set(h.serverId, h.lastSeen);
    } else if (!h.online && !h.lastSeen) {
      h.lastSeen = lastSeenByServer.get(h.serverId);
    }
  }

  const containers = await enrichContainersWithUpdates(
    rawContainers,
    config.integrations.wudUrl,
    forceImageCheck,
    { backgroundRegistry: !forceImageCheck },
  );

  const discoveredApps = buildAutoDiscoveredApps(config.apps, containers, config.servers, {
    selfPort: Number(process.env.PORT) || 3000,
    previousApps: Array.from(lastDiscoveredAppsByKey.values()),
  });
  const liveServerIds = new Set(config.servers.map((s) => s.id));
  const refreshedServerIds = new Set(
    hostResults
      .filter((r) => r.host.online || r.containers.length > 0)
      .map((r) => r.host.serverId),
  );
  for (const [key, app] of lastDiscoveredAppsByKey.entries()) {
    if (!liveServerIds.has(app.serverId) || refreshedServerIds.has(app.serverId)) {
      lastDiscoveredAppsByKey.delete(key);
    }
  }
  for (const app of discoveredApps) {
    lastDiscoveredAppsByKey.set(
      `${app.serverId}:${(app.containerName || app.id).trim().toLowerCase()}`,
      app,
    );
  }
  const containerByKey = new Map(
    containers.map((c) => [`${c.serverId}:${c.name.trim().toLowerCase()}`, c]),
  );
  const discoveredSig = discoveredApps
    .map((a) => {
      const state = a.containerName
        ? containerByKey.get(`${a.serverId}:${a.containerName.trim().toLowerCase()}`)?.state ?? 'missing'
        : 'none';
      return `${a.id}:${a.url}:${state}`;
    })
    .join('|');

  const now = Date.now();
  let appHealth: Record<string, AppHealthStatus>;
  let appInsights: OverviewPayload['appInsights'];
  let adguard: AdGuardStatsSnapshot | undefined;
  let syncthing: SyncthingStatsSnapshot | undefined;
  if (
    !forceImageCheck &&
    !bypassProbeCaches &&
    appProbeCache &&
    appProbeCache.discoveredSig === discoveredSig &&
    now - appProbeCache.fetchedAt < APP_PROBE_CACHE_TTL_MS
  ) {
    appHealth = appProbeCache.appHealth;
    appInsights = appProbeCache.appInsights;
    adguard = appProbeCache.adguard;
    syncthing = appProbeCache.syncthing;
  } else {
    const serverById = new Map(config.servers.map((s) => [s.id, s]));
    const allAppsToProbe = [...config.apps, ...discoveredApps];
    const healthResults = await Promise.all(
      allAppsToProbe.map((app) =>
        probeAppHealth(app, hosts[app.serverId]?.online, {
          containers,
          server: serverById.get(app.serverId),
        }),
      ),
    );
    appHealth = {};
    for (const hr of healthResults) {
      appHealth[hr.appId] = hr;
    }

    const appsWithInsights = [
      ...config.apps,
      ...discoveredApps.filter((a) => Boolean(a.insightConfig)),
    ];
    const [insightsMap, adguardSnap, syncthingSnap] = await Promise.all([
      collectAllAppInsights(appsWithInsights, containers, hosts, appHealth, config.servers),
      collectAdGuardSnapshot(config, containers, hosts, discoveredApps),
      collectSyncthingSnapshot(config, containers, hosts, discoveredApps),
    ]);
    appInsights = insightsMap;
    adguard = adguardSnap;
    syncthing = syncthingSnap;
    for (const app of allAppsToProbe) {
      if (appHealth[app.id]) {
        appHealth[app.id] = reconcileServiceHealth(
          app,
          appHealth[app.id],
          appInsights[app.id],
          hosts[app.serverId]?.online,
        );
      }
    }
    appProbeCache = {
      appHealth,
      appInsights,
      adguard,
      syncthing,
      discoveredApps,
      discoveredSig,
      fetchedAt: Date.now(),
    };
  }

  return {
    mode: 'live',
    timestamp: new Date().toISOString(),
    hosts,
    containers,
    discoveredApps,
    appHealth,
    appInsights,
    ...(adguard ? { adguard } : {}),
    ...(syncthing ? { syncthing } : {}),
    tailscalePeers,
  };
}

export class TelemetryService {
  private latest: OverviewPayload | null = null;
  private timer: NodeJS.Timeout | null = null;
  private tailscaleWatchTimer: NodeJS.Timeout | null = null;
  private lastTailscaleSig = '';
  private pollingEnabled = false;
  private inFlight: Promise<OverviewPayload> | null = null;
  private forcedInFlight: Promise<OverviewPayload> | null = null;
  private updatesInFlight: Promise<OverviewPayload> | null = null;
  private lastForcedAt = 0;
  private lastCollectedAt = 0;
  /** Start order of the snapshot currently in `latest`; slower, older collections never overwrite newer ones. */
  private latestSeq = 0;
  private collectionSeq = 0;
  private demoMode: boolean;
  private pollIntervalMs: number;
  private listeners = new Set<(payload: OverviewPayload) => void>();

  constructor(private config: HomelabConfig) {
    setSshClusterServers(config.servers);
    this.demoMode = Boolean(config.demoMode);
    this.pollIntervalMs = Math.max(3000, config.pollIntervalMs ?? 15000);
  }

  isDemoMode(): boolean {
    return this.demoMode;
  }

  /** Returns the latest cached overview snapshot without triggering or awaiting collection. */
  getLatestOverview(): OverviewPayload | null {
    return this.latest;
  }

  setDemoMode(enabled: boolean): void {
    this.demoMode = enabled;
    this.latest = null;
    this.lastCollectedAt = 0;
    this.lastTailscaleSig = '';
    if (this.listeners.size > 0) {
      void this.tickAndNotify();
    }
  }

  setPollIntervalMs(ms: number): void {
    this.pollIntervalMs = snapPollIntervalMs(ms);
    if (this.pollingEnabled && this.listeners.size > 0 && !this.inFlight) {
      this.scheduleNext();
    }
  }

  subscribe(listener: (payload: OverviewPayload) => void): () => void {
    const wasEmpty = this.listeners.size === 0;
    this.listeners.add(listener);
    if (wasEmpty && this.pollingEnabled && !this.timer && !this.inFlight) {
      void this.tickAndNotify();
    }
    if (wasEmpty && this.pollingEnabled) {
      this.startTailscaleWatch();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        if (this.tailscaleWatchTimer) {
          clearInterval(this.tailscaleWatchTimer);
          this.tailscaleWatchTimer = null;
        }
      }
    };
  }

  private startTailscaleWatch(): void {
    if (this.tailscaleWatchTimer || !this.pollingEnabled || this.listeners.size === 0) return;
    this.tailscaleWatchTimer = setInterval(() => {
      if (!this.pollingEnabled || this.listeners.size === 0 || this.demoMode) return;
      // Fast 2.5s watch for local tailscale CLI (IPC), or 5s bounded watch for remote SSH fallback
      const tailscaleCache = getTailscaleOverviewCache();
      if (tailscaleCache && tailscaleCache.viaLocalCli === false && Date.now() - tailscaleCache.fetchedAt < Math.min(this.pollIntervalMs, 5000)) {
        return;
      }
      void this.refreshTailscaleNow();
    }, TAILSCALE_LOCAL_WATCH_MS);
    this.tailscaleWatchTimer.unref?.();
  }

  async refreshTailscaleNow(): Promise<void> {
    if (this.demoMode || !this.latest) return;
    try {
      const peers = await collectTailscaleLive(this.config, true);
      const nextSig = buildTailscalePeerSignature(peers);
      if (nextSig === this.lastTailscaleSig) return;
      this.lastTailscaleSig = nextSig;

      const nextHosts: Record<string, HostTelemetry> = { ...this.latest.hosts };
      for (const srv of this.config.servers) {
        const prevHost = nextHosts[srv.id];
        if (!prevHost) continue;
        const peer = findMatchingTailnetPeer(srv, peers);
        if (peer) {
          nextHosts[srv.id] = {
            ...prevHost,
            tailnetOnline: peer.online,
            tailnetEndpoint: !peer.online
              ? 'Offline'
              : peer.curAddr
                ? 'Direct'
                : peer.relay
                  ? `DERP ${peer.relay}`
                  : undefined,
          };
        }
      }

      const updated: OverviewPayload = {
        ...this.latest,
        timestamp: new Date().toISOString(),
        hosts: nextHosts,
        tailscalePeers: peers,
      };
      this.latest = updated;
      for (const listener of this.listeners) {
        listener(updated);
      }
    } catch {
      // Non-fatal
    }
  }

  private scheduleNext(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.pollingEnabled || this.listeners.size === 0) return;
    const safeDelayMs = snapPollIntervalMs(this.pollIntervalMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tickAndNotify();
    }, safeDelayMs);
  }

  /**
   * `fresh` skips coalescing with an in-flight or recent forced collection; use it when
   * inputs changed (e.g. credentials were just saved) and an older result would be wrong.
   */
  private async runCollection(
    forceImageCheck = false,
    bypassProbeCaches = false,
    fresh = false,
  ): Promise<OverviewPayload> {
    if (this.demoMode) {
      const data = buildDemoOverview(this.config);
      this.latest = data;
      this.lastCollectedAt = Date.now();
      return data;
    }
    const kind: 'updates' | 'forced' | 'regular' = forceImageCheck ? 'updates' : bypassProbeCaches ? 'forced' : 'regular';
    const existing =
      kind === 'updates' ? this.updatesInFlight : kind === 'forced' ? this.forcedInFlight : this.inFlight;
    if (existing && !fresh) return existing;
    if (
      !fresh &&
      kind === 'forced' &&
      this.latest &&
      this.latestSeq > 0 &&
      Date.now() - this.lastForcedAt < MIN_FORCED_REFRESH_INTERVAL_MS
    ) {
      return this.latest;
    }

    const seq = ++this.collectionSeq;
    const task = collectLiveOverview(this.config, forceImageCheck, bypassProbeCaches).then((data) => {
      if (this.demoMode) return data;
      if (seq >= this.latestSeq) {
        this.latest = data;
        this.latestSeq = seq;
        this.lastCollectedAt = Date.now();
        this.lastTailscaleSig = buildTailscalePeerSignature(data.tailscalePeers);
        processAlertTransitions(
          data,
          new Set(this.config.apps.map((a) => a.id)),
        );
      }
      if (kind !== 'regular') this.lastForcedAt = Date.now();
      return data;
    });
    if (kind === 'updates') this.updatesInFlight = task;
    else if (kind === 'forced') this.forcedInFlight = task;
    else this.inFlight = task;
    try {
      return await task;
    } finally {
      if (this.updatesInFlight === task) this.updatesInFlight = null;
      if (this.forcedInFlight === task) this.forcedInFlight = null;
      if (this.inFlight === task) this.inFlight = null;
    }
  }

  private async tickAndNotify(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      const data = await this.runCollection(false, false);
      for (const listener of this.listeners) {
        listener(data);
      }
    } catch {
      // Keep last snapshot on transient poll errors
    } finally {
      this.scheduleNext();
    }
  }

  async getOverview(forceRefresh = false, options: { fresh?: boolean } = {}): Promise<OverviewPayload> {
    if (this.demoMode) {
      return buildDemoOverview(this.config);
    }
    if (forceRefresh) {
      const data = await this.runCollection(false, true, options.fresh === true);
      for (const listener of this.listeners) {
        listener(data);
      }
      return data;
    }
    if (this.latest) {
      // Stale-while-revalidate: serve instant cached snapshot and refresh asynchronously when stale
      if (!this.inFlight && Date.now() - this.lastCollectedAt >= this.pollIntervalMs) {
        void this.tickAndNotify();
      }
      return this.latest;
    }
    return this.runCollection(false, false);
  }

  async refreshUpdates(): Promise<OverviewPayload> {
    const data = await this.runCollection(true, true);
    for (const listener of this.listeners) {
      listener(data);
    }
    return data;
  }

  startPolling(): void {
    this.pollingEnabled = true;
    if (this.listeners.size > 0) {
      this.startTailscaleWatch();
      if (!this.timer && !this.inFlight) {
        void this.tickAndNotify();
      }
    }
  }

  stop(): void {
    this.pollingEnabled = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.tailscaleWatchTimer) {
      clearInterval(this.tailscaleWatchTimer);
      this.tailscaleWatchTimer = null;
    }
    this.listeners.clear();
    closeAllPooledSshClients();
  }
}
