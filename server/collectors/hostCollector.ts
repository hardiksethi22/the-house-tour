// Per-host live collection: containers, fast probe, disk/SMART and service health with their caches.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  ContainerInfo,
  EdgeAndroidTelemetry,
  HostAutoUpdateStatus,
  HostServiceCheck,
  HostTelemetry,
  ServerConfig,
} from '../../shared/types.js';
import { execSshCommand, getServerSshConnectionInfo } from '../sshClient.js';
import {
  collectContainersViaDockerApi,
  collectContainersViaSshCached,
  createDockerClient,
  SSH_DOCKER_CACHE_TTL_MS,
} from './docker.js';
import {
  ANDROID_DISK_PROBE_SCRIPT,
  ANDROID_EDGE_HEALTH_PROBE_SCRIPT,
  buildFastProbeScript,
  DISK_PROBE_SCRIPT,
  isAndroidServer,
  LINUX_HOST_HEALTH_PROBE_SCRIPT,
  parseAndroidEdgeHealth,
  parseLinuxHostHealthReport,
  parseProbeOutput,
  SMART_PROBE_SCRIPT,
} from './hostProbe.js';

const execFileAsync = promisify(execFile);

const SMART_CACHE_TTL_MS = 10 * 60 * 1000;
const DISK_PROBE_CACHE_TTL_MS = 60 * 1000;
const HEALTH_PROBE_CACHE_TTL_MS = 45 * 1000;
const SSH_DOCKER_STATS_FALLBACK_TTL_MS = 120 * 1000;
const TERMUX_CACHE_TTL_MS = 25 * 1000;

const smartCache = new Map<string, { raw: string; fetchedAt: number }>();
const diskCache = new Map<string, { raw: string; fetchedAt: number }>();
export const hostHealthCache = new Map<
  string,
  {
    healthChecks: HostServiceCheck[];
    autoUpdate?: HostAutoUpdateStatus;
    android?: EdgeAndroidTelemetry;
    fetchedAt: number;
  }
>();
// lastSeenByServer and termuxCache are shared with the overview orchestrator.
export const lastSeenByServer = new Map<string, string>();
export const termuxCache = new Map<string, { result: { host: HostTelemetry; containers: ContainerInfo[] }; fetchedAt: number }>();

export function buildUnavailableHost(server: ServerConfig, reason: string): HostTelemetry {
  const nowIso = new Date().toISOString();
  return {
    serverId: server.id,
    online: false,
    source: 'fallback',
    lastUpdated: nowIso,
    lastSeen: lastSeenByServer.get(server.id),
    error: reason,
    uptime: 'unreachable',
    cpuPercent: 0,
    memoryUsedGb: 0,
    memoryTotalGb: server.specs.memoryGb,
    memoryPercent: 0,
    containersRunning: 0,
    containersTotal: 0,
  };
}

export async function collectServerLive(
  server: ServerConfig,
  bypassProbeCaches = false,
): Promise<{ host: HostTelemetry; containers: ContainerInfo[] }> {
  const androidNode = isAndroidServer(server);
  if (androidNode && !bypassProbeCaches) {
    const cached = termuxCache.get(server.id);
    if (cached && cached.result.host.online && Date.now() - cached.fetchedAt < TERMUX_CACHE_TTL_MS) {
      return cached.result;
    }
  }

  let containers: ContainerInfo[] = [];
  let dockerError: string | undefined;

  if (server.docker.mode !== 'none') {
    const docker = createDockerClient(server);
    if (docker) {
      try {
        containers = await collectContainersViaDockerApi(server, docker);
        const missingStats = containers.some((c) => c.state === 'running' && c.cpuPercent === null);
        if (missingStats && server.ssh?.enabled) {
          try {
            // When socket-proxy blocks /stats, only sample `docker stats --no-stream` over SSH every 2 minutes
            const sshContainers = await collectContainersViaSshCached(
              server,
              bypassProbeCaches ? 0 : SSH_DOCKER_STATS_FALLBACK_TTL_MS,
            );
            const sshByName = new Map(sshContainers.map((c) => [c.name, c]));
            containers = containers.map((c) => {
              const match = sshByName.get(c.name);
              return match
                ? {
                    ...c,
                    imageDigest: c.imageDigest || match.imageDigest,
                    cpuPercent: c.cpuPercent ?? match.cpuPercent,
                    memoryUsedMb: c.memoryUsedMb ?? match.memoryUsedMb,
                    memoryLimitMb: c.memoryLimitMb ?? match.memoryLimitMb,
                  }
                : c;
            });
          } catch {
            // Keep Docker list if SSH enrichment fails
          }
        }
      } catch (err) {
        dockerError = err instanceof Error ? err.message : String(err);
      }
    }
    if (containers.length === 0 && server.ssh?.enabled) {
      try {
        containers = await collectContainersViaSshCached(server, bypassProbeCaches ? 0 : SSH_DOCKER_CACHE_TTL_MS);
        dockerError = undefined;
      } catch (err) {
        dockerError = dockerError || (err instanceof Error ? err.message : String(err));
      }
    }
  }

  try {
    let probeRaw = '';
    const fastProbeScript = buildFastProbeScript(server.metricsMode, server.platform);
    if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
      const { stdout } = await execFileAsync('sh', ['-c', fastProbeScript], { timeout: 4000 });
      probeRaw = stdout;
    } else if (server.ssh?.enabled) {
      probeRaw = await execSshCommand(server, fastProbeScript, 4500);
    } else {
      throw new Error('No local Linux procfs or SSH metrics transport configured');
    }

    const now = Date.now();
    const diskScript = androidNode ? ANDROID_DISK_PROBE_SCRIPT : DISK_PROBE_SCRIPT;
    const cachedDisk = diskCache.get(server.id);
    let diskRaw = cachedDisk?.raw ?? '';
    if (bypassProbeCaches || !cachedDisk || now - cachedDisk.fetchedAt >= DISK_PROBE_CACHE_TTL_MS) {
      try {
        if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
          const { stdout } = await execFileAsync('sh', ['-c', diskScript], { timeout: 4500 });
          diskRaw = stdout;
        } else if (server.ssh?.enabled) {
          diskRaw = await execSshCommand(server, diskScript, 4500);
        }
        diskCache.set(server.id, { raw: diskRaw, fetchedAt: now });
      } catch {
        // Keep last cached disk stats if a mount temporarily stalls
      }
    }
    if (diskRaw) {
      probeRaw = `${probeRaw}\n__DISK__\n${diskRaw}`;
    }

    if (!androidNode) {
      const cachedSmart = smartCache.get(server.id);
      let smartRaw = cachedSmart?.raw ?? '';
      if (!cachedSmart || now - cachedSmart.fetchedAt >= SMART_CACHE_TTL_MS) {
        try {
          if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
            const { stdout } = await execFileAsync('sh', ['-c', SMART_PROBE_SCRIPT], { timeout: 5000 });
            smartRaw = stdout;
          } else if (server.ssh?.enabled) {
            smartRaw = await execSshCommand(server, SMART_PROBE_SCRIPT, 5000);
          }
          smartCache.set(server.id, { raw: smartRaw, fetchedAt: now });
        } catch {
          // Keep cached SMART output if transient failure occurs
        }
      }
      if (smartRaw) {
        probeRaw = `${probeRaw}\n__SMART__\n${smartRaw}`;
      }
    }

    const host = parseProbeOutput(server, probeRaw, containers);

    const cachedHealth = hostHealthCache.get(server.id);
    if (!bypassProbeCaches && cachedHealth && now - cachedHealth.fetchedAt < HEALTH_PROBE_CACHE_TTL_MS) {
      host.healthChecks = cachedHealth.healthChecks;
      if (cachedHealth.autoUpdate) {
        host.autoUpdate = cachedHealth.autoUpdate;
      }
      if (cachedHealth.android) {
        host.android = { ...host.android, ...cachedHealth.android };
      }
    } else {
      try {
        if (androidNode && server.ssh?.enabled) {
          const rawHealth = await execSshCommand(server, ANDROID_EDGE_HEALTH_PROBE_SCRIPT, 6500);
          const parsedEdge = parseAndroidEdgeHealth(rawHealth);
          host.healthChecks = parsedEdge.healthChecks;
          host.android = { ...host.android, ...parsedEdge.android };
          hostHealthCache.set(server.id, {
            healthChecks: parsedEdge.healthChecks,
            android: parsedEdge.android,
            fetchedAt: now,
          });
        } else if (!androidNode) {
          let rawLinuxHealth = '';
          if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
            const { stdout } = await execFileAsync('sh', ['-c', LINUX_HOST_HEALTH_PROBE_SCRIPT], {
              timeout: 4500,
            });
            rawLinuxHealth = stdout;
          } else if (server.ssh?.enabled) {
            rawLinuxHealth = await execSshCommand(server, LINUX_HOST_HEALTH_PROBE_SCRIPT, 4500);
          }
          if (rawLinuxHealth) {
            const { healthChecks, autoUpdate } = parseLinuxHostHealthReport(rawLinuxHealth, host.disks || []);
            host.healthChecks = healthChecks;
            if (autoUpdate) {
              host.autoUpdate = autoUpdate;
            }
            hostHealthCache.set(server.id, { healthChecks, autoUpdate, fetchedAt: now });
          }
        }
      } catch {
        // Keep last cached host health if transient failure
      }
    }

    if (server.metricsMode === 'local-linux') {
      host.connectionPath = 'local';
    } else {
      host.connectionPath = getServerSshConnectionInfo(server.id)?.connectionPath || host.connectionPath || 'direct';
    }
    host.lastSeen = host.lastUpdated;
    lastSeenByServer.set(server.id, host.lastUpdated);

    const result = { host, containers };
    if (androidNode && host.online) {
      termuxCache.set(server.id, { result, fetchedAt: Date.now() });
    }
    return result;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const dockerOnline = containers.length > 0;
    const nowIso = new Date().toISOString();
    if (dockerOnline) {
      lastSeenByServer.set(server.id, nowIso);
    }
    const result: { host: HostTelemetry; containers: ContainerInfo[] } = {
      host: {
        serverId: server.id,
        online: dockerOnline,
        source: dockerOnline ? 'live' : 'fallback',
        lastUpdated: nowIso,
        lastSeen: dockerOnline ? nowIso : lastSeenByServer.get(server.id),
        connectionPath: dockerOnline
          ? server.docker.mode === 'tcp'
            ? 'docker-tcp'
            : 'local'
          : undefined,
        error: dockerOnline ? `Host probe: ${reason}` : dockerError || reason,
        uptime: dockerOnline ? 'docker online' : 'unreachable',
        cpuPercent: 0,
        memoryUsedGb: 0,
        memoryTotalGb: server.specs.memoryGb,
        memoryPercent: 0,
        containersRunning: containers.filter((c) => c.state === 'running').length,
        containersTotal: containers.length,
      },
      containers,
    };
    if (androidNode) {
      termuxCache.delete(server.id);
    }
    return result;
  }
}
