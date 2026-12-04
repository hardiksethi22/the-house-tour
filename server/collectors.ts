import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Docker from 'dockerode';
import type {
  AppConfig,
  AppHealthStatus,
  ContainerInfo,
  DiskMountHealth,
  HomelabConfig,
  HostTelemetry,
  OverviewPayload,
  ServerConfig,
  TailscaleLivePeer,
} from '../shared/types.js';
import { collectAllAppInsights } from './appInsights.js';
import { buildDemoOverview } from './demoData.js';
import { enrichContainersWithUpdates } from './imageUpdates.js';
import { execSshCommand } from './sshClient.js';

const execFileAsync = promisify(execFile);

interface CpuSample {
  total: number;
  idle: number;
}

const prevCpuByServer = new Map<string, CpuSample>();

const SMART_CACHE_TTL_MS = 10 * 60 * 1000;
const DOCKER_STATS_CACHE_TTL_MS = 30 * 1000;
const SSH_DOCKER_CACHE_TTL_MS = 30 * 1000;
const TERMUX_CACHE_TTL_MS = 20 * 1000;
const TAILSCALE_CACHE_TTL_MS = 30 * 1000;
const APP_PROBE_CACHE_TTL_MS = 20 * 1000;
const PROXY_NO_STATS_TTL_MS = 5 * 60 * 1000;

interface CachedDockerStats {
  fetchedAt: number;
  statsMap: Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>;
  digestByImageId: Map<string, string>;
  digestByRepoTag: Map<string, string>;
}

const smartCache = new Map<string, { raw: string; fetchedAt: number }>();
const dockerStatsCache = new Map<string, CachedDockerStats>();
const sshDockerCache = new Map<string, { containers: ContainerInfo[]; fetchedAt: number }>();
const proxyNoStatsUntil = new Map<string, number>();
const termuxCache = new Map<string, { result: { host: HostTelemetry; containers: ContainerInfo[] }; fetchedAt: number }>();
let tailscaleCache: { peers: TailscaleLivePeer[]; fetchedAt: number } | null = null;
let appProbeCache: {
  appHealth: Record<string, AppHealthStatus>;
  appInsights: OverviewPayload['appInsights'];
  fetchedAt: number;
} | null = null;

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

const FAST_PROBE_SCRIPT = [
  'P=/proc; [ -d /host/proc ] && P=/host/proc',
  'echo "__UPTIME__"; cat $P/uptime 2>/dev/null || uptime || true',
  'echo "__LOAD__"; cat $P/loadavg 2>/dev/null || true',
  'echo "__STAT__"; head -n 1 $P/stat 2>/dev/null || true',
  'echo "__MEM__"; cat $P/meminfo 2>/dev/null || true',
  'echo "__DISK__"; df -kP -T -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null || df -k / /hostfs 2>/dev/null || true',
  'echo "__TEMP__"; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || true',
  'echo "__BATT__"; termux-battery-status 2>/dev/null || true',
].join('; ');

const SMART_PROBE_SCRIPT =
  'for d in /dev/sd? /dev/nvme?n?; do [ -e "$d" ] && (sudo -n smartctl -H "$d" 2>/dev/null || smartctl -H "$d" 2>/dev/null || true); done; true';

export function parseCpuPercent(serverId: string, statLine: string, fallbackLoadRatio: number): number {
  const parts = statLine.trim().split(/\s+/);
  if (parts[0] === 'cpu' && parts.length >= 5) {
    const nums = parts.slice(1).map((n) => Number(n) || 0);
    const total = nums.reduce((a, b) => a + b, 0);
    const idle = (nums[3] || 0) + (nums[4] || 0);
    const prev = prevCpuByServer.get(serverId);
    prevCpuByServer.set(serverId, { total, idle });

    if (prev && total > prev.total) {
      const deltaTotal = total - prev.total;
      const deltaIdle = idle - prev.idle;
      return Math.max(0, Math.min(100, Number((((deltaTotal - deltaIdle) / deltaTotal) * 100).toFixed(1))));
    }
  }
  return Math.max(0, Math.min(100, Number((fallbackLoadRatio * 100).toFixed(1))));
}

function formatDurationSeconds(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`);
  return `up ${parts.join(' ')}`;
}

function parseDiskHealth(diskRaw: string, smartRaw: string): DiskMountHealth[] {
  let smartStatus: DiskMountHealth['smartStatus'] = 'UNKNOWN';
  if (/SMART overall-health self-assessment test result:\s*PASSED|SMART Health Status:\s*OK/i.test(smartRaw)) {
    smartStatus = 'PASSED';
  } else if (/SMART overall-health self-assessment test result:\s*FAILED|SMART Health Status:\s*(?:FAILED|CRITICAL)/i.test(smartRaw)) {
    smartStatus = 'FAILED';
  }

  const mounts: DiskMountHealth[] = [];
  const seen = new Set<string>();

  for (const line of diskRaw.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('Filesystem')) continue;
    const cols = line.trim().split(/\s+/);
    let fsName = cols[0];
    let fsType: string | undefined;
    let totalKb = 0;
    let usedKb = 0;
    let mountpoint = '';

    if (cols.length >= 7 && cols[5].endsWith('%')) {
      fsType = cols[1];
      totalKb = Number(cols[2]) || 0;
      usedKb = Number(cols[3]) || 0;
      mountpoint = cols.slice(6).join(' ');
    } else if (cols.length >= 6 && cols[4].endsWith('%')) {
      totalKb = Number(cols[1]) || 0;
      usedKb = Number(cols[2]) || 0;
      mountpoint = cols.slice(5).join(' ');
    } else {
      continue;
    }

    if (totalKb < 500_000 || !mountpoint) continue;
    if (
      mountpoint.startsWith('/boot') ||
      mountpoint.startsWith('/hostfs/boot') ||
      mountpoint.startsWith('/sys') ||
      mountpoint.startsWith('/proc') ||
      mountpoint.startsWith('/dev') ||
      mountpoint.startsWith('/system') ||
      mountpoint.startsWith('/vendor') ||
      mountpoint.startsWith('/apex') ||
      mountpoint.startsWith('/product') ||
      mountpoint.startsWith('/odm') ||
      fsType === 'efivarfs'
    ) {
      continue;
    }
    if (seen.has(mountpoint)) continue;
    seen.add(mountpoint);

    const totalGb = Number((totalKb / 1024 / 1024).toFixed(1));
    const usedGb = Number((usedKb / 1024 / 1024).toFixed(1));
    const usedPercent = Math.round((usedKb / totalKb) * 100);
    const isNetworkMount = fsType?.startsWith('nfs') || fsName.includes(':/');
    const health: DiskMountHealth['health'] =
      smartStatus === 'FAILED' || usedPercent >= 90
        ? 'critical'
        : usedPercent >= 78
          ? 'warning'
          : 'healthy';

    mounts.push({
      filesystem: fsName,
      mountpoint,
      fsType,
      usedGb,
      totalGb,
      usedPercent,
      smartStatus: isNetworkMount ? undefined : smartStatus,
      health,
      isNetworkMount,
    });
  }

  return mounts;
}

export function parseProbeOutput(
  server: ServerConfig,
  raw: string,
  containers: ContainerInfo[],
): HostTelemetry {
  const sections: Record<string, string> = {};
  let current = '';
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^__(UPTIME|LOAD|STAT|MEM|DISK|SMART|TEMP|BATT)__$/);
    if (match) {
      current = match[1];
      sections[current] = '';
    } else if (current) {
      sections[current] = (sections[current] ? sections[current] + '\n' : '') + line;
    }
  }

  let uptime = 'online';
  const uptimeVal = Number((sections.UPTIME || '').trim().split(/\s+/)[0]);
  if (!Number.isNaN(uptimeVal) && uptimeVal > 0) {
    uptime = formatDurationSeconds(uptimeVal);
  } else if (sections.UPTIME?.trim()) {
    uptime = sections.UPTIME.trim();
  }

  let loadAvg: [number, number, number] | undefined;
  const loadParts = (sections.LOAD || '').trim().split(/\s+/);
  if (loadParts.length >= 3) {
    loadAvg = [Number(loadParts[0]) || 0, Number(loadParts[1]) || 0, Number(loadParts[2]) || 0];
  }

  const memMap: Record<string, number> = {};
  for (const line of (sections.MEM || '').split('\n')) {
    const m = line.match(/^(\w+):\s+(\d+)\s+kB/);
    if (m) memMap[m[1]] = Number(m[2]);
  }
  const memTotalKb = memMap.MemTotal || server.specs.memoryGb * 1024 * 1024;
  const memAvailKb = memMap.MemAvailable ?? (memMap.MemFree || 0) + (memMap.Buffers || 0) + (memMap.Cached || 0);
  const memUsedKb = Math.max(0, memTotalKb - memAvailKb);
  const memoryTotalGb = Number((memTotalKb / 1024 / 1024).toFixed(2));
  const memoryUsedGb = Number((memUsedKb / 1024 / 1024).toFixed(2));
  const memoryPercent = memTotalKb > 0 ? Math.round((memUsedKb / memTotalKb) * 100) : 0;

  const disks = parseDiskHealth(sections.DISK || '', sections.SMART || '');
  const primaryDisk =
    disks.find((d) => d.mountpoint === '/' || d.mountpoint === '/hostfs' || d.mountpoint === '/data') ||
    disks[0];

  let temperatureC: number | undefined;
  const tempMilli = Number((sections.TEMP || '').trim());
  if (!Number.isNaN(tempMilli) && tempMilli > 1000) {
    temperatureC = Number((tempMilli / 1000).toFixed(1));
  }

  let batteryPercent: number | undefined;
  let batteryStatus: string | undefined;
  if (sections.BATT?.trim().startsWith('{')) {
    try {
      const batt = JSON.parse(sections.BATT.trim()) as {
        percentage?: number;
        status?: string;
        temperature?: number;
      };
      if (typeof batt.percentage === 'number') batteryPercent = batt.percentage;
      if (batt.status) batteryStatus = batt.status;
      if (typeof batt.temperature === 'number' && !temperatureC) {
        temperatureC = Number(batt.temperature.toFixed(1));
      }
    } catch {
      // Ignore partial Termux battery JSON
    }
  }

  const cpuPercent = parseCpuPercent(
    server.id,
    sections.STAT || '',
    loadAvg ? loadAvg[0] / Math.max(1, server.specs.cores) : 0.1,
  );

  return {
    serverId: server.id,
    online: true,
    source: 'live',
    lastUpdated: new Date().toISOString(),
    uptime,
    loadAvg,
    cpuPercent,
    memoryUsedGb,
    memoryTotalGb,
    memoryPercent,
    diskUsedGb: primaryDisk?.usedGb,
    diskTotalGb: primaryDisk?.totalGb,
    diskPercent: primaryDisk?.usedPercent,
    disks,
    batteryPercent,
    batteryStatus,
    temperatureC,
    containersRunning: containers.filter((c) => c.state === 'running').length,
    containersTotal: containers.length,
  };
}

export function createDockerClient(server: ServerConfig): Docker | null {
  if (server.docker.mode === 'socket') {
    const socketPath = server.docker.socketPath || '/var/run/docker.sock';
    if (fs.existsSync(socketPath)) {
      return new Docker({ socketPath });
    }
    return null;
  }
  if (server.docker.mode === 'tcp' && server.docker.host) {
    return new Docker({
      host: server.docker.host,
      port: server.docker.port ?? 2375,
      protocol: 'http',
    });
  }
  return null;
}

function calcDockerCpuPercent(stats: Docker.ContainerStats): number | null {
  try {
    const cpuDelta =
      stats.cpu_stats.cpu_usage.total_usage - (stats.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const systemDelta =
      (stats.cpu_stats.system_cpu_usage ?? 0) - (stats.precpu_stats?.system_cpu_usage ?? 0);
    const onlineCpus =
      stats.cpu_stats.online_cpus || stats.cpu_stats.cpu_usage.percpu_usage?.length || 1;
    if (systemDelta > 0 && cpuDelta >= 0) {
      return Number(((cpuDelta / systemDelta) * onlineCpus * 100).toFixed(2));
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

async function collectContainersViaDockerApi(server: ServerConfig, docker: Docker): Promise<ContainerInfo[]> {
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
      // Bound concurrent /stats calls so dockerd does not spike computing cgroup deltas for every container at once.
      await mapLimit(runningIds, 3, async (id) => {
        try {
          const rawStats = (await Promise.race([
            docker.getContainer(id).stats({ stream: false }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error('stats timeout')), 2200)),
          ])) as Docker.ContainerStats;
          const cache = rawStats.memory_stats?.stats?.cache ?? rawStats.memory_stats?.stats?.inactive_file ?? 0;
          const usedBytes = Math.max(0, (rawStats.memory_stats?.usage ?? 0) - cache);
          const limitBytes = rawStats.memory_stats?.limit ?? 0;
          statsMap.set(id, {
            cpu: calcDockerCpuPercent(rawStats),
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

  return list.map((item) => {
    const cleanName = (item.Names?.[0] || item.Id.slice(0, 12)).replace(/^\//, '');
    const st = statsMap.get(item.Id);
    const ports = Array.from(
      new Set(
        (item.Ports || [])
          .filter((p) => p.PublicPort || p.PrivatePort)
          .map((p) => `${p.PublicPort ? `${p.PublicPort}:` : ''}${p.PrivatePort}/${p.Type}`),
      ),
    );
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
      restartPolicy: item.HostConfig?.NetworkMode,
      ports,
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
    'docker ps -a --format "{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t{{.Label \\"com.docker.compose.project\\"}}"; echo "__STATS__"; docker stats --no-stream --format "{{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}"; echo "__DIGESTS__"; docker image ls --digests --no-trunc --format "{{.Repository}}:{{.Tag}}\\t{{.Digest}}"';
  const raw = await execSshCommand(server, cmd, 8000);
  const [psPart, restPart = ''] = raw.split('__STATS__');
  const [statsPart, digestsPart = ''] = restPart.split('__DIGESTS__');
  const statsMap = new Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>();
  const digestMap = new Map<string, string>();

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
    const st = statsMap.get(name.trim());
    const state = (['running', 'exited', 'paused', 'restarting', 'dead'].includes(stateRaw)
      ? stateRaw
      : 'unknown') as ContainerInfo['state'];
    out.push({
      id: `${server.id}-${id}`,
      name: name.trim(),
      serverId: server.id,
      image: image || '',
      imageDigest: digestMap.get((image || '').trim()) || digestMap.get(`${(image || '').trim()}:latest`),
      state,
      status: status || state,
      health: parseHealthFromStatus(status || ''),
      project: project || undefined,
      ports: portsRaw ? portsRaw.split(',').map((p) => p.trim()).filter(Boolean) : [],
      networks: [],
      mounts: [],
      cpuPercent: st?.cpu ?? null,
      memoryUsedMb: st?.memMb ?? null,
      memoryLimitMb: st?.limitMb ?? null,
    });
  }
  return out;
}

async function collectContainersViaSshCached(server: ServerConfig): Promise<ContainerInfo[]> {
  const now = Date.now();
  const cached = sshDockerCache.get(server.id);
  if (cached && now - cached.fetchedAt < SSH_DOCKER_CACHE_TTL_MS) {
    return cached.containers;
  }
  const fresh = await collectContainersViaSsh(server);
  sshDockerCache.set(server.id, { containers: fresh, fetchedAt: Date.now() });
  return fresh;
}

async function collectServerLive(server: ServerConfig): Promise<{ host: HostTelemetry; containers: ContainerInfo[] }> {
  if (server.metricsMode === 'ssh-termux') {
    const cached = termuxCache.get(server.id);
    if (cached && Date.now() - cached.fetchedAt < TERMUX_CACHE_TTL_MS) {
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
            const sshContainers = await collectContainersViaSshCached(server);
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
        containers = await collectContainersViaSshCached(server);
        dockerError = undefined;
      } catch (err) {
        dockerError = dockerError || (err instanceof Error ? err.message : String(err));
      }
    }
  }

  try {
    let probeRaw = '';
    if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
      const { stdout } = await execFileAsync('sh', ['-c', FAST_PROBE_SCRIPT], { timeout: 4500 });
      probeRaw = stdout;
    } else if (server.ssh?.enabled) {
      probeRaw = await execSshCommand(server, FAST_PROBE_SCRIPT, 7000);
    } else {
      throw new Error('No local Linux procfs or SSH metrics transport configured');
    }

    if (server.metricsMode !== 'ssh-termux') {
      const now = Date.now();
      const cachedSmart = smartCache.get(server.id);
      let smartRaw = cachedSmart?.raw ?? '';
      if (!cachedSmart || now - cachedSmart.fetchedAt >= SMART_CACHE_TTL_MS) {
        try {
          if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
            const { stdout } = await execFileAsync('sh', ['-c', SMART_PROBE_SCRIPT], { timeout: 5000 });
            smartRaw = stdout;
          } else if (server.ssh?.enabled) {
            smartRaw = await execSshCommand(server, SMART_PROBE_SCRIPT, 6000);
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
    const result = { host, containers };
    if (server.metricsMode === 'ssh-termux') {
      termuxCache.set(server.id, { result, fetchedAt: Date.now() });
    }
    return result;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const dockerOnline = containers.length > 0;
    const result: { host: HostTelemetry; containers: ContainerInfo[] } = {
      host: {
        serverId: server.id,
        online: dockerOnline,
        source: dockerOnline ? 'live' : 'fallback',
        lastUpdated: new Date().toISOString(),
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
    if (server.metricsMode === 'ssh-termux') {
      termuxCache.set(server.id, { result, fetchedAt: Date.now() });
    }
    return result;
  }
}

async function probeAppHealth(app: AppConfig): Promise<AppHealthStatus> {
  const target = app.healthUrl || app.url;
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    const res = await fetch(target, { method: 'GET', signal: controller.signal, redirect: 'manual' });
    clearTimeout(timer);
    return {
      appId: app.id,
      reachable: res.status < 500,
      statusCode: res.status,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  } catch {
    return {
      appId: app.id,
      reachable: false,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }
}

export function parseTailscaleStatusJson(raw: string): TailscaleLivePeer[] {
  try {
    const parsed = JSON.parse(raw) as {
      Self?: {
        HostName?: string;
        DNSName?: string;
        TailscaleIPs?: string[];
        OS?: string;
        Online?: boolean;
        RxBytes?: number;
        TxBytes?: number;
      };
      Peer?: Record<
        string,
        {
          HostName?: string;
          DNSName?: string;
          TailscaleIPs?: string[];
          OS?: string;
          Online?: boolean;
          CurAddr?: string;
          Relay?: string;
          RxBytes?: number;
          TxBytes?: number;
          LastSeen?: string;
        }
      >;
    };

    const peers: TailscaleLivePeer[] = [];
    if (parsed.Self) {
      peers.push({
        hostName: parsed.Self.HostName || 'self',
        dnsName: (parsed.Self.DNSName || '').replace(/\.$/, ''),
        tailscaleIp: parsed.Self.TailscaleIPs?.[0] || '',
        os: parsed.Self.OS || 'linux',
        online: parsed.Self.Online ?? true,
        rxBytes: parsed.Self.RxBytes,
        txBytes: parsed.Self.TxBytes,
      });
    }
    if (parsed.Peer) {
      for (const p of Object.values(parsed.Peer)) {
        peers.push({
          hostName: p.HostName || 'peer',
          dnsName: (p.DNSName || '').replace(/\.$/, ''),
          tailscaleIp: p.TailscaleIPs?.[0] || '',
          os: p.OS || 'unknown',
          online: Boolean(p.Online),
          curAddr: p.CurAddr || undefined,
          relay: p.Relay || undefined,
          rxBytes: p.RxBytes,
          txBytes: p.TxBytes,
          lastSeen: p.LastSeen,
        });
      }
    }
    return peers;
  } catch {
    return [];
  }
}

async function collectTailscaleLive(config: HomelabConfig): Promise<TailscaleLivePeer[]> {
  const now = Date.now();
  if (tailscaleCache && now - tailscaleCache.fetchedAt < TAILSCALE_CACHE_TTL_MS) {
    return tailscaleCache.peers;
  }

  let peers: TailscaleLivePeer[] = [];
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2500 });
    const parsed = parseTailscaleStatusJson(stdout);
    if (parsed.length > 0) peers = parsed;
  } catch {
    // Try SSH on first Linux server if local tailscale CLI isn't available (e.g. inside container)
    const sshHost = config.servers.find((s) => s.ssh?.enabled && s.metricsMode !== 'ssh-termux');
    if (sshHost) {
      try {
        const out = await execSshCommand(sshHost, 'tailscale status --json', 4000);
        peers = parseTailscaleStatusJson(out);
      } catch {
        // Ignore if unavailable
      }
    }
  }
  tailscaleCache = { peers, fetchedAt: Date.now() };
  return peers;
}

export async function collectLiveOverview(
  config: HomelabConfig,
  forceImageCheck = false,
): Promise<OverviewPayload> {
  const [hostResults, tailscalePeers] = await Promise.all([
    Promise.all(config.servers.map((srv) => collectServerLive(srv))),
    collectTailscaleLive(config),
  ]);
  const hosts: Record<string, HostTelemetry> = {};
  const rawContainers: ContainerInfo[] = [];

  for (const res of hostResults) {
    hosts[res.host.serverId] = res.host;
    rawContainers.push(...res.containers);
  }

  const containers = await enrichContainersWithUpdates(
    rawContainers,
    config.integrations.wudUrl,
    forceImageCheck,
  );

  const now = Date.now();
  let appHealth: Record<string, AppHealthStatus>;
  let appInsights: OverviewPayload['appInsights'];
  if (!forceImageCheck && appProbeCache && now - appProbeCache.fetchedAt < APP_PROBE_CACHE_TTL_MS) {
    appHealth = appProbeCache.appHealth;
    appInsights = appProbeCache.appInsights;
  } else {
    const healthResults = await Promise.all(config.apps.map(probeAppHealth));
    appHealth = {};
    for (const hr of healthResults) {
      appHealth[hr.appId] = hr;
    }

    appInsights = await collectAllAppInsights(config.apps, containers, hosts, appHealth);
    appProbeCache = { appHealth, appInsights, fetchedAt: Date.now() };
  }

  return {
    mode: 'live',
    timestamp: new Date().toISOString(),
    hosts,
    containers,
    appHealth,
    appInsights,
    tailscalePeers,
  };
}

export class TelemetryService {
  private latest: OverviewPayload | null = null;
  private timer: NodeJS.Timeout | null = null;
  private pollingEnabled = false;
  private inFlight: Promise<OverviewPayload> | null = null;
  private lastCollectedAt = 0;
  private demoMode: boolean;
  private pollIntervalMs: number;
  private listeners = new Set<(payload: OverviewPayload) => void>();

  constructor(private config: HomelabConfig) {
    this.demoMode = Boolean(config.demoMode);
    this.pollIntervalMs = Math.max(3000, config.pollIntervalMs ?? 8000);
  }

  isDemoMode(): boolean {
    return this.demoMode;
  }

  setDemoMode(enabled: boolean): void {
    this.demoMode = enabled;
    this.latest = null;
    this.lastCollectedAt = 0;
    if (this.listeners.size > 0) {
      void this.tickAndNotify();
    }
  }

  setPollIntervalMs(ms: number): void {
    this.pollIntervalMs = Math.min(60000, Math.max(3000, ms));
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
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
    };
  }

  private scheduleNext(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.pollingEnabled || this.listeners.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tickAndNotify();
    }, this.pollIntervalMs);
  }

  private async runCollection(forceImageCheck = false): Promise<OverviewPayload> {
    if (this.demoMode) {
      const data = buildDemoOverview(this.config);
      this.latest = data;
      this.lastCollectedAt = Date.now();
      return data;
    }
    if (!forceImageCheck && this.inFlight) {
      return this.inFlight;
    }
    const task = collectLiveOverview(this.config, forceImageCheck).then((data) => {
      this.latest = data;
      this.lastCollectedAt = Date.now();
      return data;
    });
    if (!forceImageCheck) {
      this.inFlight = task;
      try {
        return await task;
      } finally {
        if (this.inFlight === task) this.inFlight = null;
      }
    }
    return task;
  }

  private async tickAndNotify(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      const data = await this.runCollection(false);
      for (const listener of this.listeners) {
        listener(data);
      }
    } catch {
      // Keep last snapshot on transient poll errors
    } finally {
      this.scheduleNext();
    }
  }

  async getOverview(forceRefresh = false): Promise<OverviewPayload> {
    if (this.demoMode) {
      return buildDemoOverview(this.config);
    }
    const freshEnough = this.latest && Date.now() - this.lastCollectedAt < this.pollIntervalMs;
    if (forceRefresh || !freshEnough) {
      return this.runCollection(false);
    }
    return this.latest!;
  }

  async refreshUpdates(): Promise<OverviewPayload> {
    const data = await this.runCollection(true);
    for (const listener of this.listeners) {
      listener(data);
    }
    return data;
  }

  startPolling(): void {
    this.pollingEnabled = true;
    if (this.listeners.size > 0 && !this.timer && !this.inFlight) {
      void this.tickAndNotify();
    }
  }

  stop(): void {
    this.pollingEnabled = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }
}
