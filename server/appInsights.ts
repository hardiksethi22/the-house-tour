import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  AppInsightMetric,
  ContainerInfo,
  HostTelemetry,
} from '../shared/types.js';
import { probeHttpEndpoint } from './httpProbe.js';
import { getBasicAuthHeader, getSecretCredentials, getSecretValue } from './secrets.js';

function formatBytesGb(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 1900,
): Promise<{ ok: boolean; status: number; errorReason?: string; data?: T }> {
  const res = await probeHttpEndpoint(url, {
    headers,
    timeoutMs,
    readBody: true,
    allowSelfSignedFallback: true,
  });
  if (res.status === 0) {
    return { ok: false, status: 0, errorReason: res.errorMessage || 'Network/parse error' };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, errorReason: `HTTP ${res.status}` };
  }
  try {
    const data = JSON.parse(res.bodyText || '{}') as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: res.status, errorReason: 'Invalid JSON response' };
  }
}

async function fetchStatusWithTimeout(
  url: string,
  timeoutMs = 1900,
): Promise<{ ok: boolean; status: number; errorReason?: string }> {
  const res = await probeHttpEndpoint(url, {
    timeoutMs,
    readBody: false,
    allowSelfSignedFallback: true,
  });
  if (res.status === 0) {
    return { ok: false, status: 0, errorReason: res.errorMessage || 'Connection error' };
  }
  if (res.status >= 500) {
    return { ok: false, status: res.status, errorReason: `HTTP ${res.status}` };
  }
  return {
    ok: res.status < 400,
    status: res.status,
    errorReason: res.status >= 400 ? `HTTP ${res.status}` : undefined,
  };
}

const KEY_REQUIRED_INSIGHTS = new Set([
  'immich',
  'radarr',
  'sonarr',
  'prowlarr',
  'seerr',
]);

function resolveExpectedApiKeyName(app: AppConfig): string {
  return app.insightConfig?.apiKeyEnv || `${app.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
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

function resolveAppCredentials(
  app: AppConfig,
  userKey: string,
  passKey: string,
  extraEnvUserKey?: string,
  extraEnvPassKey?: string,
): { username?: string; password?: string } {
  const base = getSecretCredentials(
    userKey,
    passKey,
    app.insightConfig?.username,
    extraEnvUserKey,
    extraEnvPassKey,
  );
  const explicitPass = app.insightConfig?.passwordEnv
    ? getSecretValue(app.insightConfig.passwordEnv)
    : undefined;
  return {
    username: base.username,
    password: explicitPass?.trim() || base.password,
  };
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
  let lastApiFailure: string | undefined;

  if (!kind) {
    const linked = app.containerName
      ? containers.find((c) => c.serverId === app.serverId && c.name === app.containerName)
      : undefined;
    const health = appHealth[app.id];
    const isOnline = health?.reachable === true;
    return {
      appId: app.id,
      status: isOnline
        ? 'ok'
        : host && !host.online
          ? 'offline'
          : linked?.state === 'running'
            ? 'degraded'
            : 'offline',
      summary: linked ? `${linked.status}` : health?.reason || 'Service endpoint',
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
    if (kind === 'dozzle') {
      const probe = await fetchStatusWithTimeout(`${baseUrl}/healthcheck`);
      const fallbackProbe = probe.ok ? probe : await fetchStatusWithTimeout(baseUrl);
      if (fallbackProbe.ok || (fallbackProbe.status > 0 && fallbackProbe.status < 400)) {
        const linkedHosts = containers.length > 0 ? new Set(containers.map((c) => c.serverId)).size : 1;
        return {
          appId: app.id,
          status: 'ok',
          summary: `Streaming ${containers.filter((c) => c.state === 'running').length} live containers`,
          metrics: [
            { label: 'Streams', value: String(containers.filter((c) => c.state === 'running').length) },
            { label: 'Hosts', value: String(linkedHosts) },
          ],
          updatedAt: now,
        };
      }
      lastApiFailure = fallbackProbe.errorReason;
    }

    if (kind === 'vaultwarden') {
      const alive = await fetchStatusWithTimeout(`${baseUrl}/alive`);
      if (alive.ok) {
        return {
          appId: app.id,
          status: 'ok',
          summary: 'Vault alive & encrypted',
          metrics: [{ label: 'Status', value: 'Healthy' }],
          updatedAt: now,
        };
      }
      lastApiFailure = alive.errorReason;
    }

    if (kind === 'n8n') {
      const healthz = await fetchJsonWithTimeout<{ status?: string }>(`${baseUrl}/healthz`);
      if (healthz.ok) {
        return {
          appId: app.id,
          status: 'ok',
          summary: `Workflow engine ${healthz.data?.status || 'ok'}`,
          metrics: [{ label: 'Engine', value: healthz.data?.status || 'OK' }],
          updatedAt: now,
        };
      }
      lastApiFailure = healthz.errorReason;
    }
    if (kind === 'immich') {
      const nfsDisk = host?.disks?.find((d) => d.mountpoint.includes('immich') || d.isNetworkMount);
      let immichApiErr: string | undefined;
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
        immichApiErr = stats.errorReason;
        lastApiFailure = stats.errorReason;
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
          summary: apiKey
            ? `Immich ${versionStr} · API error (${immichApiErr || 'auth failed'})`
            : `Immich ${versionStr} · Set ${resolveExpectedApiKeyName(app)} in .env for photo/video counts`,
          metrics,
          updatedAt: now,
        };
      }
      lastApiFailure = lastApiFailure || ver.errorReason;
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
        summary: `Set UPTIME_KUMA_SLUG in .env or add public status page "homelab" in Kuma · Mesh probes: ${upProbed}/${probed.length} apps up`,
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
          const authHeaders = {
            Authorization: `MediaBrowser Token="${apiKey}"`,
            'X-Emby-Token': apiKey,
          };
          const counts = await fetchJsonWithTimeout<{
            MovieCount?: number;
            SeriesCount?: number;
            EpisodeCount?: number;
          }>(`${baseUrl}/Items/Counts`, authHeaders);
          const sessions = await fetchJsonWithTimeout<Array<{ NowPlayingItem?: unknown }>>(
            `${baseUrl}/Sessions`,
            authHeaders,
          );
          const activeStreams = Array.isArray(sessions.data)
            ? sessions.data.filter((s) => Boolean(s?.NowPlayingItem)).length
            : 0;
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
          if (counts.status === 401 || counts.status === 403) {
            return {
              appId: app.id,
              status: 'degraded',
              summary: `Jellyfin auth error (HTTP ${counts.status})`,
              metrics: [{ label: 'Version', value: pub.data.Version || 'online' }],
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
      lastApiFailure = pub.errorReason;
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
      lastApiFailure = movies.errorReason;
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
      lastApiFailure = series.errorReason;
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
      lastApiFailure = indexers.errorReason;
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
      lastApiFailure = reqs.errorReason;
    }

    if (kind === 'wud') {
      const { username: user, password: pass } = resolveAppCredentials(
        app,
        'WUD_USERNAME',
        'WUD_PASSWORD',
        'WUD_USER',
        'WUD_PASS',
      );
      const items = await fetchJsonWithTimeout<Array<{ updateAvailable?: boolean }>>(
        `${baseUrl}/api/containers`,
        getBasicAuthHeader(user, pass),
      );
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
      if (!(user && pass) && (items.status === 401 || items.status === 403)) {
        return {
          appId: app.id,
          status: 'auth-needed',
          summary: 'Set WUD_USERNAME/PASSWORD in .env for update metrics',
          metrics: [],
          updatedAt: now,
        };
      }
      lastApiFailure =
        items.status === 401 || items.status === 403
          ? `WUD auth error (HTTP ${items.status})`
          : items.errorReason;
    }

    if (kind === 'beszel') {
      let tokenHeader: Record<string, string> = {};
      let beszelAuthError: string | undefined;
      const { username: email, password } = resolveAppCredentials(app, 'BESZEL_EMAIL', 'BESZEL_PASSWORD');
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
            if (authData.token) {
              tokenHeader = { Authorization: authData.token };
            } else {
              beszelAuthError = 'Beszel auth token missing';
            }
          } else {
            beszelAuthError = `HTTP ${authRes.status} on Beszel auth`;
          }
        } catch {
          beszelAuthError = 'Beszel auth request failed';
        }
      }
      if (!beszelAuthError) {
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
        if (!sys.ok) {
          if (!(email && password) && (sys.status === 401 || sys.status === 403)) {
            return {
              appId: app.id,
              status: 'auth-needed',
              summary: 'Set BESZEL_EMAIL/PASSWORD in .env for hub metrics',
              metrics: [],
              updatedAt: now,
            };
          }
          lastApiFailure = sys.status === 401 || sys.status === 403
            ? `Beszel auth error (HTTP ${sys.status})`
            : sys.errorReason;
        } else if (total === 0) {
          if (!(email && password)) {
            return {
              appId: app.id,
              status: 'auth-needed',
              summary: 'Set BESZEL_EMAIL/PASSWORD in .env for hub metrics',
              metrics: [],
              updatedAt: now,
            };
          }
          lastApiFailure = '0 systems reported';
        }
      } else {
        lastApiFailure = beszelAuthError;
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
      let loginError: string | undefined;
      const { username: user, password: pass } = resolveAppCredentials(app, 'QBIT_USERNAME', 'QBIT_PASSWORD');
      if (user && pass) {
        try {
          const loginRes = await fetch(`${baseUrl}/api/v2/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ username: user, password: pass }),
            signal: AbortSignal.timeout(1800),
          });
          const loginBody = (await loginRes.text().catch(() => '')).trim();
          const cookie = loginRes.headers.get('set-cookie');
          if (!loginRes.ok || loginBody === 'Fails.') {
            loginError = loginRes.ok
              ? 'qBittorrent auth error (invalid credentials)'
              : `qBittorrent auth error (HTTP ${loginRes.status})`;
          } else if (cookie) {
            cookieHeader = { Cookie: cookie.split(';')[0] };
          }
        } catch {
          loginError = 'qBittorrent auth request failed';
        }
      }
      if (!loginError) {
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
        if (!(user && pass) && (info.status === 401 || info.status === 403)) {
          const linked = app.containerName
            ? containers.find((c) => c.serverId === app.serverId && c.name === app.containerName)
            : undefined;
          return {
            appId: app.id,
            status: 'auth-needed',
            summary: 'Set QBIT_USERNAME/PASSWORD in .env for live speeds',
            metrics: linked
              ? [
                  { label: 'CPU', value: linked.cpuPercent !== null ? `${linked.cpuPercent}%` : '—' },
                  { label: 'RAM', value: linked.memoryUsedMb !== null ? `${linked.memoryUsedMb} MiB` : '—' },
                ]
              : [],
            updatedAt: now,
          };
        }
        lastApiFailure = info.errorReason;
      } else {
        lastApiFailure = loginError;
      }
    }
  } catch {
    // Fall through to container fallback
  }

  const linked = app.containerName
    ? containers.find((c) => c.serverId === app.serverId && c.name === app.containerName)
    : undefined;
  const needsKey = KEY_REQUIRED_INSIGHTS.has(kind);
  const missingKey = needsKey && !apiKey;
  const status: AppInsight['status'] =
    host && !host.online
      ? 'offline'
      : missingKey
        ? 'auth-needed'
        : 'degraded';

  const summary = missingKey
    ? `Set ${resolveExpectedApiKeyName(app)} in .env for inner telemetry`
    : lastApiFailure
      ? `Awaiting telemetry (${lastApiFailure})`
      : linked
        ? `${linked.status} · Awaiting telemetry response`
        : 'Awaiting telemetry response';

  return {
    appId: app.id,
    status,
    summary,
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
