import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  ServiceHealthState,
} from '../../../shared/types';

export interface ServiceHealthPresentation {
  state: ServiceHealthState;
  label: string;
  dotClass: string;
  badgeClass: string;
  reason: string;
}

export function getServiceHealthPresentation(
  app: AppConfig,
  health?: AppHealthStatus,
  insight?: AppInsight,
  linkedContainer?: ContainerInfo,
  hostOnline?: boolean,
): ServiceHealthPresentation {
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
    if (insight?.status === 'auth-needed') {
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

  switch (state) {
    case 'healthy':
      return {
        state,
        label: 'Healthy',
        dotClass: 'bg-emerald-400',
        badgeClass: 'pill-ok',
        reason: reason || 'Reachable · Telemetry OK',
      };
    case 'basic':
      return {
        state,
        label: 'No API',
        dotClass: 'bg-emerald-400',
        badgeClass: 'surface-chip ink-2',
        reason: reason || insight?.summary || 'HTTP reachable · Optional API key unset',
      };
    case 'degraded':
      return {
        state,
        label: 'Degraded',
        dotClass: 'bg-amber-400 animate-pulse',
        badgeClass: 'pill-warn',
        reason: reason || insight?.summary || 'Reachable · Telemetry error',
      };
    case 'unreachable':
      return {
        state,
        label: 'Unreachable',
        dotClass: 'bg-rose-500',
        badgeClass: 'pill-err',
        reason: reason || 'Connection failed',
      };
    case 'offline':
    default:
      return {
        state: 'offline',
        label: 'Offline',
        dotClass: 'bg-zinc-500',
        badgeClass: 'surface-chip ink-3',
        reason: reason || 'Host offline',
      };
  }
}
