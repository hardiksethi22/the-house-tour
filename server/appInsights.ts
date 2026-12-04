import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  AppInsightMetric,
  ContainerInfo,
  HostTelemetry,
} from '../shared/types.js';
import { getSecretValue } from './secrets.js';

function formatBytesGb(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 1900,
): Promise<{ ok: boolean; status: number; data?: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, status: res.status };
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    clearTimeout(timer);
    return { ok: false, status: 0 };
  }
}

function resolveApiKey(app: AppConfig): string | undefined {
  if (app.insightConfig?.apiKey) return app.insightConfig.apiKey;
  if (app.insightConfig?.apiKeyEnv) {
    const val = getSecretValue(app.insightConfig.apiKeyEnv);
    if (val) return val;
  }
  const envDefault = `${app.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
  return getSecretValue(envDefault);
}

export async function collectSingleAppInsight(
  app: AppConfig,
  containers: ContainerInfo[],
  hosts: Record<string, HostTelemetry> = {},
  appHealth: Record<string, AppHealthStatus> = {},
): Promise<AppInsight> {
  const now = new Date().toISOString();
  const baseUrl = app.url.replace(/\/$/, '');
  const kind = app.insightConfig?.type;
  const apiKey = resolveApiKey(app);
  const host = hosts[app.serverId];

  if (!kind) {
    const linked = app.containerName
      ? containers.find((c) => c.serverId === app.serverId && c.name === app.containerName)
      : undefined;
    return {
      appId: app.id,
      status: linked?.state === 'running' ? 'ok' : 'offline',
      summary: linked ? `${linked.status}` : 'Service endpoint',
      metrics: linked
        ? [
            { label: 'CPU', value: linked.cpuPercent !== null ? `${linked.cpuPercent}%` : '—' },
            { label: 'RAM', value: linked.memoryUsedMb !== null ? `${linked.memoryUsedMb} MiB` : '—' },
          ]
        : [],
      updatedAt: now,
    };
  }

  try {
    if (kind === 'immich') {
      const nfsDisk = host?.disks?.find((d) => d.mountpoint.includes('immich') || d.isNetworkMount);
      if (apiKey) {
        const stats = await fetchJsonWithTimeout<{
          photos?: number;
          videos?: number;
          usage?: number;
        }>(`${baseUrl}/api/server/statistics`, { 'x-api-key': apiKey });
        if (stats.ok && stats.data) {
          const metrics: AppInsightMetric[] = [
            { label: 'Photos', value: (stats.data.photos ?? 0).toLocaleString() },
            { label: 'Videos', value: (stats.data.videos ?? 0).toLocaleString() },
            { label: 'Library', value: formatBytesGb(stats.data.usage ?? 0) },
          ];
          if (nfsDisk) {
            metrics.push({ label: 'NFS Pool', value: `${nfsDisk.usedGb}/${nfsDisk.totalGb} GB` });
          }
          return {
            appId: app.id,
            status: 'ok',
            summary: `${(stats.data.photos ?? 0).toLocaleString()} photos · ${(stats.data.videos ?? 0).toLocaleString()} videos`,
            metrics,
            updatedAt: now,
          };
        }
      }

      const ver = await fetchJsonWithTimeout<{ major?: number; minor?: number; patch?: number }>(
        `${baseUrl}/api/server/version`,
      );
      if (ver.ok && ver.data && typeof ver.data.major === 'number') {
        const versionStr = `v${ver.data.major}.${ver.data.minor ?? 0}.${ver.data.patch ?? 0}`;
        const metrics: AppInsightMetric[] = [{ label: 'Version', value: versionStr }];
        if (nfsDisk) {
          metrics.push({ label: 'Gallery Disk', value: `${nfsDisk.usedGb}/${nfsDisk.totalGb} GB` });
          metrics.push({ label: 'Pool Used', value: `${nfsDisk.usedPercent}%` });
        }
        return {
          appId: app.id,
          status: apiKey ? 'degraded' : 'auth-needed',
          summary: `Immich ${versionStr} · Set IMMICH_API_KEY in .env for photo/video counts`,
          metrics,
          updatedAt: now,
        };
      }
    }

    if (kind === 'uptime-kuma') {
      const customSlug = getSecretValue('UPTIME_KUMA_SLUG') || app.insightConfig?.statusSlug;
      const slugs = Array.from(new Set([customSlug, 'homelab', 'default', 'status'].filter(Boolean) as string[]));

      for (const slug of slugs) {
        const hb = await fetchJsonWithTimeout<{
          heartbeatList?: Record<string, Array<{ status: number; ping?: number }>>;
        }>(`${baseUrl}/api/status-page/heartbeat/${slug}`);
        if (hb.ok && hb.data?.heartbeatList) {
          const entries = Object.values(hb.data.heartbeatList);
          if (entries.length > 0) {
            let up = 0;
            let down = 0;
            let pingSum = 0;
            let pingCount = 0;
            for (const list of entries) {
              const last = list[list.length - 1];
              if (!last) continue;
              if (last.status === 1) up++;
              else down++;
              if (typeof last.ping === 'number') {
                pingSum += last.ping;
                pingCount++;
              }
            }
            const avgPing = pingCount > 0 ? `${Math.round(pingSum / pingCount)}ms` : '—';
            return {
              appId: app.id,
              status: down > 0 ? 'degraded' : 'ok',
              summary: `${up}/${entries.length} monitors up · avg ${avgPing}`,
              metrics: [
                { label: 'Monitors Up', value: `${up}/${entries.length}` },
                { label: 'Avg Ping', value: avgPing },
              ],
              updatedAt: now,
            };
          }
        }
      }

      // Fallback using live homelab probes so Kuma card still reports monitored service health
      const probed = Object.values(appHealth);
      const upProbed = probed.filter((p) => p.reachable).length;
      const runningContainers = containers.filter((c) => c.state === 'running').length;
      return {
        appId: app.id,
        status: 'auth-needed',
        summary: `Add public status page "homelab" in Kuma · Mesh probes: ${upProbed}/${probed.length} apps up`,
        metrics: [
          { label: 'Apps Up', value: `${upProbed}/${probed.length}` },
          { label: 'Containers', value: `${runningContainers}/${containers.length}` },
        ],
        updatedAt: now,
      };
    }

    if (kind === 'jellyfin') {
      const pub = await fetchJsonWithTimeout<{ Version?: string; ServerName?: string }>(
        `${baseUrl}/System/Info/Public`,
      );
      if (pub.ok && pub.data) {
        if (apiKey) {
          const counts = await fetchJsonWithTimeout<{
            MovieCount?: number;
            SeriesCount?: number;
            EpisodeCount?: number;
          }>(`${baseUrl}/Items/Counts`, { 'X-Emby-Token': apiKey });
          const sessions = await fetchJsonWithTimeout<unknown[]>(`${baseUrl}/Sessions`, {
            'X-Emby-Token': apiKey,
          });
          const activeStreams = Array.isArray(sessions.data) ? sessions.data.length : 0;
          if (counts.ok && counts.data) {
            return {
              appId: app.id,
              status: 'ok',
              summary: `${counts.data.MovieCount ?? 0} movies · ${counts.data.SeriesCount ?? 0} series`,
              metrics: [
                { label: 'Movies', value: String(counts.data.MovieCount ?? 0) },
                { label: 'Series', value: String(counts.data.SeriesCount ?? 0) },
                { label: 'Streams', value: String(activeStreams) },
              ],
              updatedAt: now,
            };
          }
        }
        const mediaDisk = host?.disks?.[0];
        const metrics: AppInsightMetric[] = [{ label: 'Version', value: pub.data.Version || 'online' }];
        if (mediaDisk) {
          metrics.push({ label: 'Vault Disk', value: `${mediaDisk.usedGb}/${mediaDisk.totalGb} GB` });
        }
        return {
          appId: app.id,
          status: 'ok',
          summary: `${pub.data.ServerName || 'Jellyfin'} v${pub.data.Version || '?'}`,
          metrics,
          updatedAt: now,
        };
      }
    }

    if (kind === 'radarr' && apiKey) {
      const movies = await fetchJsonWithTimeout<Array<{ hasFile?: boolean; sizeOnDisk?: number }>>(
        `${baseUrl}/api/v3/movie`,
        { 'X-Api-Key': apiKey },
      );
      const queue = await fetchJsonWithTimeout<{ totalRecords?: number }>(`${baseUrl}/api/v3/queue`, {
        'X-Api-Key': apiKey,
      });
      if (movies.ok && Array.isArray(movies.data)) {
        const downloaded = movies.data.filter((m) => m.hasFile).length;
        const totalBytes = movies.data.reduce((s, m) => s + (m.sizeOnDisk || 0), 0);
        return {
          appId: app.id,
          status: 'ok',
          summary: `${downloaded}/${movies.data.length} movies · ${formatBytesGb(totalBytes)}`,
          metrics: [
            { label: 'Movies', value: `${downloaded}/${movies.data.length}` },
            { label: 'Queue', value: String(queue.data?.totalRecords ?? 0) },
            { label: 'Library', value: formatBytesGb(totalBytes) },
          ],
          updatedAt: now,
        };
      }
    }

    if (kind === 'sonarr' && apiKey) {
      const series = await fetchJsonWithTimeout<
        Array<{ statistics?: { sizeOnDisk?: number; episodeFileCount?: number } }>
      >(`${baseUrl}/api/v3/series`, { 'X-Api-Key': apiKey });
      const queue = await fetchJsonWithTimeout<{ totalRecords?: number }>(`${baseUrl}/api/v3/queue`, {
        'X-Api-Key': apiKey,
      });
      if (series.ok && Array.isArray(series.data)) {
        const episodes = series.data.reduce((s, x) => s + (x.statistics?.episodeFileCount || 0), 0);
        const bytes = series.data.reduce((s, x) => s + (x.statistics?.sizeOnDisk || 0), 0);
        return {
          appId: app.id,
          status: 'ok',
          summary: `${series.data.length} series · ${episodes} episodes`,
          metrics: [
            { label: 'Series', value: String(series.data.length) },
            { label: 'Episodes', value: String(episodes) },
            { label: 'Queue', value: String(queue.data?.totalRecords ?? 0) },
            { label: 'Library', value: formatBytesGb(bytes) },
          ],
          updatedAt: now,
        };
      }
    }

    if (kind === 'prowlarr' && apiKey) {
      const indexers = await fetchJsonWithTimeout<Array<{ enable?: boolean }>>(`${baseUrl}/api/v1/indexer`, {
        'X-Api-Key': apiKey,
      });
      if (indexers.ok && Array.isArray(indexers.data)) {
        const enabled = indexers.data.filter((i) => i.enable).length;
        return {
          appId: app.id,
          status: 'ok',
          summary: `${enabled}/${indexers.data.length} indexers active`,
          metrics: [{ label: 'Indexers', value: `${enabled}/${indexers.data.length}` }],
          updatedAt: now,
        };
      }
    }

    if (kind === 'seerr' && apiKey) {
      const reqs = await fetchJsonWithTimeout<{ pending?: number; available?: number }>(
        `${baseUrl}/api/v1/request/count`,
        { 'X-Api-Key': apiKey },
      );
      if (reqs.ok && reqs.data) {
        return {
          appId: app.id,
          status: 'ok',
          summary: `${reqs.data.pending ?? 0} pending · ${reqs.data.available ?? 0} available requests`,
          metrics: [
            { label: 'Pending', value: String(reqs.data.pending ?? 0) },
            { label: 'Available', value: String(reqs.data.available ?? 0) },
          ],
          updatedAt: now,
        };
      }
    }

    if (kind === 'wud') {
      const items = await fetchJsonWithTimeout<Array<{ updateAvailable?: boolean }>>(`${baseUrl}/api/containers`);
      if (items.ok && Array.isArray(items.data)) {
        const updates = items.data.filter((c) => c.updateAvailable).length;
        return {
          appId: app.id,
          status: 'ok',
          summary: `${items.data.length} watched · ${updates} updates available`,
          metrics: [
            { label: 'Watched', value: String(items.data.length) },
            { label: 'Updates', value: String(updates) },
          ],
          updatedAt: now,
        };
      }
    }

    if (kind === 'beszel') {
      let tokenHeader: Record<string, string> = {};
      const email = getSecretValue('BESZEL_EMAIL');
      const password = getSecretValue('BESZEL_PASSWORD');
      if (email && password) {
        try {
          const authRes = await fetch(`${baseUrl}/api/collections/users/auth-with-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identity: email, password }),
            signal: AbortSignal.timeout(1800),
          });
          if (authRes.ok) {
            const authData = (await authRes.json()) as { token?: string };
            if (authData.token) tokenHeader = { Authorization: authData.token };
          }
        } catch {
          // ignore
        }
      }
      const sys = await fetchJsonWithTimeout<{ totalItems?: number; items?: Array<{ status?: string }> }>(
        `${baseUrl}/api/collections/systems/records`,
        tokenHeader,
      );
      const total = sys.data?.totalItems ?? sys.data?.items?.length ?? 0;
      if (sys.ok && sys.data && total > 0) {
        const up = (sys.data.items || []).filter((s) => s.status === 'up').length;
        return {
          appId: app.id,
          status: 'ok',
          summary: `${up}/${total} nodes reporting to hub`,
          metrics: [{ label: 'Systems', value: `${up}/${total}` }],
          updatedAt: now,
        };
      }
    }

    if (kind === 'nextcloud') {
      const status = await fetchJsonWithTimeout<{ versionstring?: string; maintenance?: boolean }>(
        `${baseUrl}/status.php`,
      );
      if (status.ok && status.data) {
        return {
          appId: app.id,
          status: status.data.maintenance ? 'degraded' : 'ok',
          summary: `Nextcloud ${status.data.versionstring || ''} · ${status.data.maintenance ? 'Maintenance' : 'Ready'}`,
          metrics: [{ label: 'Version', value: status.data.versionstring || 'online' }],
          updatedAt: now,
        };
      }
    }

    if (kind === 'syncthing') {
      const health = await fetchJsonWithTimeout<{ status?: string }>(`${baseUrl}/rest/noauth/health`);
      if (health.ok) {
        return {
          appId: app.id,
          status: 'ok',
          summary: `Sync engine ${health.data?.status || 'OK'}`,
          metrics: [{ label: 'Engine', value: health.data?.status || 'OK' }],
          updatedAt: now,
        };
      }
    }

    if (kind === 'qbittorrent') {
      let cookieHeader: Record<string, string> = {};
      const user = getSecretValue('QBIT_USERNAME') || app.insightConfig?.username;
      const pass = getSecretValue('QBIT_PASSWORD');
      if (user && pass) {
        try {
          const loginRes = await fetch(`${baseUrl}/api/v2/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ username: user, password: pass }),
            signal: AbortSignal.timeout(1800),
          });
          const cookie = loginRes.headers.get('set-cookie');
          if (cookie) cookieHeader = { Cookie: cookie.split(';')[0] };
        } catch {
          // ignore
        }
      }
      const info = await fetchJsonWithTimeout<{ dl_info_speed?: number; up_info_speed?: number }>(
        `${baseUrl}/api/v2/transfer/info`,
        cookieHeader,
      );
      if (info.ok && info.data) {
        const dl = `${((info.data.dl_info_speed || 0) / 1024 / 1024).toFixed(1)} MB/s`;
        const ul = `${((info.data.up_info_speed || 0) / 1024 / 1024).toFixed(1)} MB/s`;
        return {
          appId: app.id,
          status: 'ok',
          summary: `↓ ${dl} · ↑ ${ul}`,
          metrics: [
            { label: 'DL Speed', value: dl },
            { label: 'UL Speed', value: ul },
          ],
          updatedAt: now,
        };
      }
    }
  } catch {
    // Fall through to container fallback
  }

  const linked = app.containerName
    ? containers.find((c) => c.serverId === app.serverId && c.name === app.containerName)
    : undefined;
  return {
    appId: app.id,
    status: linked?.state === 'running' ? (apiKey ? 'ok' : 'auth-needed') : 'offline',
    summary: linked
      ? `${linked.status}${apiKey ? '' : ' · Add API key for inner stats'}`
      : 'Waiting for response',
    metrics: linked
      ? [
          { label: 'CPU', value: linked.cpuPercent !== null ? `${linked.cpuPercent}%` : '—' },
          { label: 'RAM', value: linked.memoryUsedMb !== null ? `${linked.memoryUsedMb} MiB` : '—' },
        ]
      : [],
    updatedAt: now,
  };
}

export async function collectAllAppInsights(
  apps: AppConfig[],
  containers: ContainerInfo[],
  hosts: Record<string, HostTelemetry> = {},
  appHealth: Record<string, AppHealthStatus> = {},
): Promise<Record<string, AppInsight>> {
  const entries = await Promise.all(
    apps.map((app) => collectSingleAppInsight(app, containers, hosts, appHealth)),
  );
  const out: Record<string, AppInsight> = {};
  for (const item of entries) {
    out[item.appId] = item;
  }
  return out;
}
