import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostAutoUpdateStatus,
  ServiceHealthState,
} from '../../../shared/types';

export interface ServiceHealthPresentation {
  state: ServiceHealthState;
  label: string;
  dotClass: string;
  badgeClass: string;
  reason: string;
  summary: string;
}

const AUTH_ERROR_RE =
  /auth error|auth failed|invalid credentials|http 401|http 403|beszel auth|api auth|\b401\b|\b403\b/i;

/**
 * Returns true when an app's telemetry insight signals missing or rejected credentials.
 */
export function isInsightAuthAttention(insight?: AppInsight): boolean {
  if (!insight) return false;
  if (insight.status === 'auth-needed') return true;
  return insight.status === 'degraded' && AUTH_ERROR_RE.test(insight.summary);
}

function resolveCardSummary(
  app: AppConfig,
  state: ServiceHealthState,
  reason: string,
  isDockerProbe: boolean,
  insight?: AppInsight,
  linkedContainer?: ContainerInfo,
): string {
  if (state === 'unreachable' || state === 'offline') {
    return reason || app.description || 'Service unavailable';
  }
  if (insight?.status === 'ok') {
    if (insight.metrics && insight.metrics.length > 0) {
      return insight.metrics
        .slice(0, 2)
        .map((m) => `${m.value} ${m.label.toLowerCase()}`)
        .join(' · ');
    }
    return insight.summary || app.description || reason;
  }
  if (isDockerProbe) {
    return app.description || linkedContainer?.status || 'Running via Docker';
  }
  if (state === 'basic') {
    return app.description || linkedContainer?.status || 'Service reachable';
  }
  if (state === 'degraded') {
    return insight?.summary || reason || app.description || 'Awaiting telemetry';
  }
  return app.description || insight?.summary || linkedContainer?.status || reason;
}

export function getServiceHealthPresentation(
  app: AppConfig,
  health?: AppHealthStatus,
  insight?: AppInsight,
  linkedContainer?: ContainerInfo,
  hostOnline?: boolean,
): ServiceHealthPresentation {
  const isDockerProbe =
    health?.probeSource === 'docker-fallback' || health?.probeSource === 'docker';
  let state: ServiceHealthState;
  let reason = health?.reason || '';

  if (health?.state) {
    state = health.state;
  } else if (hostOnline === false) {
    state = 'offline';
    reason = reason || 'Host offline';
  } else if (health?.reachable === false) {
    state = 'unreachable';
    reason = reason || 'Endpoint unreachable';
  } else if (health?.reachable === true) {
    if (isDockerProbe) {
      state = 'healthy';
      reason = reason || 'Healthy via Docker';
    } else if (insight?.status === 'auth-needed') {
      state = 'basic';
      reason = reason || insight.summary || 'Reachable · No API key';
    } else if (
      insight?.status === 'degraded' ||
      (app.insightConfig?.type && insight?.status !== 'ok')
    ) {
      state = 'degraded';
      reason = reason || insight?.summary || 'Awaiting telemetry response';
    } else {
      state = 'healthy';
      reason = reason || (health.statusCode ? `HTTP ${health.statusCode}` : 'Healthy');
    }
  } else if (linkedContainer) {
    state = linkedContainer.state === 'running' ? 'basic' : 'unreachable';
    reason = linkedContainer.status;
  } else {
    state = 'degraded';
    reason = 'Awaiting probe';
  }

  let resolvedReason: string;
  let label: string;
  let dotClass: string;
  let badgeClass: string;

  switch (state) {
    case 'healthy':
      label = 'Healthy';
      dotClass = 'bg-emerald-400';
      badgeClass = 'pill-ok';
      resolvedReason = reason || (isDockerProbe ? 'Healthy via Docker' : 'Reachable · Telemetry OK');
      break;
    case 'basic':
      label = 'No API';
      dotClass = 'bg-emerald-400';
      badgeClass = 'surface-chip ink-2';
      resolvedReason = reason || insight?.summary || 'HTTP reachable · Optional API key unset';
      break;
    case 'degraded':
      label = 'Degraded';
      dotClass = 'bg-amber-400 animate-pulse';
      badgeClass = 'pill-warn';
      resolvedReason = reason || insight?.summary || 'Reachable · Telemetry error';
      break;
    case 'unreachable':
      label = 'Unreachable';
      dotClass = 'bg-rose-500';
      badgeClass = 'pill-err';
      resolvedReason = reason || 'Connection failed';
      break;
    case 'offline':
    default:
      state = 'offline';
      label = 'Offline';
      dotClass = 'bg-zinc-500';
      badgeClass = 'surface-chip ink-3';
      resolvedReason = reason || 'Host offline';
      break;
  }

  return {
    state,
    label,
    dotClass,
    badgeClass,
    reason: resolvedReason,
    summary: resolveCardSummary(app, state, resolvedReason, isDockerProbe, insight, linkedContainer),
  };
}

/**
 * Formats host transport route (`direct`, `lan`, `jump:<id>`, `fallback:beszel`, `local`) into a crisp badge label.
 */
export function formatConnectionPathLabel(
  connectionPath?: string,
  fallbackJumpHost?: string,
): { label: string; isFallback: boolean } | null {
  if (connectionPath) {
    if (connectionPath === 'direct') return { label: 'Direct', isFallback: false };
    if (connectionPath === 'lan') return { label: 'LAN', isFallback: true };
    if (connectionPath === 'local') return { label: 'Local', isFallback: false };
    if (connectionPath === 'docker-tcp') return { label: 'Docker TCP', isFallback: true };
    if (connectionPath === 'fallback:beszel') return { label: 'Beszel Fallback', isFallback: true };
    if (connectionPath.startsWith('jump:')) {
      return { label: `Via ${connectionPath.slice(5)}`, isFallback: true };
    }
    return { label: connectionPath, isFallback: false };
  }
  if (fallbackJumpHost) {
    return { label: `Jump ${fallbackJumpHost}`, isFallback: true };
  }
  return null;
}

/**
 * Formats an ISO timestamp into a concise relative age string (e.g. "2m ago", "3h ago").
 */
export function formatRelativeTimestamp(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

/**
 * Resolves a concise badge label and Liquid Glass pill style for a host's auto-update state.
 */
export function getAutoUpdateBadge(autoUpdate: HostAutoUpdateStatus): {
  label: string;
  pillClass: string;
} {
  if (autoUpdate.timerActive === false || autoUpdate.status === 'error') {
    return {
      label: autoUpdate.timerActive === false ? 'timer off' : 'error',
      pillClass: 'pill-err',
    };
  }
  if (autoUpdate.status === 'partial' || autoUpdate.errorCount > 0) {
    return { label: `${autoUpdate.errorCount} error${autoUpdate.errorCount === 1 ? '' : 's'}`, pillClass: 'pill-warn' };
  }
  if (autoUpdate.status === 'scheduled') {
    return { label: 'scheduled', pillClass: 'surface-chip ink-2' };
  }
  if (autoUpdate.status === 'ok') {
    return {
      label: autoUpdate.updatedCount > 0 ? `${autoUpdate.updatedCount} updated` : 'up to date',
      pillClass: 'pill-ok',
    };
  }
  return { label: 'unknown', pillClass: 'surface-chip ink-3' };
}

/**
 * Formats an ISO UTC timestamp for weekly schedule / run displays.
 */
export function formatAutoUpdateUtc(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export interface MediaStackState {
  serverId: string;
  stack: string;
  total: number;
  running: number;
  killed: boolean;
}

/**
 * Summarizes `media-stack` compose state per server; treats a multi-container stack as
 * intentionally standby/killed when all containers are exited cleanly.
 */
export function getMediaStackStates(containers: ReadonlyArray<ContainerInfo>): MediaStackState[] {
  const byServer = new Map<string, ContainerInfo[]>();
  for (const c of containers) {
    if (c.project !== 'media-stack') continue;
    const list = byServer.get(c.serverId);
    if (list) list.push(c);
    else byServer.set(c.serverId, [c]);
  }
  const out: MediaStackState[] = [];
  for (const [serverId, items] of byServer.entries()) {
    const running = items.filter((c) => c.state === 'running').length;
    const killed = items.length >= 2 && running === 0 && items.every((c) => c.state === 'exited');
    out.push({ serverId, stack: 'media-stack', total: items.length, running, killed });
  }
  return out;
}

/**
 * Returns true when `container` belongs to a `media-stack` stopped via kill switch.
 */
export function isKilledMediaStackContainer(
  container: ContainerInfo | undefined,
  killedServerIds: ReadonlySet<string>,
): boolean {
  return Boolean(container && container.project === 'media-stack' && killedServerIds.has(container.serverId));
}

/**
 * Returns true when `app` links to a container inside a killed `media-stack`.
 */
export function isAppInKilledMediaStack(
  app: Pick<AppConfig, 'serverId' | 'containerName'>,
  containers: ReadonlyArray<ContainerInfo>,
  killedServerIds: ReadonlySet<string>,
): boolean {
  if (!app.containerName || killedServerIds.size === 0) return false;
  const linked = containers.find(
    (c) => c.serverId === app.serverId && c.name === app.containerName,
  );
  return isKilledMediaStackContainer(linked, killedServerIds);
}
