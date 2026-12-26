// Docker Engine client and container collection (Docker API with SSH `docker` CLI fallback).
import fs from 'node:fs';
import Docker from 'dockerode';
import type { ContainerInfo, ServerConfig } from '../../shared/types.js';
import { isInfraSidecarContainer } from '../../shared/autoApps.js';
import { execSshCommand } from '../sshClient.js';

const DOCKER_STATS_CACHE_TTL_MS = 60 * 1000;
export const SSH_DOCKER_CACHE_TTL_MS = 90 * 1000;
const PROXY_NO_STATS_TTL_MS = 5 * 60 * 1000;

interface CachedDockerStats {
  fetchedAt: number;
  statsMap: Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>;
  digestByImageId: Map<string, string>;
  digestByRepoTag: Map<string, string>;
}

interface CachedContainerPorts {
  shortId: string;
  ports: string[];
  portBindings?: NonNullable<ContainerInfo['portBindings']>;
}

export interface InspectPortSource {
  HostConfig?: {
    PortBindings?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null | undefined> | null;
  } | null;
  Config?: {
    ExposedPorts?: Record<string, unknown> | null;
  } | null;
}

const prevContainerCpuSamples = new Map<string, { totalUsage: number; systemCpuUsage: number }>();
const containerEnvPortCache = new Map<string, number | null>();
const lastKnownPortsById = new Map<string, CachedContainerPorts>();
const lastKnownPortsByName = new Map<string, CachedContainerPorts>();
const inspectedStoppedIds = new Set<string>();
const dockerStatsCache = new Map<string, CachedDockerStats>();
// Shared with the overview orchestrator, which evicts a host when it comes back online.
export const sshDockerCache = new Map<string, { containers: ContainerInfo[]; fetchedAt: number }>();
const proxyNoStatsUntil = new Map<string, number>();

const portIdKey = (serverId: string, fullOrShortId: string): string =>
  `${serverId}:${fullOrShortId.slice(0, 12)}`;

const portNameKey = (serverId: string, name: string): string =>
  `${serverId}:${name.trim().toLowerCase()}`;

function rememberContainerPorts(
  serverId: string,
  fullOrShortId: string,
  name: string,
  ports: string[],
  portBindings?: NonNullable<ContainerInfo['portBindings']>,
): void {
  if (ports.length === 0) return;
  const entry: CachedContainerPorts = {
    shortId: fullOrShortId.slice(0, 12),
    ports: [...ports],
    ...(portBindings && portBindings.length > 0
      ? { portBindings: portBindings.map((b) => ({ ...b })) }
      : {}),
  };
  lastKnownPortsById.set(portIdKey(serverId, fullOrShortId), entry);
  lastKnownPortsByName.set(portNameKey(serverId, name), entry);
}

function recallContainerPorts(
  serverId: string,
  fullOrShortId: string,
  name: string,
): { ports: string[]; portBindings?: NonNullable<ContainerInfo['portBindings']> } | undefined {
  const entry =
    lastKnownPortsById.get(portIdKey(serverId, fullOrShortId)) ??
    lastKnownPortsByName.get(portNameKey(serverId, name));
  if (!entry || entry.ports.length === 0) return undefined;
  return {
    ports: [...entry.ports],
    ...(entry.portBindings ? { portBindings: entry.portBindings.map((b) => ({ ...b })) } : {}),
  };
}

/**
 * Extracts published bindings (`HostConfig.PortBindings`) and exposed ports
 * (`Config.ExposedPorts`) from a Docker inspect payload so stopped containers
 * keep their port metadata on cold start.
 */
export function extractPortsFromInspect(info: InspectPortSource): {
  ports: string[];
  portBindings: NonNullable<ContainerInfo['portBindings']>;
} {
  const portsSet = new Set<string>();
  const portBindings: NonNullable<ContainerInfo['portBindings']> = [];
  const boundTargets = new Set<string>();

  const rawBindings = info.HostConfig?.PortBindings;
  if (rawBindings && typeof rawBindings === 'object') {
    for (const [key, bindings] of Object.entries(rawBindings)) {
      const match = key.match(/^(\d+)(?:\/(tcp|udp))?$/i);
      if (!match) continue;
      const privatePort = Number(match[1]);
      const type = (match[2] || 'tcp').toLowerCase();
      if (privatePort <= 0 || privatePort > 65535) continue;

      if (Array.isArray(bindings) && bindings.length > 0) {
        for (const b of bindings) {
          const parsedHostPort = b?.HostPort ? Number(b.HostPort) : NaN;
          const publicPort =
            Number.isFinite(parsedHostPort) && parsedHostPort > 0 && parsedHostPort <= 65535
              ? parsedHostPort
              : undefined;
          boundTargets.add(`${privatePort}/${type}`);
          portBindings.push({
            ip: b?.HostIp || undefined,
            publicPort,
            privatePort,
            type,
          });
          portsSet.add(`${publicPort ? `${publicPort}:` : ''}${privatePort}/${type}`);
        }
      }
    }
  }

  const rawExposed = info.Config?.ExposedPorts;
  if (rawExposed && typeof rawExposed === 'object') {
    for (const key of Object.keys(rawExposed)) {
      const match = key.match(/^(\d+)(?:\/(tcp|udp))?$/i);
      if (!match) continue;
      const privatePort = Number(match[1]);
      const type = (match[2] || 'tcp').toLowerCase();
      if (privatePort <= 0 || privatePort > 65535) continue;
      if (boundTargets.has(`${privatePort}/${type}`)) continue;
      portBindings.push({ privatePort, type });
      portsSet.add(`${privatePort}/${type}`);
    }
  }

  return { ports: Array.from(portsSet), portBindings };
}

/**
 * Drop per-container samples for containers that no longer exist (IDs change on every
 * recreate). Caches are keyed by full Docker IDs; callers pass 12-char short IDs.
 */
export function pruneContainerCaches(liveShortIds: Set<string>): void {
  for (const id of prevContainerCpuSamples.keys()) {
    if (!liveShortIds.has(id.slice(0, 12))) prevContainerCpuSamples.delete(id);
  }
  for (const id of containerEnvPortCache.keys()) {
    if (!liveShortIds.has(id.slice(0, 12))) containerEnvPortCache.delete(id);
  }
  for (const [key, entry] of lastKnownPortsById.entries()) {
    if (!liveShortIds.has(entry.shortId)) lastKnownPortsById.delete(key);
  }
  for (const [key, entry] of lastKnownPortsByName.entries()) {
    if (!liveShortIds.has(entry.shortId)) lastKnownPortsByName.delete(key);
  }
  for (const key of inspectedStoppedIds) {
    const shortId = key.slice(key.lastIndexOf(':') + 1);
    if (!liveShortIds.has(shortId)) inspectedStoppedIds.delete(key);
  }
}

/** Test hook: seed caches as the Docker collector would. */
export function seedContainerCachesForTest(fullIds: string[]): void {
  for (const id of fullIds) {
    prevContainerCpuSamples.set(id, { totalUsage: 1, systemCpuUsage: 1 });
    containerEnvPortCache.set(id, null);
  }
}

export function getContainerCacheSizes(): { cpuSamples: number; envPorts: number } {
  return { cpuSamples: prevContainerCpuSamples.size, envPorts: containerEnvPortCache.size };
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

/** Time allowed until Docker API response headers arrive (covers unreachable TCP hosts). */
export const DOCKER_CONNECT_TIMEOUT_MS = 4000;
/** Socket inactivity limit for non-streaming Docker API calls (one-shot stats can take ~2 s). */
export const DOCKER_REQUEST_TIMEOUT_MS = 10000;

/**
 * Without timeouts an unreachable TCP Docker endpoint hangs for the OS connect
 * timeout (~2 min), stalling the whole overview poll. Streaming callers (log
 * follow) set `streaming` so idle-but-healthy streams are not cut off.
 */
export function createDockerClient(server: ServerConfig, options: { streaming?: boolean } = {}): Docker | null {
  const timeouts = options.streaming
    ? { connectionTimeout: DOCKER_CONNECT_TIMEOUT_MS }
    : { connectionTimeout: DOCKER_CONNECT_TIMEOUT_MS, timeout: DOCKER_REQUEST_TIMEOUT_MS };
  if (server.metricsMode === 'local-linux') {
    const envDockerHost = process.env.DOCKER_HOST?.trim();
    if (envDockerHost) {
      if (envDockerHost.startsWith('unix://') || envDockerHost.startsWith('/')) {
        const socketPath = envDockerHost.replace(/^unix:\/\//, '');
        if (fs.existsSync(socketPath)) {
          return new Docker({ socketPath, ...timeouts });
        }
      } else {
        try {
          const normalized = envDockerHost.includes('://') ? envDockerHost : `tcp://${envDockerHost}`;
          const parsed = new URL(normalized);
          if (parsed.hostname) {
            return new Docker({
              host: parsed.hostname,
              port: Number(parsed.port) || 2375,
              protocol: parsed.protocol === 'https:' ? 'https' : 'http',
              ...timeouts,
            });
          }
        } catch {
          // Ignore malformed DOCKER_HOST and fall back to server.docker config
        }
      }
    }
  }
  if (server.docker.mode === 'socket') {
    const socketPath = server.docker.socketPath || '/var/run/docker.sock';
    if (fs.existsSync(socketPath)) {
      return new Docker({ socketPath, ...timeouts });
    }
    return null;
  }
  if (server.docker.mode === 'tcp' && server.docker.host) {
    return new Docker({
      host: server.docker.host,
      port: server.docker.port ?? 2375,
      protocol: 'http',
      ...timeouts,
    });
  }
  return null;
}

function calcDockerCpuPercent(containerId: string, stats: Docker.ContainerStats): number | null {
  try {
    const totalUsage = stats.cpu_stats?.cpu_usage?.total_usage ?? 0;
    const systemCpu = stats.cpu_stats?.system_cpu_usage ?? 0;
    const onlineCpus =
      stats.cpu_stats?.online_cpus || stats.cpu_stats?.cpu_usage?.percpu_usage?.length || 1;

    const prev = prevContainerCpuSamples.get(containerId);
    if (totalUsage > 0 && systemCpu > 0) {
      prevContainerCpuSamples.set(containerId, { totalUsage, systemCpuUsage: systemCpu });
    }

    const preTotal = stats.precpu_stats?.cpu_usage?.total_usage ?? 0;
    const preSystem = stats.precpu_stats?.system_cpu_usage ?? 0;

    if (preSystem > 0 && systemCpu > preSystem && totalUsage >= preTotal) {
      return Number((((totalUsage - preTotal) / (systemCpu - preSystem)) * onlineCpus * 100).toFixed(2));
    }

    if (prev && systemCpu > prev.systemCpuUsage && totalUsage >= prev.totalUsage) {
      return Number(
        (
          ((totalUsage - prev.totalUsage) / (systemCpu - prev.systemCpuUsage)) *
          onlineCpus *
          100
        ).toFixed(2),
      );
    }
  } catch {
    // ignore
  }
  return null;
}

function parseHealthFromStatus(statusText: string): ContainerInfo['health'] {
  if (statusText.includes('(healthy)')) return 'healthy';
  if (statusText.includes('(unhealthy)')) return 'unhealthy';
  if (statusText.includes('(health: starting)')) return 'starting';
  return 'none';
}

export async function collectContainersViaDockerApi(server: ServerConfig, docker: Docker): Promise<ContainerInfo[]> {
  const list = await docker.listContainers({ all: true });
  const now = Date.now();
  const cached = dockerStatsCache.get(server.id);
  const statsExpired = !cached || now - cached.fetchedAt >= DOCKER_STATS_CACHE_TTL_MS;

  let digestByImageId: Map<string, string>;
  let digestByRepoTag: Map<string, string>;
  let statsMap: Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>;

  if (!statsExpired && cached) {
    digestByImageId = cached.digestByImageId;
    digestByRepoTag = cached.digestByRepoTag;
    statsMap = cached.statsMap;
  } else {
    const images = await docker.listImages().catch(() => []);
    digestByImageId = new Map<string, string>();
    digestByRepoTag = new Map<string, string>();
    for (const img of images) {
      const firstDigest = (img.RepoDigests || [])
        .map((d) => d.split('@')[1])
        .find((d) => d && d.startsWith('sha256:'));
      if (firstDigest) {
        digestByImageId.set(img.Id, firstDigest);
        for (const rt of img.RepoTags || []) {
          digestByRepoTag.set(rt, firstDigest);
        }
      }
    }

    const runningIds = list.filter((c) => c.State === 'running').map((c) => c.Id);
    statsMap = new Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>();

    const noStatsUntil = proxyNoStatsUntil.get(server.id) ?? 0;
    const skipProxyStats = now < noStatsUntil;

    if (!skipProxyStats && runningIds.length > 0) {
      // Use ?one-shot=true so dockerd returns instant cgroup snapshots instead of blocking 1s per container.
      await mapLimit(runningIds, 4, async (id) => {
        try {
          const rawStats = await Promise.race([
            docker.getContainer(id).stats({ stream: false, 'one-shot': true } as unknown as { stream: false }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error('stats timeout')), 2200)),
          ]);
          const cache = rawStats.memory_stats?.stats?.cache ?? rawStats.memory_stats?.stats?.inactive_file ?? 0;
          const usedBytes = Math.max(0, (rawStats.memory_stats?.usage ?? 0) - cache);
          const limitBytes = rawStats.memory_stats?.limit ?? 0;
          statsMap.set(id, {
            cpu: calcDockerCpuPercent(id, rawStats),
            memMb: usedBytes > 0 ? Math.round(usedBytes / 1024 / 1024) : null,
            limitMb: limitBytes > 0 ? Math.round(limitBytes / 1024 / 1024) : null,
          });
        } catch {
          // Socket proxy may restrict stats endpoint
        }
      });

      if (runningIds.length >= 2 && statsMap.size === 0) {
        proxyNoStatsUntil.set(server.id, now + PROXY_NO_STATS_TTL_MS);
      } else if (statsMap.size > 0) {
        proxyNoStatsUntil.delete(server.id);
      }
    }

    dockerStatsCache.set(server.id, {
      fetchedAt: now,
      statsMap,
      digestByImageId,
      digestByRepoTag,
    });
  }

  // Inspect host-networked dashboard containers for PORT= env, and cold-start stopped containers
  // for static PortBindings/ExposedPorts so stopped web apps keep their ports across restarts.
  const isHouseTourItem = (item: Docker.ContainerInfo): boolean => {
    const n = (item.Names?.[0] || '').toLowerCase();
    return n.includes('house-tour') || item.Image.toLowerCase().includes('the-house-tour');
  };

  await mapLimit(
    list.filter((item) => {
      const cleanName = (item.Names?.[0] || item.Id.slice(0, 12)).replace(/^\//, '');
      const hasRawPorts = (item.Ports || []).some((p) => p.PublicPort || p.PrivatePort);
      if (hasRawPorts) return false;
      const needsHostPort =
        item.HostConfig?.NetworkMode === 'host' &&
        !containerEnvPortCache.has(item.Id) &&
        isHouseTourItem(item);
      const needsStoppedPorts =
        item.State !== 'running' &&
        !isInfraSidecarContainer(cleanName, item.Image) &&
        !recallContainerPorts(server.id, item.Id, cleanName) &&
        !inspectedStoppedIds.has(portIdKey(server.id, item.Id));
      return needsHostPort || needsStoppedPorts;
    }),
    4,
    async (item) => {
      const cleanName = (item.Names?.[0] || item.Id.slice(0, 12)).replace(/^\//, '');
      const idKey = portIdKey(server.id, item.Id);
      const wantsHostPort = item.HostConfig?.NetworkMode === 'host' && isHouseTourItem(item);
      try {
        const info = await Promise.race([
          docker.getContainer(item.Id).inspect(),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('inspect timeout')), 1500)),
        ]);
        if (wantsHostPort) {
          const portEnv = (info.Config?.Env || [])
            .map((e) => e.match(/^PORT=(\d+)$/))
            .find((m) => Boolean(m));
          const portNum = portEnv ? Number(portEnv[1]) : null;
          containerEnvPortCache.set(item.Id, portNum && portNum > 0 ? portNum : null);
        }
        if (item.State !== 'running') {
          const extracted = extractPortsFromInspect(info);
          if (extracted.ports.length > 0) {
            rememberContainerPorts(server.id, item.Id, cleanName, extracted.ports, extracted.portBindings);
          }
          inspectedStoppedIds.add(idKey);
        }
      } catch {
        if (wantsHostPort) {
          containerEnvPortCache.set(item.Id, null);
        }
        if (item.State !== 'running') {
          inspectedStoppedIds.add(idKey);
        }
      }
    },
  );

  return list.map((item) => {
    const cleanName = (item.Names?.[0] || item.Id.slice(0, 12)).replace(/^\//, '');
    const st = statsMap.get(item.Id);
    let portBindings: NonNullable<ContainerInfo['portBindings']> = (item.Ports || [])
      .filter((p) => p.PrivatePort)
      .map((p) => ({
        ip: p.IP || undefined,
        publicPort: p.PublicPort || undefined,
        privatePort: p.PrivatePort,
        type: p.Type || 'tcp',
      }));
    let ports = Array.from(
      new Set(
        (item.Ports || [])
          .filter((p) => p.PublicPort || p.PrivatePort)
          .map((p) => `${p.PublicPort ? `${p.PublicPort}:` : ''}${p.PrivatePort}/${p.Type}`),
      ),
    );
    if (ports.length > 0) {
      rememberContainerPorts(server.id, item.Id, cleanName, ports, portBindings);
    } else if (item.State !== 'running') {
      const recalled = recallContainerPorts(server.id, item.Id, cleanName);
      if (recalled) {
        ports = recalled.ports;
        portBindings = recalled.portBindings || [];
      }
    }
    if (
      ports.length === 0 &&
      (cleanName.toLowerCase().includes('house-tour') || item.Image.toLowerCase().includes('the-house-tour'))
    ) {
      const inspectedPort = containerEnvPortCache.get(item.Id);
      const runtimePort =
        inspectedPort || (server.metricsMode === 'local-linux' ? Number(process.env.PORT) || undefined : undefined);
      if (runtimePort) {
        ports.push(`${runtimePort}:${runtimePort}/tcp`);
        rememberContainerPorts(server.id, item.Id, cleanName, ports);
      }
    }
    const state = (['running', 'exited', 'paused', 'restarting', 'dead'].includes(item.State)
      ? item.State
      : 'unknown') as ContainerInfo['state'];

    return {
      id: `${server.id}-${item.Id.slice(0, 12)}`,
      name: cleanName,
      serverId: server.id,
      image: item.Image,
      imageDigest: digestByImageId.get(item.ImageID) || digestByRepoTag.get(item.Image),
      state,
      status: item.Status,
      health: parseHealthFromStatus(item.Status || ''),
      project: item.Labels?.['com.docker.compose.project'],
      networkMode: item.HostConfig?.NetworkMode,
      restartPolicy: (item.HostConfig as { RestartPolicy?: { Name?: string } } | undefined)?.RestartPolicy?.Name || undefined,
      ports,
      portBindings: portBindings.length > 0 ? portBindings : undefined,
      networks: Object.keys(item.NetworkSettings?.Networks || {}),
      mounts: (item.Mounts || []).map((m) => `${m.Source || m.Name || ''}->${m.Destination}`),
      cpuPercent: st?.cpu ?? null,
      memoryUsedMb: st?.memMb ?? null,
      memoryLimitMb: st?.limitMb ?? null,
    };
  });
}

function parseMemSizeMb(token: string): number | null {
  const m = token.trim().match(/^([\d.]+)\s*([KMG]i?B|B)$/i);
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2].toUpperCase();
  if (unit.startsWith('G')) return Math.round(val * 1024);
  if (unit.startsWith('M')) return Math.round(val);
  if (unit.startsWith('K')) return Math.round(val / 1024);
  return Math.round(val / 1024 / 1024);
}

async function collectContainersViaSsh(server: ServerConfig): Promise<ContainerInfo[]> {
  const cmd =
    'docker ps -a --format "{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t{{.Label \\"com.docker.compose.project\\"}}"; echo "__STATS__"; docker stats --no-stream --format "{{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}"; echo "__DIGESTS__"; docker image ls --digests --no-trunc --format "{{.Repository}}:{{.Tag}}\\t{{.Digest}}"; echo "__HOSTPORTS__"; docker inspect --format "{{.Name}}\\t{{range .Config.Env}}{{.}} {{end}}" the-house-tour 2>/dev/null || true; echo "__STOPPEDPORTS__"; docker ps -aq --filter status=exited --filter status=paused --filter status=dead --filter status=created | xargs -r docker inspect --format "{{.Id}}\\t{{.Name}}\\t{{json .HostConfig.PortBindings}}\\t{{json .Config.ExposedPorts}}" 2>/dev/null || true';
  const raw = await execSshCommand(server, cmd, 8000);
  const [psPart, restPart = ''] = raw.split('__STATS__');
  const [statsPart, tailPart = ''] = restPart.split('__DIGESTS__');
  const [digestsPart, hostAndStoppedPart = ''] = tailPart.split('__HOSTPORTS__');
  const [hostPortsPart, stoppedPortsPart = ''] = hostAndStoppedPart.split('__STOPPEDPORTS__');
  const statsMap = new Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>();
  const digestMap = new Map<string, string>();
  const envPortByName = new Map<string, number>();
  const stoppedInspectPorts = new Map<string, { ports: string[]; portBindings: NonNullable<ContainerInfo['portBindings']> }>();

  for (const line of stoppedPortsPart.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [rawId, rawName, bindingsJson, exposedJson] = line.split('\t');
    if (!rawId) continue;
    try {
      const bindings = bindingsJson && bindingsJson !== 'null'
        ? (JSON.parse(bindingsJson) as InspectPortSource['HostConfig'] extends { PortBindings?: infer T } ? T : never)
        : null;
      const exposed = exposedJson && exposedJson !== 'null'
        ? (JSON.parse(exposedJson) as Record<string, unknown>)
        : null;
      const extracted = extractPortsFromInspect({
        HostConfig: { PortBindings: bindings },
        Config: { ExposedPorts: exposed },
      });
      if (extracted.ports.length > 0) {
        const cleanName = (rawName || '').replace(/^\//, '').trim();
        stoppedInspectPorts.set(rawId.trim().slice(0, 12), extracted);
        if (cleanName) {
          rememberContainerPorts(server.id, rawId.trim(), cleanName, extracted.ports, extracted.portBindings);
        }
      }
    } catch {
      // Ignore malformed inspect JSON lines
    }
  }

  for (const line of hostPortsPart.split(/\r?\n/)) {
    const [rawName, envStr = ''] = line.split('\t');
    const clean = (rawName || '').replace(/^\//, '').trim();
    const portMatch = envStr.match(/\bPORT=(\d+)\b/);
    if (clean && portMatch) {
      envPortByName.set(clean, Number(portMatch[1]));
    }
  }

  for (const line of digestsPart.split(/\r?\n/)) {
    const [repoTag, digest] = line.split('\t');
    if (repoTag && digest && digest.startsWith('sha256:')) {
      digestMap.set(repoTag.trim(), digest.trim());
    }
  }

  for (const line of statsPart.split(/\r?\n/)) {
    const [name, cpuStr, memStr] = line.split('\t');
    if (!name) continue;
    const cpu = cpuStr ? Number(cpuStr.replace('%', '')) : null;
    const [usedTok, limitTok] = (memStr || '').split('/').map((s) => s.trim());
    statsMap.set(name.trim(), {
      cpu: cpu !== null && !Number.isNaN(cpu) ? cpu : null,
      memMb: usedTok ? parseMemSizeMb(usedTok) : null,
      limitMb: limitTok ? parseMemSizeMb(limitTok) : null,
    });
  }

  const out: ContainerInfo[] = [];
  for (const line of psPart.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [id, name, image, stateRaw, status, portsRaw, project] = line.split('\t');
    if (!name) continue;
    const cleanName = name.trim();
    const st = statsMap.get(cleanName);
    let ports = portsRaw ? portsRaw.split(',').map((p) => p.trim()).filter(Boolean) : [];
    let portBindings: NonNullable<ContainerInfo['portBindings']> = ports
      .map((p) => {
        const m = p.match(/^(\[[^\]]+\]|[^:]+):(\d+)->(\d+)\/(tcp|udp)$/i);
        if (!m) return null;
        return {
          ip: m[1].replace(/^\[|\]$/g, ''),
          publicPort: Number(m[2]),
          privatePort: Number(m[3]),
          type: m[4].toLowerCase(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const state = (['running', 'exited', 'paused', 'restarting', 'dead'].includes(stateRaw)
      ? stateRaw
      : 'unknown') as ContainerInfo['state'];
    if (ports.length > 0) {
      rememberContainerPorts(server.id, id, cleanName, ports, portBindings);
    } else if (state !== 'running') {
      const recalled =
        recallContainerPorts(server.id, id, cleanName) ??
        stoppedInspectPorts.get(id.trim().slice(0, 12));
      if (recalled) {
        ports = [...recalled.ports];
        portBindings = recalled.portBindings ? recalled.portBindings.map((b) => ({ ...b })) : [];
        rememberContainerPorts(server.id, id, cleanName, ports, portBindings);
      }
    }
    const envPort = envPortByName.get(cleanName);
    if (ports.length === 0 && envPort) {
      ports.push(`${envPort}:${envPort}/tcp`);
      rememberContainerPorts(server.id, id, cleanName, ports);
    }
    out.push({
      id: `${server.id}-${id}`,
      name: cleanName,
      serverId: server.id,
      image: image || '',
      imageDigest: digestMap.get((image || '').trim()) || digestMap.get(`${(image || '').trim()}:latest`),
      state,
      status: status || state,
      health: parseHealthFromStatus(status || ''),
      project: project || undefined,
      ports,
      ...(portBindings.length > 0 ? { portBindings } : {}),
      networks: [],
      mounts: [],
      cpuPercent: st?.cpu ?? null,
      memoryUsedMb: st?.memMb ?? null,
      memoryLimitMb: st?.limitMb ?? null,
    });
  }
  return out;
}

export async function collectContainersViaSshCached(server: ServerConfig, ttlMs = SSH_DOCKER_CACHE_TTL_MS): Promise<ContainerInfo[]> {
  const now = Date.now();
  const cached = sshDockerCache.get(server.id);
  if (cached && now - cached.fetchedAt < ttlMs) {
    return cached.containers;
  }
  const fresh = await collectContainersViaSsh(server);
  sshDockerCache.set(server.id, { containers: fresh, fetchedAt: Date.now() });
  return fresh;
}
