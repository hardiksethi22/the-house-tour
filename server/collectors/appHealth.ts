// Per-app health probing (HTTP, SSH-tunnelled HTTP, Docker state) and reconciliation with app insights.
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  ServerConfig,
  ServiceHealthState,
} from '../../shared/types.js';
import { findContainerForApp } from '../../shared/autoApps.js';
import { probeHttpEndpoint } from '../httpProbe.js';
import { execSshCommand } from '../sshClient.js';

export interface ProbeAppHealthOptions {
  containers?: ContainerInfo[];
  server?: ServerConfig;
}

export function reconcileServiceHealth(
  app: AppConfig,
  health: AppHealthStatus,
  insight?: AppInsight,
  hostOnline?: boolean,
): AppHealthStatus {
  if (hostOnline === false && !health.reachable) {
    return {
      ...health,
      state: 'offline',
      reason: health.reason || 'Host offline',
    };
  }
  if (!health.reachable) {
    return {
      ...health,
      state: 'unreachable',
      reason: health.reason || 'Endpoint unreachable',
    };
  }
  if (health.probeSource === 'docker-fallback' || health.probeSource === 'docker') {
    if (insight?.status === 'ok') {
      return {
        ...health,
        state: 'healthy',
        reason: health.reason || 'Healthy via Docker',
      };
    }
    return health;
  }
  if (insight?.status === 'auth-needed') {
    return {
      ...health,
      state: 'basic',
      reason: insight.summary || (health.statusCode ? `HTTP ${health.statusCode} · Basic probe` : 'Healthy (Basic probe)'),
    };
  }
  if (
    insight?.status === 'degraded' ||
    (app.insightConfig?.type && insight?.status !== 'ok')
  ) {
    return {
      ...health,
      state: 'degraded',
      reason: insight?.summary || 'Awaiting telemetry response',
    };
  }
  return {
    ...health,
    state: 'healthy',
    reason: health.statusCode ? `HTTP ${health.statusCode}` : 'Healthy',
  };
}

function evaluateDockerContainerHealth(
  app: AppConfig,
  containers: ReadonlyArray<ContainerInfo>,
  started: number,
  checkedAt: string,
  source: 'docker' | 'docker-fallback',
  failureReason?: string,
): AppHealthStatus | null {
  const container = findContainerForApp(app, containers);
  const latencyMs = Date.now() - started;

  if (!container) {
    if (source === 'docker') {
      return {
        appId: app.id,
        state: 'unreachable',
        reachable: false,
        latencyMs,
        probeSource: 'docker',
        reason: 'Linked container not found on node',
        checkedAt,
      };
    }
    return null;
  }

  if (container.state === 'running' && container.health !== 'unhealthy') {
    return {
      appId: app.id,
      state: 'healthy',
      reachable: true,
      latencyMs,
      probeSource: source,
      reason:
        source === 'docker-fallback'
          ? 'via Docker · HTTP blocked by ACL'
          : container.health === 'healthy'
            ? 'Container running & healthy (Docker)'
            : `Container running via Docker (${container.status})`,
      checkedAt,
    };
  }

  const stateDetail = container.health === 'unhealthy' ? 'unhealthy' : container.state;
  return {
    appId: app.id,
    state: 'unreachable',
    reachable: false,
    latencyMs,
    probeSource: source === 'docker' ? 'docker' : 'http',
    reason:
      source === 'docker'
        ? `Container ${stateDetail} (${container.status})`
        : `${failureReason || 'HTTP unreachable'}; container ${stateDetail}`,
    checkedAt,
  };
}

async function probeAppViaSshHttp(
  app: AppConfig,
  server: ServerConfig | undefined,
  hostOnline: boolean | undefined,
  started: number,
  checkedAt: string,
): Promise<AppHealthStatus> {
  if (hostOnline === false) {
    return {
      appId: app.id,
      state: 'offline',
      reachable: false,
      latencyMs: Date.now() - started,
      probeSource: 'ssh-http',
      reason: 'Host offline',
      checkedAt,
    };
  }
  if (!server || !server.ssh?.enabled) {
    return {
      appId: app.id,
      state: 'unreachable',
      reachable: false,
      latencyMs: Date.now() - started,
      probeSource: 'ssh-http',
      reason: 'SSH transport unavailable for ssh-http check',
      checkedAt,
    };
  }

  const rawTarget = (app.healthUrl || app.url).trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawTarget);
  } catch {
    return {
      appId: app.id,
      state: 'unreachable',
      reachable: false,
      latencyMs: Date.now() - started,
      probeSource: 'ssh-http',
      reason: 'Invalid health probe URL',
      checkedAt,
    };
  }

  if (
    (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
    /[\s'"`$\\;<>|&\0\r\n]/.test(parsedUrl.href)
  ) {
    return {
      appId: app.id,
      state: 'unreachable',
      reachable: false,
      latencyMs: Date.now() - started,
      probeSource: 'ssh-http',
      reason: 'Unsupported or unsafe URL for ssh-http probe',
      checkedAt,
    };
  }

  const safeHref = parsedUrl.href;
  const cmd = `timeout 4 sh -c 'if command -v curl >/dev/null 2>&1; then curl -ksS -o /dev/null -w "%{http_code}" --max-time 3 "$1" 2>/dev/null || echo 000; elif command -v wget >/dev/null 2>&1; then wget -q --spider --timeout=3 --no-check-certificate "$1" >/dev/null 2>&1 && echo 200 || echo 000; else echo 000; fi' _ '${safeHref}'`;

  try {
    const out = await execSshCommand(server, cmd, 4500);
    const match = out.trim().match(/(\d{3})\s*$/);
    const code = match ? Number(match[1]) : 0;
    const latencyMs = Date.now() - started;
    if (code > 0 && code < 500) {
      return {
        appId: app.id,
        state: 'healthy',
        reachable: true,
        statusCode: code,
        latencyMs,
        probeSource: 'ssh-http',
        reason: `HTTP ${code} via SSH`,
        checkedAt,
      };
    }
    return {
      appId: app.id,
      state: 'unreachable',
      reachable: false,
      statusCode: code || undefined,
      latencyMs,
      probeSource: 'ssh-http',
      reason: code >= 500 ? `HTTP ${code} via SSH` : 'Connection timeout via SSH HTTP probe',
      checkedAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SSH HTTP probe failed';
    return {
      appId: app.id,
      state: 'unreachable',
      reachable: false,
      latencyMs: Date.now() - started,
      probeSource: 'ssh-http',
      reason: msg,
      checkedAt,
    };
  }
}

export async function probeAppHealth(
  app: AppConfig,
  hostOnline?: boolean,
  options: ProbeAppHealthOptions = {},
): Promise<AppHealthStatus> {
  const strategy = app.healthCheckStrategy ?? 'auto';
  const started = Date.now();
  const checkedAt = new Date().toISOString();

  if (strategy === 'docker') {
    if (hostOnline === false) {
      return {
        appId: app.id,
        state: 'offline',
        reachable: false,
        latencyMs: Date.now() - started,
        probeSource: 'docker',
        reason: 'Host offline',
        checkedAt,
      };
    }
    return (
      evaluateDockerContainerHealth(app, options.containers || [], started, checkedAt, 'docker') ?? {
        appId: app.id,
        state: 'unreachable',
        reachable: false,
        latencyMs: Date.now() - started,
        probeSource: 'docker',
        reason: 'Linked container not found on node',
        checkedAt,
      }
    );
  }

  if (strategy === 'ssh-http') {
    return probeAppViaSshHttp(app, options.server, hostOnline, started, checkedAt);
  }

  const candidates = Array.from(
    new Set([app.healthUrl || app.url, app.altUrl].filter((u): u is string => Boolean(u))),
  );

  let lastFailureReason = 'Connection failed';
  for (const target of candidates) {
    const res = await probeHttpEndpoint(target, {
      timeoutMs: 2200,
      readBody: false,
      allowSelfSignedFallback: true,
    });
    if (res.status > 0) {
      const reachable = res.status < 500;
      const state: ServiceHealthState = reachable
        ? 'healthy'
        : hostOnline === false
          ? 'offline'
          : 'unreachable';
      if (!reachable && strategy === 'auto' && hostOnline !== false && options.containers?.length) {
        const dockerResult = evaluateDockerContainerHealth(
          app,
          options.containers,
          started,
          checkedAt,
          'docker-fallback',
          `HTTP ${res.status}`,
        );
        if (dockerResult) return dockerResult;
      }
      return {
        appId: app.id,
        state,
        reachable,
        statusCode: res.status,
        latencyMs: Date.now() - started,
        probeSource: 'http',
        reason: res.selfSigned ? `HTTP ${res.status} (self-signed TLS)` : `HTTP ${res.status}`,
        checkedAt,
      };
    }
    if (res.errorCode === 'ABORT_ERR') {
      lastFailureReason = 'Connection timeout (2.2s)';
    } else if (res.errorCode === 'ECONNREFUSED') {
      lastFailureReason = 'Connection refused';
    } else if (res.errorMessage) {
      lastFailureReason = res.errorMessage;
    }
  }

  if (strategy === 'auto' && hostOnline !== false && options.containers?.length) {
    const dockerResult = evaluateDockerContainerHealth(
      app,
      options.containers,
      started,
      checkedAt,
      'docker-fallback',
      lastFailureReason,
    );
    if (dockerResult) return dockerResult;
  }

  return {
    appId: app.id,
    state: hostOnline === false ? 'offline' : 'unreachable',
    reachable: false,
    latencyMs: Date.now() - started,
    probeSource: 'http',
    reason: hostOnline === false ? 'Host offline' : lastFailureReason,
    checkedAt,
  };
}
