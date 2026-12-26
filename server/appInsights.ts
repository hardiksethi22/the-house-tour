import type {
  AdGuardStatsSnapshot,
  AdGuardTopItem,
  AppConfig,
  AppHealthStatus,
  AppInsight,
  AppInsightMetric,
  ContainerInfo,
  HomelabConfig,
  HostTelemetry,
  ServerConfig,
  SyncthingDeviceStatus,
  SyncthingFolderStatus,
  SyncthingStatsSnapshot,
} from '../shared/types.js';
import { probeHttpEndpoint } from './httpProbe.js';
import { getBasicAuthHeader, getSecretCredentials, getSecretValue } from './secrets.js';
import { execSshRaw } from './sshClient.js';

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

async function fetchJsonViaLoopbackSsh<T>(
  server: ServerConfig | undefined,
  port: number,
  apiPath: string,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; status: number; errorReason?: string; data?: T }> {
  if (!server?.ssh?.enabled || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, status: 0 };
  }
  const safePath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  // Pass auth/headers via curl stdin config so secrets never appear in remote shell argv or ps
  const configLines: string[] = [
    `url = "http://127.0.0.1:${port}${safePath}"`,
    'silent',
    'show-error',
    'insecure',
    'max-time = 2.5',
    'write-out = "\\n__HTTP_CODE__%{http_code}"',
  ];
  for (const [k, v] of Object.entries(headers)) {
    const cleanVal = v.replace(/[\r\n"]/g, '');
    configLines.push(`header = "${k}: ${cleanVal}"`);
  }
  try {
    const res = await execSshRaw(server, 'curl -K - 2>/dev/null || true', {
      timeoutMs: 3800,
      stdinData: `${configLines.join('\n')}\n`,
      allowNonZero: true,
    });
    const out = res.stdout.toString('utf8');
    const codeMatch = out.match(/__HTTP_CODE__(\d+)\s*$/);
    const status = codeMatch ? Number(codeMatch[1]) : 0;
    const body = out.replace(/__HTTP_CODE__\d+\s*$/, '').trim();
    if (status === 0) {
      return { ok: false, status: 0, errorReason: 'SSH loopback curl failed' };
    }
    if (status < 200 || status >= 300) {
      return { ok: false, status, errorReason: `HTTP ${status}` };
    }
    try {
      return { ok: true, status, data: JSON.parse(body || '{}') as T };
    } catch {
      return { ok: false, status, errorReason: 'Invalid JSON response' };
    }
  } catch (err) {
    return { ok: false, status: 0, errorReason: err instanceof Error ? err.message : 'SSH loopback error' };
  }
}

function parseAdGuardTopList(raw: unknown): AdGuardTopItem[] {
  if (!Array.isArray(raw)) return [];
  const items: AdGuardTopItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    for (const [name, count] of Object.entries(entry as Record<string, unknown>)) {
      if (typeof count === 'number' && !Number.isNaN(count)) {
        items.push({ name, count });
      }
    }
  }
  return items.slice(0, 6);
}

interface AdGuardStatusPayload {
  version?: string;
  dns_port?: number;
  protection_enabled?: boolean;
  running?: boolean;
}

interface AdGuardStatsPayload {
  num_dns_queries?: number;
  num_blocked_filtering?: number;
  num_replaced_safebrowsing?: number;
  num_replaced_parental?: number;
  avg_processing_time?: number;
  top_queried_domains?: Array<Record<string, number>>;
  top_blocked_domains?: Array<Record<string, number>>;
  top_clients?: Array<Record<string, number>>;
  dns_queries?: number[];
  blocked_filtering?: number[];
}

interface AdGuardDnsInfoPayload {
  ratelimit?: number;
  upstream_dns?: string[];
}

async function fetchAdGuardBundle(
  baseUrl: string,
  altUrl: string | undefined,
  headers: Record<string, string>,
  server?: ServerConfig,
): Promise<{
  statusRes: { ok: boolean; status: number; errorReason?: string; data?: AdGuardStatusPayload };
  statsRes: { ok: boolean; status: number; errorReason?: string; data?: AdGuardStatsPayload };
  dnsInfoRes: { ok: boolean; status: number; errorReason?: string; data?: AdGuardDnsInfoPayload };
}> {
  const tryBase = async (root: string) =>
    Promise.all([
      fetchJsonWithTimeout<AdGuardStatusPayload>(`${root}/control/status`, headers, 2000),
      fetchJsonWithTimeout<AdGuardStatsPayload>(`${root}/control/stats`, headers, 2000),
      fetchJsonWithTimeout<AdGuardDnsInfoPayload>(`${root}/control/dns_info`, headers, 2000),
    ]);

  let [statusRes, statsRes, dnsInfoRes] = await tryBase(baseUrl);
  if (statusRes.status === 0 && altUrl && altUrl.replace(/\/$/, '') !== baseUrl) {
    [statusRes, statsRes, dnsInfoRes] = await tryBase(altUrl.replace(/\/$/, ''));
  }
  if (statusRes.status === 0 && server?.ssh?.enabled) {
    try {
      const parsed = new URL(baseUrl);
      const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
      [statusRes, statsRes, dnsInfoRes] = await Promise.all([
        fetchJsonViaLoopbackSsh<AdGuardStatusPayload>(server, port, '/control/status', headers),
        fetchJsonViaLoopbackSsh<AdGuardStatsPayload>(server, port, '/control/stats', headers),
        fetchJsonViaLoopbackSsh<AdGuardDnsInfoPayload>(server, port, '/control/dns_info', headers),
      ]);
    } catch {
      // Ignore malformed baseUrl
    }
  }

  return { statusRes, statsRes, dnsInfoRes };
}

export async function collectAdGuardSnapshot(
  config: HomelabConfig,
  containers: ContainerInfo[],
  hosts: Record<string, HostTelemetry> = {},
  discoveredApps: AppConfig[] = [],
): Promise<AdGuardStatsSnapshot | undefined> {
  const now = new Date().toISOString();
  const allApps = [...config.apps, ...discoveredApps];
  const matchedApp = allApps.find(
    (a) =>
      a.insightConfig?.type === 'adguard' ||
      /adguard/i.test(`${a.id} ${a.containerName || ''} ${a.name}`),
  );
  const rawUrl = config.integrations.adguardUrl || matchedApp?.url;
  if (!rawUrl) return undefined;

  const serverId = matchedApp?.serverId || 'home-ts';
  const server = config.servers.find((s) => s.id === serverId);
  const baseUrl = rawUrl.replace(/\/$/, '');
  const { username, password } = matchedApp
    ? resolveAppCredentials(matchedApp, 'ADGUARD_USERNAME', 'ADGUARD_PASSWORD')
    : getSecretCredentials('ADGUARD_USERNAME', 'ADGUARD_PASSWORD');
  const headers = getBasicAuthHeader(username, password);
  const hasCreds = Boolean(username && password);

  const { statusRes, statsRes, dnsInfoRes } = await fetchAdGuardBundle(
    baseUrl,
    matchedApp?.altUrl,
    headers,
    server,
  );

  if (!statusRes.ok && (statusRes.status === 401 || statusRes.status === 403)) {
    return {
      appId: matchedApp?.id || 'adguardhome',
      serverId,
      url: matchedApp?.url || baseUrl,
      status: 'auth-needed',
      summary: hasCreds
        ? 'AdGuard credentials rejected (HTTP 401)'
        : 'Set ADGUARD_USERNAME / ADGUARD_PASSWORD for live DNS stats',
      updatedAt: now,
    };
  }

  if (statusRes.ok || statsRes.ok) {
    const totalQueries = statsRes.data?.num_dns_queries ?? 0;
    const blockedFiltering = statsRes.data?.num_blocked_filtering ?? 0;
    const blockedPercent =
      totalQueries > 0 ? Number(((blockedFiltering / totalQueries) * 100).toFixed(1)) : 0;
    const rawAvg = statsRes.data?.avg_processing_time ?? 0;
    const avgProcessingMs =
      rawAvg > 0 ? Number((rawAvg < 1 ? rawAvg * 1000 : rawAvg).toFixed(1)) : undefined;
    const ratelimit = dnsInfoRes.data?.ratelimit;
    const ratelimitWarning =
      typeof ratelimit === 'number' && ratelimit > 0
        ? `Ratelimit is ${ratelimit}/s — set ratelimit: 0 to avoid throttling Docker bridge NAT DNS queries`
        : undefined;

    return {
      appId: matchedApp?.id || 'adguardhome',
      serverId,
      url: matchedApp?.url || baseUrl,
      status: statusRes.data?.protection_enabled === false ? 'degraded' : 'ok',
      summary: `${totalQueries.toLocaleString()} queries · ${blockedPercent}% blocked${avgProcessingMs !== undefined ? ` · ${avgProcessingMs}ms avg` : ''}`,
      protectionEnabled: statusRes.data?.protection_enabled,
      running: statusRes.data?.running,
      version: statusRes.data?.version,
      dnsPort: statusRes.data?.dns_port,
      ratelimit,
      ratelimitWarning,
      totalQueries,
      blockedFiltering,
      blockedPercent,
      replacedSafebrowsing: statsRes.data?.num_replaced_safebrowsing,
      replacedParental: statsRes.data?.num_replaced_parental,
      avgProcessingMs,
      topQueriedDomains: parseAdGuardTopList(statsRes.data?.top_queried_domains),
      topBlockedDomains: parseAdGuardTopList(statsRes.data?.top_blocked_domains),
      topClients: parseAdGuardTopList(statsRes.data?.top_clients),
      upstreamServers: dnsInfoRes.data?.upstream_dns?.slice(0, 6),
      dnsQueriesSeries: Array.isArray(statsRes.data?.dns_queries)
        ? statsRes.data.dns_queries.slice(-24)
        : undefined,
      blockedSeries: Array.isArray(statsRes.data?.blocked_filtering)
        ? statsRes.data.blocked_filtering.slice(-24)
        : undefined,
      updatedAt: now,
    };
  }

  const hostOnline = hosts[serverId]?.online;
  const linked = matchedApp?.containerName
    ? containers.find((c) => c.serverId === serverId && c.name === matchedApp.containerName)
    : containers.find((c) => c.serverId === serverId && /adguard/i.test(c.name));

  return {
    appId: matchedApp?.id || 'adguardhome',
    serverId,
    url: matchedApp?.url || baseUrl,
    status: hostOnline === false ? 'offline' : linked?.state === 'running' ? 'degraded' : 'offline',
    summary: !hasCreds
      ? 'Set ADGUARD_USERNAME / ADGUARD_PASSWORD for live DNS stats'
      : statusRes.errorReason || 'AdGuard Home API unreachable',
    updatedAt: now,
  };
}

export async function collectSyncthingSnapshot(
  config: HomelabConfig,
  containers: ContainerInfo[],
  hosts: Record<string, HostTelemetry> = {},
  discoveredApps: AppConfig[] = [],
): Promise<SyncthingStatsSnapshot | undefined> {
  const now = new Date().toISOString();
  const allApps = [...config.apps, ...discoveredApps];
  const matchedApp = allApps.find(
    (a) =>
      a.insightConfig?.type === 'syncthing' ||
      /syncthing/i.test(`${a.id} ${a.containerName || ''} ${a.name}`),
  );
  const edgeHost = Object.values(hosts).find((h) => h.android?.syncthingRunning !== undefined);
  const rawUrl = config.integrations.syncthingUrl || matchedApp?.url;
  const serverId = matchedApp?.serverId || edgeHost?.serverId || config.servers[0]?.id || 'oci-arm-ts';
  const server = config.servers.find((s) => s.id === serverId);
  const edgeSyncRunning = edgeHost?.android?.syncthingRunning;
  const edgeServerName = edgeHost
    ? config.servers.find((s) => s.id === edgeHost.serverId)?.name || edgeHost.serverId
    : undefined;

  if (!rawUrl) {
    if (edgeHost) {
      return {
        appId: 'syncthing',
        serverId: edgeHost.serverId,
        nodeName: edgeServerName || edgeHost.serverId,
        status: edgeSyncRunning ? 'ok' : 'offline',
        summary: edgeSyncRunning ? 'Edge Syncthing active' : 'Edge Syncthing not detected',
        connectedDevices: edgeSyncRunning ? 1 : 0,
        totalDevices: 1,
        outOfSyncItems: 0,
        folders: [],
        devices: [],
        edgeSyncRunning,
        edgeSyncTarget: edgeServerName,
        updatedAt: now,
      };
    }
    return undefined;
  }

  const baseUrl = rawUrl.replace(/\/$/, '');
  const apiKey =
    (matchedApp ? resolveApiKey(matchedApp) : undefined) || getSecretValue('SYNCTHING_API_KEY');
  const headers: Record<string, string> = apiKey ? { 'X-API-Key': apiKey } : {};

  const fetchSt = async <T>(apiPath: string) => {
    const primary = await fetchJsonWithTimeout<T>(`${baseUrl}${apiPath}`, headers, 2000);
    if (primary.status !== 0) return primary;
    if (matchedApp?.altUrl && matchedApp.altUrl.replace(/\/$/, '') !== baseUrl) {
      const alt = await fetchJsonWithTimeout<T>(`${matchedApp.altUrl.replace(/\/$/, '')}${apiPath}`, headers, 2000);
      if (alt.status !== 0) return alt;
    }
    if (server?.ssh?.enabled) {
      try {
        const parsed = new URL(baseUrl);
        const port = Number(parsed.port) || 8384;
        return await fetchJsonViaLoopbackSsh<T>(server, port, apiPath, headers);
      } catch {
        // ignore
      }
    }
    return primary;
  };

  const health = await fetchSt<{ status?: string }>('/rest/noauth/health');

  if (!apiKey) {
    return {
      appId: matchedApp?.id || 'syncthing',
      serverId,
      nodeName: server?.name || serverId,
      url: baseUrl,
      status: health.ok ? 'auth-needed' : hosts[serverId]?.online === false ? 'offline' : 'degraded',
      summary: health.ok
        ? 'Engine OK · set SYNCTHING_API_KEY for folder & device telemetry'
        : health.errorReason || 'Syncthing unreachable',
      connectedDevices: 0,
      totalDevices: 0,
      outOfSyncItems: 0,
      folders: [],
      devices: [],
      edgeSyncRunning,
      edgeSyncTarget: edgeServerName,
      updatedAt: now,
    };
  }

  const [statusRes, versionRes, connRes, foldersRes, devicesRes] = await Promise.all([
    fetchSt<{ myID?: string; uptime?: number }>('/rest/system/status'),
    fetchSt<{ version?: string }>('/rest/system/version'),
    fetchSt<{
      connections?: Record<
        string,
        { connected?: boolean; address?: string; paused?: boolean; clientVersion?: string }
      >;
    }>('/rest/system/connections'),
    fetchSt<Array<{ id: string; label?: string; path?: string; paused?: boolean }>>('/rest/config/folders'),
    fetchSt<Array<{ deviceID: string; name?: string; paused?: boolean }>>('/rest/config/devices'),
  ]);

  if (!statusRes.ok && (statusRes.status === 401 || statusRes.status === 403)) {
    return {
      appId: matchedApp?.id || 'syncthing',
      serverId,
      nodeName: server?.name || serverId,
      url: baseUrl,
      status: 'auth-needed',
      summary: 'Invalid SYNCTHING_API_KEY (HTTP 403)',
      connectedDevices: 0,
      totalDevices: 0,
      outOfSyncItems: 0,
      folders: [],
      devices: [],
      edgeSyncRunning,
      edgeSyncTarget: edgeServerName,
      updatedAt: now,
    };
  }

  const rawFolders = Array.isArray(foldersRes.data) ? foldersRes.data : [];
  const rawDevices = Array.isArray(devicesRes.data) ? devicesRes.data : [];
  const myId = statusRes.data?.myID;
  const connMap = connRes.data?.connections || {};

  const folderResults = await Promise.all(
    rawFolders.slice(0, 10).map(async (f): Promise<SyncthingFolderStatus> => {
      const [compRes, stRes] = await Promise.all([
        fetchSt<{
          completion?: number;
          needItems?: number;
          needBytes?: number;
          globalItems?: number;
          localItems?: number;
        }>(`/rest/db/completion?folder=${encodeURIComponent(f.id)}`),
        fetchSt<{
          state?: string;
          globalFiles?: number;
          localFiles?: number;
          needFiles?: number;
          needBytes?: number;
        }>(`/rest/db/status?folder=${encodeURIComponent(f.id)}`),
      ]);
      const completion =
        typeof compRes.data?.completion === 'number'
          ? Math.round(compRes.data.completion * 10) / 10
          : 100;
      const needItems = stRes.data?.needFiles ?? compRes.data?.needItems ?? 0;
      return {
        id: f.id,
        label: f.label || f.id,
        state: f.paused ? 'paused' : stRes.data?.state || 'idle',
        completionPercent: completion,
        needItems,
        needBytes: stRes.data?.needBytes ?? compRes.data?.needBytes,
        globalFiles: stRes.data?.globalFiles ?? compRes.data?.globalItems,
        localFiles: stRes.data?.localFiles ?? compRes.data?.localItems,
        path: f.path,
      };
    }),
  );

  const devices: SyncthingDeviceStatus[] = rawDevices
    .filter((d) => d.deviceID && d.deviceID !== myId)
    .map((d) => {
      const c = connMap[d.deviceID];
      return {
        deviceId: d.deviceID,
        name: d.name || d.deviceID.slice(0, 7),
        connected: Boolean(c?.connected),
        address: c?.address || undefined,
        paused: Boolean(d.paused || c?.paused),
        clientVersion: c?.clientVersion,
      };
    });

  const connectedDevices = devices.filter((d) => d.connected).length;
  const totalDevices = devices.length;
  const outOfSyncItems = folderResults.reduce((acc, f) => acc + (f.needItems ?? 0), 0);
  const overallCompletionPercent =
    folderResults.length > 0
      ? Number(
          (
            folderResults.reduce((sum, f) => sum + f.completionPercent, 0) / folderResults.length
          ).toFixed(1),
        )
      : health.ok
        ? 100
        : undefined;

  const isUp = statusRes.ok || health.ok;
  const linked = matchedApp?.containerName
    ? containers.find((c) => c.serverId === serverId && c.name === matchedApp.containerName)
    : containers.find((c) => c.serverId === serverId && /syncthing/i.test(c.name));

  return {
    appId: matchedApp?.id || 'syncthing',
    serverId,
    nodeName: server?.name || serverId,
    url: baseUrl,
    status: !isUp
      ? hosts[serverId]?.online === false
        ? 'offline'
        : linked?.state === 'running'
          ? 'degraded'
          : 'offline'
      : outOfSyncItems > 0 || (overallCompletionPercent !== undefined && overallCompletionPercent < 100)
        ? 'degraded'
        : 'ok',
    summary: !isUp
      ? statusRes.errorReason || health.errorReason || 'Syncthing API unreachable'
      : `${connectedDevices}/${totalDevices} peers connected · ${overallCompletionPercent ?? 100}% synced${outOfSyncItems > 0 ? ` (${outOfSyncItems} pending)` : ''}`,
    myId,
    version: versionRes.data?.version,
    uptimeSec: statusRes.data?.uptime,
    connectedDevices,
    totalDevices,
    overallCompletionPercent,
    outOfSyncItems,
    folders: folderResults,
    devices,
    edgeSyncRunning,
    edgeSyncTarget: edgeServerName,
    updatedAt: now,
  };
}

export async function collectSingleAppInsight(
  app: AppConfig,
  containers: ContainerInfo[],
  hosts: Record<string, HostTelemetry> = {},
  appHealth: Record<string, AppHealthStatus> = {},
  server?: ServerConfig,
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
        const authRes = await probeHttpEndpoint(`${baseUrl}/api/collections/users/auth-with-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identity: email, password }),
          timeoutMs: 1800,
          readBody: true,
          allowSelfSignedFallback: true,
        });
        if (authRes.status === 0) {
          beszelAuthError = authRes.errorMessage || 'Beszel auth request failed';
        } else if (authRes.ok) {
          try {
            const authData = JSON.parse(authRes.bodyText || '{}') as { token?: string };
            if (authData.token) {
              tokenHeader = { Authorization: authData.token };
            } else {
              beszelAuthError = 'Beszel auth token missing';
            }
          } catch {
            beszelAuthError = 'Beszel auth invalid JSON';
          }
        } else {
          beszelAuthError = `HTTP ${authRes.status} on Beszel auth`;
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

    if (kind === 'adguard') {
      const { username, password } = resolveAppCredentials(
        app,
        'ADGUARD_USERNAME',
        'ADGUARD_PASSWORD',
      );
      const authHeaders = getBasicAuthHeader(username, password);
      const { statusRes, statsRes, dnsInfoRes } = await fetchAdGuardBundle(
        baseUrl,
        app.altUrl,
        authHeaders,
        server,
      );
      if (statusRes.ok || statsRes.ok) {
        const queries = statsRes.data?.num_dns_queries ?? 0;
        const blocked = statsRes.data?.num_blocked_filtering ?? 0;
        const pct = queries > 0 ? ((blocked / queries) * 100).toFixed(1) : '0.0';
        const rawAvg = statsRes.data?.avg_processing_time ?? 0;
        const avgMs = rawAvg > 0 ? `${(rawAvg < 1 ? rawAvg * 1000 : rawAvg).toFixed(1)}ms` : '—';
        const rl = dnsInfoRes.data?.ratelimit;
        return {
          appId: app.id,
          status: statusRes.data?.protection_enabled === false ? 'degraded' : 'ok',
          summary: `${queries.toLocaleString()} queries · ${pct}% blocked · ${avgMs}`,
          metrics: [
            { label: 'Queries', value: queries.toLocaleString() },
            { label: 'Blocked', value: `${pct}%` },
            { label: 'Latency', value: avgMs },
            ...(rl !== undefined ? [{ label: 'Ratelimit', value: `${rl}/s` }] : []),
          ],
          updatedAt: now,
        };
      }
      if (statusRes.status === 401 || statusRes.status === 403) {
        return {
          appId: app.id,
          status: 'auth-needed',
          summary:
            username && password
              ? 'AdGuard credentials rejected (HTTP 401)'
              : 'Set ADGUARD_USERNAME/PASSWORD for live DNS stats',
          metrics: [],
          updatedAt: now,
        };
      }
      lastApiFailure = statusRes.errorReason || statsRes.errorReason;
    }

    if (kind === 'frigate') {
      const fetchFrigate = async <T>(apiPath: string) => {
        const primary = await fetchJsonWithTimeout<T>(`${baseUrl}${apiPath}`, {}, 2000);
        if (primary.status !== 0) return primary;
        if (app.altUrl && app.altUrl.replace(/\/$/, '') !== baseUrl) {
          const alt = await fetchJsonWithTimeout<T>(`${app.altUrl.replace(/\/$/, '')}${apiPath}`, {}, 2000);
          if (alt.status !== 0) return alt;
        }
        if (server?.ssh?.enabled) {
          try {
            const parsed = new URL(baseUrl);
            const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
            return await fetchJsonViaLoopbackSsh<T>(server, port, apiPath);
          } catch {
            // ignore invalid baseUrl
          }
        }
        return primary;
      };
      const stats = await fetchFrigate<{
        cameras?: Record<string, { camera_fps?: number; process_fps?: number; connection_quality?: string }>;
        detectors?: Record<string, { inference_speed?: number }>;
      }>('/api/stats');
      if (stats.ok && stats.data) {
        const cams = Object.values(stats.data.cameras || {});
        const total = cams.length;
        const live = cams.filter((c) => (c.camera_fps ?? 0) > 0 && c.connection_quality !== 'unusable').length;
        const avgFps =
          total > 0
            ? (cams.reduce((sum, c) => sum + (c.camera_fps ?? 0), 0) / total).toFixed(1)
            : '0.0';
        const infSpeeds = Object.values(stats.data.detectors || {})
          .map((d) => d.inference_speed)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const infLabel = infSpeeds.length > 0 ? `${Math.round(infSpeeds[0])}ms` : undefined;
        const degraded = total > 0 && live < total;
        return {
          appId: app.id,
          status: degraded ? 'degraded' : 'ok',
          summary:
            total === 0
              ? 'Frigate online · 0 cameras configured'
              : degraded
                ? `${live}/${total} cams live · avg ${avgFps} fps`
                : `${live}/${total} cams live · ${avgFps} fps${infLabel ? ` · ${infLabel}` : ''}`,
          metrics: [
            { label: 'Cameras', value: `${live}/${total}` },
            { label: 'Avg FPS', value: avgFps },
            ...(infLabel ? [{ label: 'Inference', value: infLabel }] : []),
          ],
          updatedAt: now,
        };
      }
      if (stats.status === 401 || stats.status === 403) {
        return {
          appId: app.id,
          status: 'auth-needed',
          summary: 'Frigate stats endpoint requires authentication',
          metrics: [],
          updatedAt: now,
        };
      }
      lastApiFailure = stats.errorReason;
    }

    if (kind === 'watchyourlan') {
      const fetchWyl = async <T>(apiPath: string) => {
        const primary = await fetchJsonWithTimeout<T>(`${baseUrl}${apiPath}`, {}, 2000);
        if (primary.status !== 0) return primary;
        if (app.altUrl && app.altUrl.replace(/\/$/, '') !== baseUrl) {
          const alt = await fetchJsonWithTimeout<T>(`${app.altUrl.replace(/\/$/, '')}${apiPath}`, {}, 2000);
          if (alt.status !== 0) return alt;
        }
        if (server?.ssh?.enabled) {
          try {
            const parsed = new URL(baseUrl);
            const port = Number(parsed.port) || 8840;
            return await fetchJsonViaLoopbackSsh<T>(server, port, apiPath);
          } catch {
            // ignore invalid baseUrl
          }
        }
        return primary;
      };
      const hostsRes = await fetchWyl<Array<{ Now?: number; Known?: number }>>('/api/all');
      if (hostsRes.ok && Array.isArray(hostsRes.data)) {
        const total = hostsRes.data.length;
        const online = hostsRes.data.filter((h) => h.Now === 1).length;
        const known = hostsRes.data.filter((h) => h.Known === 1).length;
        const unknown = Math.max(0, total - known);
        return {
          appId: app.id,
          status: 'ok',
          summary: `${online}/${total} online · ${known} known · ${unknown} unknown`,
          metrics: [
            { label: 'Online', value: `${online}/${total}` },
            { label: 'Known', value: String(known) },
            { label: 'Unknown', value: String(unknown) },
          ],
          updatedAt: now,
        };
      }
      lastApiFailure = hostsRes.errorReason;
    }

    if (kind === 'syncthing') {
      const stKey = apiKey || getSecretValue('SYNCTHING_API_KEY');
      const fetchStApp = async <T>(apiPath: string, headers: Record<string, string> = {}) => {
        const primary = await fetchJsonWithTimeout<T>(`${baseUrl}${apiPath}`, headers, 2000);
        if (primary.status !== 0) return primary;
        if (app.altUrl && app.altUrl.replace(/\/$/, '') !== baseUrl) {
          const alt = await fetchJsonWithTimeout<T>(`${app.altUrl.replace(/\/$/, '')}${apiPath}`, headers, 2000);
          if (alt.status !== 0) return alt;
        }
        if (server?.ssh?.enabled) {
          try {
            const parsed = new URL(baseUrl);
            const port = Number(parsed.port) || 8384;
            return await fetchJsonViaLoopbackSsh<T>(server, port, apiPath, headers);
          } catch {
            // ignore invalid baseUrl
          }
        }
        return primary;
      };
      const health = await fetchStApp<{ status?: string }>('/rest/noauth/health');
      if (stKey) {
        const stHeaders = { 'X-API-Key': stKey };
        const [conn, folders] = await Promise.all([
          fetchStApp<{ connections?: Record<string, { connected?: boolean }> }>(
            '/rest/system/connections',
            stHeaders,
          ),
          fetchStApp<Array<{ id: string }>>('/rest/config/folders', stHeaders),
        ]);
        const folderList = Array.isArray(folders.data) ? folders.data : [];
        let completionPct: number | undefined;
        let needTotal = 0;
        if (folderList.length > 0) {
          const comps = await Promise.all(
            folderList.slice(0, 10).map((f) =>
              fetchStApp<{ completion?: number; needItems?: number }>(
                `/rest/db/completion?folder=${encodeURIComponent(f.id)}`,
                stHeaders,
              ),
            ),
          );
          const valid = comps.filter((c) => typeof c.data?.completion === 'number');
          if (valid.length > 0) {
            completionPct =
              Math.round(
                (valid.reduce((sum, c) => sum + (c.data!.completion ?? 0), 0) / valid.length) * 10,
              ) / 10;
          }
          needTotal = comps.reduce((sum, c) => sum + (c.data?.needItems ?? 0), 0);
        }
        if (conn.ok || folders.ok || health.ok) {
          const peers = Object.values(conn.data?.connections || {});
          const connected = peers.filter((p) => p.connected).length;
          const total = peers.length;
          const pct = completionPct !== undefined ? `${completionPct}%` : '100%';
          const folderCount = Array.isArray(folders.data) ? folders.data.length : undefined;
          return {
            appId: app.id,
            status: needTotal > 0 ? 'degraded' : 'ok',
            summary: `${connected}/${total} peers · ${pct} synced`,
            metrics: [
              { label: 'Peers', value: `${connected}/${total}` },
              { label: 'Synced', value: pct },
              ...(folderCount !== undefined ? [{ label: 'Folders', value: String(folderCount) }] : []),
            ],
            updatedAt: now,
          };
        }
      }
      if (health.ok) {
        return {
          appId: app.id,
          status: 'ok',
          summary: `Sync engine ${health.data?.status || 'OK'}`,
          metrics: [{ label: 'Engine', value: health.data?.status || 'OK' }],
          updatedAt: now,
        };
      }
      lastApiFailure = health.errorReason;
    }

    if (kind === 'qbittorrent') {
      let cookieHeader: Record<string, string> = {};
      let loginError: string | undefined;
      const { username: user, password: pass } = resolveAppCredentials(app, 'QBIT_USERNAME', 'QBIT_PASSWORD');
      if (user && pass) {
        const loginRes = await probeHttpEndpoint(`${baseUrl}/api/v2/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ username: user, password: pass }).toString(),
          timeoutMs: 1800,
          readBody: true,
          allowSelfSignedFallback: true,
        });
        const loginBody = (loginRes.bodyText || '').trim();
        const rawCookie = loginRes.headers
          ? loginRes.headers instanceof Headers
            ? loginRes.headers.get('set-cookie')
            : loginRes.headers['set-cookie']?.[0]
          : undefined;
        if (loginRes.status === 0) {
          loginError = loginRes.errorMessage || 'qBittorrent auth request failed';
        } else if (!loginRes.ok || loginBody === 'Fails.') {
          loginError = loginRes.ok
            ? 'qBittorrent auth error (invalid credentials)'
            : `qBittorrent auth error (HTTP ${loginRes.status})`;
        } else if (rawCookie) {
          cookieHeader = { Cookie: rawCookie.split(';')[0] };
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
  servers: ReadonlyArray<ServerConfig> = [],
): Promise<Record<string, AppInsight>> {
  const serverById = new Map(servers.map((s) => [s.id, s]));
  const entries = await Promise.all(
    apps.map((app) => collectSingleAppInsight(app, containers, hosts, appHealth, serverById.get(app.serverId))),
  );
  const out: Record<string, AppInsight> = {};
  for (const item of entries) {
    out[item.appId] = item;
  }
  return out;
}
