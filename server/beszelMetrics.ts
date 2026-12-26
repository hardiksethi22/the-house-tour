import type {
  DiskMountHealth,
  HomelabConfig,
  HostTelemetry,
  ServerConfig,
} from '../shared/types.js';
import { probeHttpEndpoint } from './httpProbe.js';
import { getSecretCredentials, getSecretValue } from './secrets.js';

export interface BeszelSystemRecord {
  id: string;
  name?: string;
  host?: string;
  status?: string;
  info?: {
    u?: number;
    cpu?: number;
    mp?: number;
    dp?: number;
    dt?: number;
    la?: number[];
    bat?: number[];
  };
  updated?: string;
}

export interface BeszelStatsRecord {
  system: string;
  created?: string;
  stats?: {
    cpu?: number;
    m?: number;
    mu?: number;
    mp?: number;
    s?: number;
    su?: number;
    d?: number;
    du?: number;
    dp?: number;
    dt?: number;
    t?: Record<string, number> | number;
    bat?: number[];
    la?: number[];
  };
}

const BESZEL_CACHE_TTL_MS = 5000;
let cachedToken: { cacheKey: string; token: string } | null = null;
let cachedSnapshot: {
  cacheKey: string;
  fetchedAt: number;
  systems: BeszelSystemRecord[];
  statsBySystemId: Map<string, BeszelStatsRecord>;
} | null = null;

export function clearBeszelMetricsCache(): void {
  cachedToken = null;
  cachedSnapshot = null;
}

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`);
  return `up ${parts.join(' ')}`;
}

function resolveBeszelEndpointAndCreds(config: HomelabConfig): {
  baseUrl: string;
  email: string;
  password: string;
} | null {
  const beszelApp = config.apps.find(
    (a) => a.insightConfig?.type === 'beszel' || a.id === 'beszel',
  );
  const rawUrl = config.integrations.beszelUrl || beszelApp?.url;
  if (!rawUrl) return null;

  const base = getSecretCredentials(
    'BESZEL_EMAIL',
    'BESZEL_PASSWORD',
    beszelApp?.insightConfig?.username,
  );
  const explicitPass = beszelApp?.insightConfig?.passwordEnv
    ? getSecretValue(beszelApp.insightConfig.passwordEnv)
    : undefined;
  const email = base.username?.trim();
  const password = (explicitPass?.trim() || base.password)?.trim();
  if (!email || !password) return null;

  return {
    baseUrl: rawUrl.replace(/\/+$/, ''),
    email,
    password,
  };
}

async function authenticateBeszel(baseUrl: string, email: string, password: string): Promise<string | null> {
  const res = await probeHttpEndpoint(`${baseUrl}/api/collections/users/auth-with-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity: email, password }),
    timeoutMs: 2000,
    readBody: true,
    allowSelfSignedFallback: true,
  });
  if (!res.ok) return null;
  try {
    const body = JSON.parse(res.bodyText || '{}') as { token?: string };
    return body.token || null;
  } catch {
    return null;
  }
}

async function fetchBeszelCollections(config: HomelabConfig): Promise<{
  systems: BeszelSystemRecord[];
  statsBySystemId: Map<string, BeszelStatsRecord>;
} | null> {
  const creds = resolveBeszelEndpointAndCreds(config);
  if (!creds) return null;

  const cacheKey = `${creds.baseUrl}|${creds.email}`;
  const now = Date.now();
  if (
    cachedSnapshot &&
    cachedSnapshot.cacheKey === cacheKey &&
    now - cachedSnapshot.fetchedAt < BESZEL_CACHE_TTL_MS
  ) {
    return {
      systems: cachedSnapshot.systems,
      statsBySystemId: cachedSnapshot.statsBySystemId,
    };
  }

  let token = cachedToken?.cacheKey === cacheKey ? cachedToken.token : null;
  if (!token) {
    token = await authenticateBeszel(creds.baseUrl, creds.email, creds.password);
    if (!token) return null;
    cachedToken = { cacheKey, token };
  }

  const fetchWithAuth = async (authToken: string) => {
    const [sysRes, statsRes] = await Promise.all([
      probeHttpEndpoint(`${creds.baseUrl}/api/collections/systems/records?perPage=30`, {
        headers: { Authorization: authToken },
        timeoutMs: 2000,
        readBody: true,
        allowSelfSignedFallback: true,
      }),
      probeHttpEndpoint(`${creds.baseUrl}/api/collections/system_stats/records?perPage=30&sort=-created`, {
        headers: { Authorization: authToken },
        timeoutMs: 2000,
        readBody: true,
        allowSelfSignedFallback: true,
      }),
    ]);
    return { sysRes, statsRes };
  };

  let { sysRes, statsRes } = await fetchWithAuth(token);
  if (sysRes.status === 401 || sysRes.status === 403) {
    cachedToken = null;
    const fresh = await authenticateBeszel(creds.baseUrl, creds.email, creds.password);
    if (!fresh) return null;
    cachedToken = { cacheKey, token: fresh };
    ({ sysRes, statsRes } = await fetchWithAuth(fresh));
  }

  if (!sysRes.ok) return null;
  let sysJson: { items?: BeszelSystemRecord[] };
  try {
    sysJson = JSON.parse(sysRes.bodyText || '{}') as { items?: BeszelSystemRecord[] };
  } catch {
    return null;
  }
  const systems = Array.isArray(sysJson.items) ? sysJson.items : [];

  const statsBySystemId = new Map<string, BeszelStatsRecord>();
  if (statsRes.ok) {
    try {
      const statsJson = JSON.parse(statsRes.bodyText || '{}') as { items?: BeszelStatsRecord[] };
      for (const item of statsJson.items || []) {
        if (item.system && !statsBySystemId.has(item.system)) {
          statsBySystemId.set(item.system, item);
        }
      }
    } catch {
      // ignore invalid stats JSON
    }
  }

  cachedSnapshot = { cacheKey, fetchedAt: Date.now(), systems, statsBySystemId };
  return { systems, statsBySystemId };
}

function matchBeszelSystem(
  server: ServerConfig,
  systems: BeszelSystemRecord[],
): BeszelSystemRecord | undefined {
  const byIp = systems.find(
    (s) =>
      s.host === server.tailscaleIp ||
      (server.lanIp && s.host === server.lanIp) ||
      (server.ssh?.host && s.host === server.ssh.host),
  );
  if (byIp) return byIp;

  const aliases = [server.id, server.name, server.hostname]
    .map((v) => v.toLowerCase())
    .filter(Boolean);
  return systems.find((s) => {
    const sysName = (s.name || '').toLowerCase();
    return aliases.some((a) => sysName === a || sysName.includes(a));
  });
}

function extractTemperature(
  stats?: BeszelStatsRecord['stats'],
  info?: BeszelSystemRecord['info'],
): number | undefined {
  if (typeof info?.dt === 'number' && info.dt > 0) {
    return Number(info.dt.toFixed(1));
  }
  if (typeof stats?.dt === 'number' && stats.dt > 0) {
    return Number(stats.dt.toFixed(1));
  }
  if (typeof stats?.t === 'number' && stats.t > 0) {
    return Number(stats.t.toFixed(1));
  }
  if (stats?.t && typeof stats.t === 'object') {
    const entries = Object.entries(stats.t).filter(([, v]) => typeof v === 'number' && v > 0);
    if (entries.length > 0) {
      const preferred =
        entries.find(([k]) => /package|cpu|soc|core|battery/i.test(k)) ?? entries[0];
      return Number(preferred[1].toFixed(1));
    }
  }
  return undefined;
}

export function applyBeszelFallbackToHost(
  server: ServerConfig,
  host: HostTelemetry,
  systems: BeszelSystemRecord[],
  statsBySystemId: Map<string, BeszelStatsRecord>,
): HostTelemetry {
  const needsFallback =
    host.cpuPercent === 0 &&
    host.memoryUsedGb === 0 &&
    !host.loadAvg &&
    (!host.online || Boolean(host.error));
  if (!needsFallback) return host;

  const sys = matchBeszelSystem(server, systems);
  if (!sys || sys.status !== 'up') return host;

  const st = statsBySystemId.get(sys.id)?.stats;
  const info = sys.info;

  const cpuVal = st?.cpu ?? info?.cpu ?? 0;
  const memTotalGb = Number((st?.m ?? (host.memoryTotalGb || server.specs.memoryGb)).toFixed(2));
  const memPct = Math.round(st?.mp ?? info?.mp ?? 0);
  const memUsedGb = Number(
    (st?.mu ?? (memTotalGb > 0 ? (memTotalGb * memPct) / 100 : 0)).toFixed(2),
  );

  const swapTotalGb = typeof st?.s === 'number' && st.s > 0 ? Number(st.s.toFixed(2)) : undefined;
  const swapUsedGb = typeof st?.su === 'number' && swapTotalGb ? Number(st.su.toFixed(2)) : undefined;

  const diskTotalGb =
    typeof st?.d === 'number' && st.d > 0
      ? Number(st.d.toFixed(1))
      : server.specs.diskGb;
  const diskPct = Math.round(st?.dp ?? info?.dp ?? 0);
  const diskUsedGb =
    typeof st?.du === 'number'
      ? Number(st.du.toFixed(1))
      : diskTotalGb !== undefined
        ? Number(((diskTotalGb * diskPct) / 100).toFixed(1))
        : undefined;

  const rawLoad = st?.la || info?.la;
  const loadAvg: [number, number, number] | undefined =
    Array.isArray(rawLoad) && rawLoad.length >= 3
      ? [Number(rawLoad[0]) || 0, Number(rawLoad[1]) || 0, Number(rawLoad[2]) || 0]
      : undefined;

  const batArr = st?.bat || info?.bat;
  const batteryPercent =
    Array.isArray(batArr) && typeof batArr[0] === 'number' && batArr[0] >= 0 && batArr[0] <= 100
      ? Math.round(batArr[0])
      : undefined;
  const batteryStatus =
    batteryPercent !== undefined && Array.isArray(batArr)
      ? batArr[1] === 4
        ? 'Full'
        : batArr[1] === 1 || batArr[1] === 2 || batArr[1] === 5
          ? 'Charging'
          : 'Battery'
      : undefined;

  const temperatureC = extractTemperature(st, info);
  const uptimeText =
    typeof info?.u === 'number' && info.u > 0
      ? `${formatUptime(info.u)} · via Beszel`
      : 'online · via Beszel';

  const disks: DiskMountHealth[] | undefined =
    host.disks && host.disks.length > 0
      ? host.disks
      : diskTotalGb !== undefined && diskUsedGb !== undefined
        ? [
            {
              filesystem: 'beszel-agent',
              mountpoint: server.metricsMode === 'ssh-termux' ? '/data' : '/',
              fsType: server.metricsMode === 'ssh-termux' ? 'android' : 'ext4',
              usedGb: diskUsedGb,
              totalGb: diskTotalGb,
              usedPercent: diskPct,
              health: diskPct >= 90 ? 'critical' : diskPct >= 78 ? 'warning' : 'healthy',
            },
          ]
        : undefined;

  const now = new Date().toISOString();
  return {
    ...host,
    online: true,
    source: 'live',
    error: undefined,
    connectionPath: host.connectionPath || 'fallback:beszel',
    lastUpdated: now,
    lastSeen: now,
    uptime: uptimeText,
    loadAvg,
    cpuPercent: Number(cpuVal.toFixed(1)),
    memoryUsedGb: memUsedGb,
    memoryTotalGb: memTotalGb,
    memoryPercent: memPct,
    swapUsedGb,
    swapTotalGb,
    diskUsedGb,
    diskTotalGb,
    diskPercent: diskPct,
    disks,
    temperatureC,
    batteryPercent,
    batteryStatus,
  };
}

export async function hydrateHostsViaBeszel(
  config: HomelabConfig,
  hosts: Record<string, HostTelemetry>,
): Promise<void> {
  const needsAny = config.servers.some((srv) => {
    const h = hosts[srv.id];
    return Boolean(
      h &&
        h.cpuPercent === 0 &&
        h.memoryUsedGb === 0 &&
        !h.loadAvg &&
        (!h.online || h.error),
    );
  });
  if (!needsAny) return;

  try {
    const col = await fetchBeszelCollections(config);
    if (!col || col.systems.length === 0) return;

    for (const srv of config.servers) {
      const current = hosts[srv.id];
      if (!current) continue;
      hosts[srv.id] = applyBeszelFallbackToHost(srv, current, col.systems, col.statsBySystemId);
    }
  } catch {
    // Keep original SSH/Docker telemetry if Beszel is unreachable
  }
}
