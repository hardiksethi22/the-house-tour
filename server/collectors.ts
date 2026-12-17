import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Docker from 'dockerode';
import type {
  AdGuardStatsSnapshot,
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  DiskMountHealth,
  EdgeAndroidTelemetry,
  EdgeStorageStats,
  HomelabConfig,
  HostServiceCheck,
  HostTelemetry,
  OverviewPayload,
  ServerConfig,
  ServiceHealthState,
  SyncthingStatsSnapshot,
  TailscaleLivePeer,
} from '../shared/types.js';
import { buildAutoDiscoveredApps, findContainerForApp } from '../shared/autoApps.js';
import {
  collectAdGuardSnapshot,
  collectAllAppInsights,
  collectSyncthingSnapshot,
} from './appInsights.js';
import { buildDemoOverview } from './demoData.js';
import { probeHttpEndpoint } from './httpProbe.js';
import { enrichContainersWithUpdates } from './imageUpdates.js';
import { getSecretValue } from './secrets.js';
import {
  closeAllPooledSshClients,
  execSshCommand,
  execSshRaw,
  getServerSshConnectionInfo,
  setSshClusterServers,
} from './sshClient.js';
import { applyRecentTailmeshProbeToPeers } from './collectors/tailmesh/pingState.js';
import { hydrateHostsViaBeszel } from './beszelMetrics.js';

const execFileAsync = promisify(execFile);

interface CpuSample {
  total: number;
  idle: number;
  percent?: number;
}

const prevCpuByServer = new Map<string, CpuSample>();

const SMART_CACHE_TTL_MS = 10 * 60 * 1000;
const DISK_PROBE_CACHE_TTL_MS = 60 * 1000;
const HEALTH_PROBE_CACHE_TTL_MS = 45 * 1000;
const DOCKER_STATS_CACHE_TTL_MS = 60 * 1000;
const SSH_DOCKER_CACHE_TTL_MS = 90 * 1000;
const SSH_DOCKER_STATS_FALLBACK_TTL_MS = 120 * 1000;
const TERMUX_CACHE_TTL_MS = 25 * 1000;
const TAILSCALE_CACHE_TTL_MS = 2 * 1000;
const TAILSCALE_LOCAL_WATCH_MS = 2500;
const APP_PROBE_CACHE_TTL_MS = 20 * 1000;
const PROXY_NO_STATS_TTL_MS = 5 * 60 * 1000;

interface CachedDockerStats {
  fetchedAt: number;
  statsMap: Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>;
  digestByImageId: Map<string, string>;
  digestByRepoTag: Map<string, string>;
}

const smartCache = new Map<string, { raw: string; fetchedAt: number }>();
const diskCache = new Map<string, { raw: string; fetchedAt: number }>();
const hostHealthCache = new Map<
  string,
  { healthChecks: HostServiceCheck[]; android?: EdgeAndroidTelemetry; fetchedAt: number }
>();
const lastSeenByServer = new Map<string, string>();
const prevContainerCpuSamples = new Map<string, { totalUsage: number; systemCpuUsage: number }>();
const containerEnvPortCache = new Map<string, number | null>();
const lastContainerIdsByServer = new Map<string, string[]>();
const dockerStatsCache = new Map<string, CachedDockerStats>();
const sshDockerCache = new Map<string, { containers: ContainerInfo[]; fetchedAt: number }>();
const proxyNoStatsUntil = new Map<string, number>();
const termuxCache = new Map<string, { result: { host: HostTelemetry; containers: ContainerInfo[] }; fetchedAt: number }>();
const prevTailnetOnline = new Map<string, boolean>();
let tailscaleCache: { peers: TailscaleLivePeer[]; fetchedAt: number; viaLocalCli?: boolean } | null = null;

export function invalidateTailscaleOverviewCache(): void {
  tailscaleCache = null;
}
let appProbeCache: {
  appHealth: Record<string, AppHealthStatus>;
  appInsights: OverviewPayload['appInsights'];
  adguard?: AdGuardStatsSnapshot;
  syncthing?: SyncthingStatsSnapshot;
  discoveredApps: AppConfig[];
  discoveredSig: string;
  fetchedAt: number;
} | null = null;

/** Upper bound for one host's collection so a single slow host cannot stall the overview poll. */
export const HOST_COLLECTION_DEADLINE_MS = 25_000;
/** Forced refreshes (`?refresh=1`, secrets save) closer together than this reuse the last result. */
export const MIN_FORCED_REFRESH_INTERVAL_MS = 2_000;

export function withDeadline<T>(task: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
    timer.unref?.();
  });
  return Promise.race([task, deadline]).finally(() => clearTimeout(timer));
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

const LINUX_FAST_PROBE_SCRIPT = [
  'P=/proc; [ -d /host/proc ] && P=/host/proc',
  'echo "__UPTIME__"; cat $P/uptime 2>/dev/null || uptime || true',
  'echo "__LOAD__"; cat $P/loadavg 2>/dev/null || true',
  'echo "__STAT__"; head -n 1 $P/stat 2>/dev/null || true',
  'echo "__MEM__"; cat $P/meminfo 2>/dev/null || true',
  'echo "__TEMP__"; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || cat /sys/class/thermal/thermal_zone1/temp 2>/dev/null || true',
  'echo "__BATT__"; for b in /sys/class/power_supply/BAT*; do if [ -r "$b/capacity" ]; then c=$(cat "$b/capacity" 2>/dev/null); s=$(cat "$b/status" 2>/dev/null); if [ -n "$c" ]; then printf "{\\"percentage\\":%s,\\"status\\":\\"%s\\"}\\n" "$c" "${s:-UNKNOWN}"; break; fi; fi; done; true',
].join('; ');

const TERMUX_FAST_PROBE_SCRIPT = [
  'echo "__UPTIME__"; cat /proc/uptime 2>/dev/null || uptime || true',
  'echo "__LOAD__"; cat /proc/loadavg 2>/dev/null || true',
  'echo "__STAT__"; head -n 1 /proc/stat 2>/dev/null || (if command -v su >/dev/null; then if command -v timeout >/dev/null; then timeout 2 su -c "head -n 1 /proc/stat" </dev/null 2>/dev/null; else su -c "head -n 1 /proc/stat" </dev/null 2>/dev/null; fi; else false; fi) || (top -n 1 -b 2>/dev/null | grep -m1 "%cpu") || true',
  'echo "__MEM__"; cat /proc/meminfo 2>/dev/null || true',
  'echo "__TEMP__"; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || cat /sys/class/thermal/thermal_zone1/temp 2>/dev/null || true',
  'echo "__BATT__"; B=$( (command -v timeout >/dev/null && timeout 2 termux-battery-status 2>/dev/null) || termux-battery-status 2>/dev/null || true); if [ -n "$B" ]; then printf "%s\\n" "$B"; elif [ -r /sys/class/power_supply/battery/capacity ]; then P=/sys/class/power_supply/battery; c=$(cat $P/capacity 2>/dev/null); s=$(cat $P/status 2>/dev/null); t=$(cat $P/temp 2>/dev/null); v=$(cat $P/voltage_now 2>/dev/null); i=$(cat $P/current_now 2>/dev/null); h=$(cat $P/health 2>/dev/null); echo "__SYSFS__$c|$s|$t|$v|$i|$h"; elif command -v su >/dev/null; then RUN_SU=\'P=/sys/class/power_supply/battery; [ -r "$P/capacity" ] && echo "__SYSFS__$(cat $P/capacity 2>/dev/null)|$(cat $P/status 2>/dev/null)|$(cat $P/temp 2>/dev/null)|$(cat $P/voltage_now 2>/dev/null)|$(cat $P/current_now 2>/dev/null)|$(cat $P/health 2>/dev/null)"; dumpsys battery 2>/dev/null || true\'; if command -v timeout >/dev/null; then timeout 2 su -c "$RUN_SU" </dev/null 2>/dev/null || true; else su -c "$RUN_SU" </dev/null 2>/dev/null || true; fi; else dumpsys battery 2>/dev/null || true; fi',
].join('; ');

export function isAndroidServer(server: Pick<ServerConfig, 'platform' | 'metricsMode'>): boolean {
  return (
    server.platform === 'android' ||
    server.platform === 'edge-android' ||
    server.metricsMode === 'ssh-termux'
  );
}

export function buildFastProbeScript(
  metricsMode?: ServerConfig['metricsMode'],
  platform?: ServerConfig['platform'],
): string {
  if (metricsMode === 'ssh-termux' || platform === 'android' || platform === 'edge-android') {
    return TERMUX_FAST_PROBE_SCRIPT;
  }
  return LINUX_FAST_PROBE_SCRIPT;
}

const DISK_PROBE_SCRIPT =
  'df -kP -T -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null || df -k /data /sdcard /storage/emulated/0 / /hostfs 2>/dev/null || df -k 2>/dev/null || true';

const ANDROID_DISK_PROBE_SCRIPT =
  'df -k /data /sdcard /storage/emulated/0 / 2>/dev/null || df -k 2>/dev/null || true';

const ANDROID_EDGE_HEALTH_PROBE_SCRIPT = [
  'echo "__NORD_STATUS__"; (python3 -c "import urllib.request; print(urllib.request.urlopen(\'http://127.0.0.1:8099/\', timeout=2).read().decode())" 2>/dev/null || curl -sf --max-time 2 http://127.0.0.1:8099/ 2>/dev/null || wget -qO- -T 2 http://127.0.0.1:8099/ 2>/dev/null || true)',
  'echo "__NORD_HEALTH__"; (python3 -c "import urllib.request; print(urllib.request.urlopen(\'http://127.0.0.1:8099/health\', timeout=2).status)" 2>/dev/null || curl -s --max-time 2 -o /dev/null -w "%{http_code}" http://127.0.0.1:8099/health 2>/dev/null || echo 0)',
  'echo "__SYNCTHING_HEALTH__"; (curl -skf --max-time 2 https://127.0.0.1:8384/rest/noauth/health 2>/dev/null || curl -sf --max-time 2 http://127.0.0.1:8384/rest/noauth/health 2>/dev/null || true)',
  'echo "__EDGE_ROOT__"; RUN_ROOT=\'echo "UID=$(id -u 2>/dev/null)"; echo "WAKELOCK_FILE=$(cat /sys/power/wake_lock 2>/dev/null | tr "\\n" " ")"; echo "WAKELOCK_PROC=$(dumpsys power 2>/dev/null | grep -E "mHoldingWakeLockSuspendBlocker=true|termux.*wakelock" | head -n 2 | tr "\\n" " "; pgrep -af "termux-wake-lock|wake" 2>/dev/null | head -n 2 | tr "\\n" " ")"; echo "SYNCTHING=$(pgrep -af "syncthing" 2>/dev/null | head -n 2)"; echo "BESZEL=$(pgrep -af "beszel-agent" 2>/dev/null | head -n 2)"; echo "TAILSCALE=$(ip -o addr show 2>/dev/null | grep -oE "100\\.[0-9]+\\.[0-9]+\\.[0-9]+" | head -n 1)"; echo "TAILSCALE_PROC=$(pgrep -af "tailscale" 2>/dev/null | head -n 2)"; echo "BOOT_SCRIPTS=$(ls /data/adb/service.d 2>/dev/null | tr "\\n" " ")"\'; if command -v su >/dev/null; then if command -v timeout >/dev/null; then timeout 2 su -c "$RUN_ROOT" </dev/null 2>/dev/null || true; else su -c "$RUN_ROOT" </dev/null 2>/dev/null || true; fi; else sh -c "$RUN_ROOT" 2>/dev/null || true; fi',
].join('; ');

const LINUX_HOST_HEALTH_PROBE_SCRIPT = [
  'echo "__HC_SERVICE__"; if systemctl list-unit-files home-healthcheck.timer 2>/dev/null | grep -q home-healthcheck; then echo "TIMER=$(systemctl is-active home-healthcheck.timer 2>/dev/null || echo inactive)"; echo "SVC_ACTIVE=$(systemctl is-active home-healthcheck.service 2>/dev/null || echo inactive)"; echo "SVC_SHOW=$(systemctl show home-healthcheck.service -p Result,ExecMainStatus,ExecMainExitTimestamp --value 2>/dev/null | tr "\\n" "|")"; fi',
  'echo "__HC_TS__"; tailscale debug prefs 2>/dev/null | grep -m1 "CorpDNS" || true',
  'echo "__HC_ADGUARD__"; if docker ps --format "{{.Names}}" 2>/dev/null | grep -qi adguard || ss -ltn 2>/dev/null | grep -q ":8083 "; then echo "ADGUARD_HTTP=$(ss -ltn 2>/dev/null | grep -q ":8083 " && echo 1 || echo 0)"; echo "DNS_53=$(ss -lun 2>/dev/null | grep -E "(\\*|0\\.0\\.0\\.0|100\\.[0-9.]+|192\\.168\\.[0-9.]+):53 " >/dev/null && echo 1 || echo 0)"; fi',
  'echo "__HC_DOCKER__"; docker info --format "{{.ServerVersion}}|{{.ContainersRunning}}|{{.Containers}}" 2>/dev/null || true',
].join('; ');

const SMART_PROBE_SCRIPT =
  'for d in /dev/sd? /dev/nvme?n?; do [ -e "$d" ] && (sudo -n smartctl -H "$d" 2>/dev/null || smartctl -H "$d" 2>/dev/null || true); done; true';

export function parseCpuPercent(
  serverId: string,
  statLine: string,
  fallbackLoadRatio: number,
  metricsMode?: ServerConfig['metricsMode'],
): number {
  const topMatch = statLine.match(/(\d+(?:\.\d+)?)%cpu.*?(\d+(?:\.\d+)?)%idle/i);
  if (topMatch) {
    const totalCpu = Number(topMatch[1]);
    const idleCpu = Number(topMatch[2]);
    if (totalCpu > 0) {
      return Math.max(0, Math.min(100, Number((((totalCpu - idleCpu) / totalCpu) * 100).toFixed(1))));
    }
  }

  const parts = statLine.trim().split(/\s+/);
  if (parts[0] === 'cpu' && parts.length >= 5) {
    const nums = parts.slice(1).map((n) => Number(n) || 0);
    const total = nums.reduce((a, b) => a + b, 0);
    const idle = (nums[3] || 0) + (nums[4] || 0);
    const prev = prevCpuByServer.get(serverId);

    if (prev && total > prev.total) {
      const deltaTotal = total - prev.total;
      const deltaIdle = idle - prev.idle;
      const pct = Math.max(0, Math.min(100, Number((((deltaTotal - deltaIdle) / deltaTotal) * 100).toFixed(1))));
      prevCpuByServer.set(serverId, { total, idle, percent: pct });
      return pct;
    }
    if (prev && total === prev.total && prev.percent !== undefined) {
      return prev.percent;
    }
    prevCpuByServer.set(serverId, { total, idle, percent: prev?.percent });
    if (total > 0 && metricsMode === 'ssh-termux') {
      return Math.max(0, Math.min(100, Number((((total - idle) / total) * 100).toFixed(1))));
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

function parseDiskHealth(diskRaw: string, smartRaw: string, server?: ServerConfig): DiskMountHealth[] {
  let smartStatus: DiskMountHealth['smartStatus'] = 'UNKNOWN';
  if (/SMART overall-health self-assessment test result:\s*PASSED|SMART Health Status:\s*OK/i.test(smartRaw)) {
    smartStatus = 'PASSED';
  } else if (/SMART overall-health self-assessment test result:\s*FAILED|SMART Health Status:\s*(?:FAILED|CRITICAL)/i.test(smartRaw)) {
    smartStatus = 'FAILED';
  }

  const mounts: DiskMountHealth[] = [];
  const seen = new Set<string>();
  const isTermux = Boolean(server && isAndroidServer(server));

  for (const line of diskRaw.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('Filesystem')) continue;
    const cols = line.trim().split(/\s+/);
    const fsName = cols[0];
    let fsType: string | undefined;
    let totalKb: number;
    let usedKb: number;
    let mountpoint: string;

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
    if (fsName === 'tmpfs' || fsName === 'magisk' || fsName.startsWith('overlay')) continue;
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
      mountpoint.startsWith('/my_') ||
      fsType === 'efivarfs'
    ) {
      continue;
    }
    if (isTermux && mountpoint === '/' && totalKb < 2_000_000) {
      continue;
    }

    const displayMount =
      isTermux && mountpoint === '/data/user/0'
        ? '/data'
        : isTermux && (mountpoint === '/storage/emulated/0' || mountpoint === '/storage/self/primary')
          ? '/sdcard'
          : mountpoint;

    // Android mirrors /data and /storage/emulated with identical blocks; keep primary mount once
    if (
      seen.has(displayMount) ||
      (isTermux &&
        (mountpoint === '/storage/emulated' || displayMount === '/sdcard') &&
        seen.has('/data') &&
        mounts.some((m) => m.mountpoint === '/data' && Math.round(totalKb / 1024 / 1024) === Math.round(m.totalGb)))
    ) {
      continue;
    }
    seen.add(displayMount);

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
      mountpoint: displayMount,
      fsType,
      usedGb,
      totalGb,
      usedPercent,
      smartStatus: isNetworkMount || isTermux ? undefined : smartStatus,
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
  const rawUptime = (sections.UPTIME || '').trim();
  const uptimeVal = Number(rawUptime.split(/\s+/)[0]);
  if (!Number.isNaN(uptimeVal) && uptimeVal > 0) {
    uptime = formatDurationSeconds(uptimeVal);
  } else if (rawUptime) {
    uptime = rawUptime.replace(/,?\s*load average:.*$/i, '').replace(/^\d{1,2}:\d{2}:\d{2}\s+/, '').trim() || rawUptime;
  }

  let loadAvg: [number, number, number] | undefined;
  const loadParts = (sections.LOAD || '').trim().split(/\s+/);
  if (loadParts.length >= 3 && !Number.isNaN(Number(loadParts[0]))) {
    loadAvg = [Number(loadParts[0]) || 0, Number(loadParts[1]) || 0, Number(loadParts[2]) || 0];
  } else {
    const m = rawUptime.match(/load average:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/i);
    if (m) {
      loadAvg = [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0];
    }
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

  const swapTotalKb = memMap.SwapTotal || 0;
  const swapFreeKb = memMap.SwapFree ?? swapTotalKb;
  const swapUsedKb = Math.max(0, swapTotalKb - swapFreeKb);
  const swapTotalGb = swapTotalKb > 0 ? Number((swapTotalKb / 1024 / 1024).toFixed(2)) : undefined;
  const swapUsedGb = swapTotalKb > 0 ? Number((swapUsedKb / 1024 / 1024).toFixed(2)) : undefined;

  const disks = parseDiskHealth(sections.DISK || '', sections.SMART || '', server);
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
  let batteryVoltageMv: number | undefined;
  let batteryCurrentMa: number | undefined;
  let batteryHealth: string | undefined;
  let batteryTempC: number | undefined;
  const battRaw = (sections.BATT || '').trim();
  const sysfsLine = battRaw
    .split(/\r?\n/)
    .find((line) => line.startsWith('__SYSFS__'));
  if (sysfsLine) {
    const [capRaw, statusRaw, tempRaw, voltRaw, currRaw, healthRaw] = sysfsLine
      .slice('__SYSFS__'.length)
      .split('|');
    const capNum = Number(capRaw);
    if (!Number.isNaN(capNum) && capRaw !== '') batteryPercent = capNum;
    if (statusRaw && statusRaw.trim()) batteryStatus = statusRaw.trim();
    const rawDeciTemp = Number(tempRaw);
    if (!Number.isNaN(rawDeciTemp) && rawDeciTemp > 0) {
      batteryTempC = Number((rawDeciTemp > 1000 ? rawDeciTemp / 1000 : rawDeciTemp / 10).toFixed(1));
      if (!temperatureC) temperatureC = batteryTempC;
    }
    const rawUv = Number(voltRaw);
    if (!Number.isNaN(rawUv) && rawUv > 0) {
      batteryVoltageMv = Math.round(rawUv > 20000 ? rawUv / 1000 : rawUv);
    }
    const rawUa = Number(currRaw);
    if (!Number.isNaN(rawUa) && currRaw !== '') {
      batteryCurrentMa = Math.round(Math.abs(rawUa) > 10000 ? rawUa / 1000 : rawUa);
    }
    if (healthRaw && healthRaw.trim()) batteryHealth = healthRaw.trim();
  }

  if (battRaw.startsWith('{')) {
    try {
      const batt = JSON.parse(battRaw) as {
        percentage?: number;
        status?: string;
        temperature?: number;
        temp?: number;
        voltageMv?: number;
        currentMa?: number;
        health?: string;
      };
      if (typeof batt.percentage === 'number') batteryPercent = batt.percentage;
      if (batt.status) batteryStatus = batt.status;
      if (typeof batt.temperature === 'number' && !temperatureC) {
        temperatureC = Number(batt.temperature.toFixed(1));
      } else if (typeof batt.temp === 'number' && batt.temp > 0) {
        batteryTempC = Number((batt.temp > 100 ? batt.temp / 10 : batt.temp).toFixed(1));
        if (!temperatureC) temperatureC = batteryTempC;
      }
      if (typeof batt.voltageMv === 'number' && batt.voltageMv > 0) batteryVoltageMv = batt.voltageMv;
      if (typeof batt.currentMa === 'number') batteryCurrentMa = batt.currentMa;
      if (batt.health) batteryHealth = batt.health;
    } catch {
      // Ignore partial Termux battery JSON
    }
  } else if (battRaw.includes('level:')) {
    const levelMatch = battRaw.match(/level:\s*(\d+)/i);
    if (levelMatch && batteryPercent === undefined) batteryPercent = Number(levelMatch[1]);
    const acMatch = battRaw.match(/(AC|USB|Wireless)\s+powered:\s*true/i);
    const statusCodeMatch = battRaw.match(/status:\s*(\d+)/i);
    if (!batteryStatus) {
      if (statusCodeMatch?.[1] === '5' || (batteryPercent === 100 && acMatch)) batteryStatus = 'Full';
      else if (statusCodeMatch?.[1] === '4') batteryStatus = 'Not charging';
      else if (statusCodeMatch?.[1] === '2') batteryStatus = 'Charging';
      else if (statusCodeMatch?.[1] === '3') batteryStatus = 'Discharging';
      else if (acMatch) batteryStatus = 'Charging';
      else batteryStatus = 'Discharging';
    }
    const tempMatch = battRaw.match(/\btemperature:\s*(\d+)/i);
    if (tempMatch) {
      const deciC = Number(tempMatch[1]);
      if (deciC > 50 && deciC < 1000) {
        batteryTempC = batteryTempC ?? Number((deciC / 10).toFixed(1));
        if (!temperatureC) temperatureC = Number((deciC / 10).toFixed(1));
      }
    }
  }

  const cpuPercent = parseCpuPercent(
    server.id,
    sections.STAT || '',
    loadAvg ? loadAvg[0] / Math.max(1, server.specs.cores) : 0.1,
    server.metricsMode,
  );

  const hasAndroidBatteryExtra =
    batteryVoltageMv !== undefined ||
    batteryCurrentMa !== undefined ||
    batteryTempC !== undefined ||
    batteryHealth !== undefined;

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
    swapUsedGb,
    swapTotalGb,
    diskUsedGb: primaryDisk?.usedGb,
    diskTotalGb: primaryDisk?.totalGb,
    diskPercent: primaryDisk?.usedPercent,
    disks,
    batteryPercent,
    batteryStatus,
    temperatureC,
    ...(hasAndroidBatteryExtra
      ? {
          android: {
            batteryVoltageMv,
            batteryCurrentMa,
            batteryTempC,
            batteryHealth,
          },
        }
      : {}),
    containersRunning: containers.filter((c) => c.state === 'running').length,
    containersTotal: containers.length,
  };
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

  // Inspect host-networked dashboard/web containers once to read their true PORT= env (e.g. PORT=3003)
  await mapLimit(
    list.filter(
      (item) =>
        item.State === 'running' &&
        (item.Ports || []).length === 0 &&
        item.HostConfig?.NetworkMode === 'host' &&
        !containerEnvPortCache.has(item.Id) &&
        ((item.Names?.[0] || '').toLowerCase().includes('house-tour') ||
          item.Image.toLowerCase().includes('the-house-tour')),
    ),
    2,
    async (item) => {
      try {
        const info = await Promise.race([
          docker.getContainer(item.Id).inspect(),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('inspect timeout')), 1500)),
        ]);
        const portEnv = (info.Config?.Env || [])
          .map((e) => e.match(/^PORT=(\d+)$/))
          .find((m) => Boolean(m));
        const portNum = portEnv ? Number(portEnv[1]) : null;
        containerEnvPortCache.set(item.Id, portNum && portNum > 0 ? portNum : null);
      } catch {
        containerEnvPortCache.set(item.Id, null);
      }
    },
  );

  return list.map((item) => {
    const cleanName = (item.Names?.[0] || item.Id.slice(0, 12)).replace(/^\//, '');
    const st = statsMap.get(item.Id);
    const portBindings = (item.Ports || [])
      .filter((p) => p.PrivatePort)
      .map((p) => ({
        ip: p.IP || undefined,
        publicPort: p.PublicPort || undefined,
        privatePort: p.PrivatePort,
        type: p.Type || 'tcp',
      }));
    const ports = Array.from(
      new Set(
        (item.Ports || [])
          .filter((p) => p.PublicPort || p.PrivatePort)
          .map((p) => `${p.PublicPort ? `${p.PublicPort}:` : ''}${p.PrivatePort}/${p.Type}`),
      ),
    );
    if (
      ports.length === 0 &&
      (cleanName.toLowerCase().includes('house-tour') || item.Image.toLowerCase().includes('the-house-tour'))
    ) {
      const inspectedPort = containerEnvPortCache.get(item.Id);
      const runtimePort =
        inspectedPort || (server.metricsMode === 'local-linux' ? Number(process.env.PORT) || undefined : undefined);
      if (runtimePort) {
        ports.push(`${runtimePort}:${runtimePort}/tcp`);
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
      restartPolicy: item.HostConfig?.NetworkMode,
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
    'docker ps -a --format "{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t{{.Label \\"com.docker.compose.project\\"}}"; echo "__STATS__"; docker stats --no-stream --format "{{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}"; echo "__DIGESTS__"; docker image ls --digests --no-trunc --format "{{.Repository}}:{{.Tag}}\\t{{.Digest}}"; echo "__HOSTPORTS__"; docker inspect --format "{{.Name}}\\t{{range .Config.Env}}{{.}} {{end}}" the-house-tour 2>/dev/null || true';
  const raw = await execSshCommand(server, cmd, 8000);
  const [psPart, restPart = ''] = raw.split('__STATS__');
  const [statsPart, tailPart = ''] = restPart.split('__DIGESTS__');
  const [digestsPart, hostPortsPart = ''] = tailPart.split('__HOSTPORTS__');
  const statsMap = new Map<string, { cpu: number | null; memMb: number | null; limitMb: number | null }>();
  const digestMap = new Map<string, string>();
  const envPortByName = new Map<string, number>();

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
    const ports = portsRaw ? portsRaw.split(',').map((p) => p.trim()).filter(Boolean) : [];
    const portBindings = ports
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
    const envPort = envPortByName.get(cleanName);
    if (ports.length === 0 && envPort) {
      ports.push(`${envPort}:${envPort}/tcp`);
    }
    const state = (['running', 'exited', 'paused', 'restarting', 'dead'].includes(stateRaw)
      ? stateRaw
      : 'unknown') as ContainerInfo['state'];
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

async function collectContainersViaSshCached(server: ServerConfig, ttlMs = SSH_DOCKER_CACHE_TTL_MS): Promise<ContainerInfo[]> {
  const now = Date.now();
  const cached = sshDockerCache.get(server.id);
  if (cached && now - cached.fetchedAt < ttlMs) {
    return cached.containers;
  }
  const fresh = await collectContainersViaSsh(server);
  sshDockerCache.set(server.id, { containers: fresh, fetchedAt: Date.now() });
  return fresh;
}

export function parseAndroidEdgeHealth(raw: string): {
  healthChecks: HostServiceCheck[];
  android: EdgeAndroidTelemetry;
} {
  const checkedAt = new Date().toISOString();
  const sections: Record<string, string> = {};
  let current = '';
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^__(NORD_STATUS|NORD_HEALTH|SYNCTHING_HEALTH|EDGE_ROOT)__$/);
    if (m) {
      current = m[1];
      sections[current] = '';
    } else if (current) {
      sections[current] = sections[current] ? `${sections[current]}\n${line}` : line;
    }
  }

  let storage: EdgeStorageStats | undefined;
  const nordStatusRaw = (sections.NORD_STATUS || '').trim();
  const nordHttpCode = Number((sections.NORD_HEALTH || '').trim()) || 0;
  if (nordStatusRaw.startsWith('{')) {
    try {
      const data = JSON.parse(nordStatusRaw) as Record<string, unknown>;
      const num = (k1: string, k2?: string): number | undefined => {
        const v = data[k1] ?? (k2 ? data[k2] : undefined);
        return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
      };
      const str = (k1: string, k2?: string): string | undefined => {
        const v = data[k1] ?? (k2 ? data[k2] : undefined);
        return typeof v === 'string' && v.trim() ? v.trim() : undefined;
      };
      storage = {
        stagedFilesCount: num('staged_files_count', 'stagedFilesCount') ?? num('file_count'),
        stagedSizeMb: num('staged_size_mb', 'stagedSizeMb') ?? num('total_size_mb'),
        oldestFile: str('oldest_file', 'oldestFile'),
        oldestAgeDays: num('oldest_age_days', 'oldestAgeDays'),
        daysUntilCleanup: num('days_until_oldest_file_deleted', 'daysUntilCleanup'),
        nextCleanupIn: str('next_cleanup_check_in', 'nextCleanupIn'),
        cleanupStatus: str('status', 'cleanup_status') || (nordHttpCode === 200 ? 'OK' : undefined),
        healthUrlReachable: nordHttpCode >= 200 && nordHttpCode < 400,
      };
    } catch {
      // Ignore malformed status JSON
    }
  }

  const kv: Record<string, string> = {};
  for (const line of (sections.EDGE_ROOT || '').split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      kv[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }

  const rootGranted = kv.UID === '0' ? true : kv.UID ? false : undefined;
  const wakeLockFile = (kv.WAKELOCK_FILE || '').trim();
  const wakeLockProc = (kv.WAKELOCK_PROC || '').trim();
  const wakeLockActive =
    rootGranted === undefined && !wakeLockFile && !wakeLockProc
      ? undefined
      : Boolean(wakeLockProc || (wakeLockFile && wakeLockFile !== 'none'));

  const syncthingProc = (kv.SYNCTHING || '').trim();
  const syncthingHealthBody = (sections.SYNCTHING_HEALTH || '').trim();
  const syncthingApiReachable = syncthingHealthBody.includes('OK') || syncthingHealthBody.startsWith('{');
  const syncthingRunning = Boolean(syncthingProc || syncthingApiReachable);

  const beszelAgentRunning = kv.BESZEL !== undefined ? Boolean(kv.BESZEL.trim()) : undefined;
  const tailscaleIp = (kv.TAILSCALE || '').trim();
  const tailscaleProc = (kv.TAILSCALE_PROC || '').trim();
  const tailscaleState = tailscaleIp
    ? `Connected (${tailscaleIp})`
    : tailscaleProc
      ? 'Daemon active'
      : kv.TAILSCALE !== undefined
        ? 'Offline'
        : undefined;

  const healthChecks: HostServiceCheck[] = [];
  if (nordHttpCode > 0 || storage) {
    const healthy = nordHttpCode >= 200 && nordHttpCode < 400;
    healthChecks.push({
      id: 'nord-status',
      name: 'Edge Archive Watchdog (:8099)',
      status: healthy ? 'healthy' : 'degraded',
      summary: healthy
        ? `${storage?.stagedFilesCount ?? 0} staged files · ${storage?.stagedSizeMb !== undefined ? `${storage.stagedSizeMb} MB` : 'HTTP 200'}`
        : `HTTP ${nordHttpCode || 'unreachable'}`,
      detail: storage?.nextCleanupIn ? `Next cleanup: ${storage.nextCleanupIn}` : undefined,
      checkedAt,
    });
  } else {
    healthChecks.push({
      id: 'nord-status',
      name: 'Edge Archive Watchdog (:8099)',
      status: 'offline',
      summary: 'Status server not responding on :8099',
      checkedAt,
    });
  }

  healthChecks.push({
    id: 'syncthing-edge',
    name: 'Syncthing Sync Engine',
    status: syncthingApiReachable ? 'healthy' : syncthingRunning ? 'healthy' : 'offline',
    summary: syncthingApiReachable
      ? 'REST health OK · :22000/:8384 active'
      : syncthingRunning
        ? 'App process active'
        : 'Syncthing process not detected',
    checkedAt,
  });

  healthChecks.push({
    id: 'beszel-agent',
    name: 'Beszel Agent (:45876)',
    status: beszelAgentRunning === undefined ? 'unknown' : beszelAgentRunning ? 'healthy' : 'offline',
    summary: beszelAgentRunning ? 'Agent process running' : 'Beszel agent stopped',
    checkedAt,
  });

  healthChecks.push({
    id: 'tailscale-edge',
    name: 'Tailscale Edge Mesh',
    status: tailscaleIp ? 'healthy' : tailscaleProc ? 'degraded' : 'offline',
    summary: tailscaleState || 'No tailnet status',
    checkedAt,
  });

  healthChecks.push({
    id: 'root-wakelock',
    name: 'Root & Wake-Lock Guard',
    status: rootGranted && wakeLockActive !== false ? 'healthy' : rootGranted ? 'degraded' : 'offline',
    summary: rootGranted
      ? wakeLockActive
        ? 'Magisk root active · wake-lock held'
        : 'Magisk root active · check Termux wake-lock'
      : 'Root su -c unavailable',
    detail: kv.BOOT_SCRIPTS ? `Boot scripts: ${kv.BOOT_SCRIPTS}` : undefined,
    checkedAt,
  });

  return {
    healthChecks,
    android: {
      rootGranted,
      wakeLockActive,
      tailscaleState,
      syncthingRunning,
      syncthingApiReachable,
      beszelAgentRunning,
      ...(storage ? { storage } : {}),
    },
  };
}

export function parseLinuxHostHealth(raw: string, disks: DiskMountHealth[] = []): HostServiceCheck[] {
  const checkedAt = new Date().toISOString();
  const sections: Record<string, string> = {};
  let current = '';
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^__(HC_SERVICE|HC_TS|HC_ADGUARD|HC_DOCKER)__$/);
    if (m) {
      current = m[1];
      sections[current] = '';
    } else if (current) {
      sections[current] = sections[current] ? `${sections[current]}\n${line}` : line;
    }
  }

  const checks: HostServiceCheck[] = [];
  const svcBlock = sections.HC_SERVICE || '';
  if (svcBlock.includes('TIMER=')) {
    const timer = svcBlock.match(/TIMER=(\S+)/)?.[1] || 'unknown';
    const show = svcBlock.match(/SVC_SHOW=(.+)/)?.[1] || '';
    const [resultRaw, codeRaw, exitTs] = show.split('|');
    const okTimer = timer === 'active';
    const okRun = codeRaw === '0' || resultRaw === 'success' || !codeRaw;
    checks.push({
      id: 'home-healthcheck',
      name: 'Systemd Healthcheck Timer',
      status: okTimer && okRun ? 'healthy' : okTimer ? 'degraded' : 'offline',
      summary: okTimer
        ? okRun
          ? 'home-healthcheck.timer active · last run OK'
          : `Timer active · last exit code ${codeRaw} (${resultRaw || 'failed'})`
        : `Timer ${timer}`,
      detail: exitTs?.trim() ? `Last run: ${exitTs.trim()}` : undefined,
      checkedAt,
    });
  }

  const tsLine = (sections.HC_TS || '').trim();
  if (tsLine) {
    const corpDnsEnabled = /"CorpDNS":\s*true/i.test(tsLine);
    const adguardBlock = sections.HC_ADGUARD || '';
    const isDnsServer = adguardBlock.includes('DNS_53=1');
    checks.push({
      id: 'tailscale-corpdns',
      name: 'Tailscale MagicDNS Loop Guard',
      status: corpDnsEnabled && isDnsServer ? 'degraded' : 'healthy',
      summary: corpDnsEnabled
        ? isDnsServer
          ? 'CorpDNS: true on DNS host (risk of DNS loop)'
          : 'CorpDNS: true (client mode)'
        : 'CorpDNS: false (DNS loop safe)',
      checkedAt,
    });
  }

  const adguardBlock = sections.HC_ADGUARD || '';
  if (adguardBlock.includes('ADGUARD_HTTP=1') || adguardBlock.includes('DNS_53=1')) {
    const httpOk = adguardBlock.includes('ADGUARD_HTTP=1');
    const dnsOk = adguardBlock.includes('DNS_53=1');
    checks.push({
      id: 'adguard-dns',
      name: 'AdGuard DNS & WebUI',
      status: httpOk && dnsOk ? 'healthy' : 'degraded',
      summary: `${dnsOk ? 'DNS :53 listening' : 'DNS :53 down'} · ${httpOk ? 'UI :8083 up' : 'UI :8083 down'}`,
      checkedAt,
    });
  }

  const dockerLine = (sections.HC_DOCKER || '').trim();
  if (dockerLine.includes('|')) {
    const [ver, running, total] = dockerLine.split('|');
    checks.push({
      id: 'docker-daemon',
      name: 'Docker Engine',
      status: 'healthy',
      summary: `v${ver} · ${running}/${total} running`,
      checkedAt,
    });
  }

  if (disks.length > 0) {
    const worst = disks.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a), disks[0]);
    const smartFail = disks.some((d) => d.smartStatus === 'FAILED');
    checks.push({
      id: 'storage-smart',
      name: 'Storage & SMART Health',
      status: smartFail || worst.usedPercent >= 90 ? 'offline' : worst.usedPercent >= 78 ? 'degraded' : 'healthy',
      summary: smartFail
        ? 'SMART self-test FAILED'
        : `${worst.mountpoint} at ${worst.usedPercent}% (${worst.usedGb}/${worst.totalGb} GB)`,
      checkedAt,
    });
  }

  return checks;
}

function buildUnavailableHost(server: ServerConfig, reason: string): HostTelemetry {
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

async function collectServerLive(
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
            const healthChecks = parseLinuxHostHealth(rawLinuxHealth, host.disks || []);
            host.healthChecks = healthChecks;
            hostHealthCache.set(server.id, { healthChecks, fetchedAt: now });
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

interface RawTailscaleNodeJson {
  HostName?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  OS?: string;
  Online?: boolean;
  Active?: boolean;
  CurAddr?: string;
  Relay?: string;
  RxBytes?: number;
  TxBytes?: number;
  LastSeen?: string;
  Tags?: string[];
  UserID?: number;
  KeyExpiry?: string;
  Expired?: boolean;
  PrimaryRoutes?: string[];
  AllowedIPs?: string[];
  Routes?: string[];
  AdvertisedRoutes?: string[];
  ExitNode?: boolean;
  ExitNodeOption?: boolean;
}

function expandIpv6Hextets(addr: string): number[] | null {
  const clean = addr.split('%')[0]?.trim().toLowerCase() || '';
  if (!clean) return null;
  const parts = clean.split('::');
  if (parts.length > 2) return null;

  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((parts.length === 1 && left.length !== 8) || missing < 0) return null;

  const full = [
    ...left,
    ...(parts.length === 2 ? Array<string>(missing).fill('0') : []),
    ...right,
  ];
  if (full.length !== 8) return null;

  const nums: number[] = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(hex)) return null;
    nums.push(parseInt(hex, 16));
  }
  return nums;
}

/**
 * Returns true if a CIDR is a host route (/32, /128), default exit route,
 * or Tailscale-internal CGNAT / ULA range that must not count as an advertised LAN subnet.
 */
export function isTailnetReservedOrHostCidr(cidr: string): boolean {
  const trimmed = cidr.trim().toLowerCase();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx <= 0) return true;

  const addr = trimmed.slice(0, slashIdx);
  const prefix = Number(trimmed.slice(slashIdx + 1));
  if (!Number.isInteger(prefix) || prefix <= 0) return true;

  if (addr.includes('.')) {
    if (prefix >= 32) return true;
    const octets = addr.split('.');
    if (octets.length !== 4) return true;
    const nums = octets.map((o) => (/^\d+$/.test(o) ? Number(o) : -1));
    if (nums.some((n) => n < 0 || n > 255)) return true;
    const [o1, o2] = nums;
    // Tailscale CGNAT 100.64.0.0/10
    if (o1 === 100 && o2 >= 64 && o2 <= 127 && prefix >= 10) return true;
    // Loopback / link-local
    if (o1 === 127 || (o1 === 169 && o2 === 254)) return true;
    return false;
  }

  if (addr.includes(':')) {
    if (prefix >= 128) return true;
    const hextets = expandIpv6Hextets(addr);
    if (!hextets) return true;
    // Tailscale ULA fd7a:115c:a1e0::/48
    if (hextets[0] === 0xfd7a && hextets[1] === 0x115c && hextets[2] === 0xa1e0 && prefix >= 48) {
      return true;
    }
    // IPv6 link-local fe80::/10
    if ((hextets[0] & 0xffc0) === 0xfe80) return true;
    return false;
  }

  return true;
}

export function filterSubnetRoutes(cidrs?: ReadonlyArray<string>): string[] {
  if (!cidrs || cidrs.length === 0) return [];
  const unique = new Set<string>();
  for (const raw of cidrs) {
    const trimmed = raw.trim();
    if (!trimmed || isTailnetReservedOrHostCidr(trimmed)) continue;
    unique.add(trimmed);
  }
  return Array.from(unique);
}

export function extractSubnetRoutes(node: RawTailscaleNodeJson): {
  advertisedRoutes: string[];
  approvedRoutes: string[];
} {
  const approved = filterSubnetRoutes(node.PrimaryRoutes);
  const combined = Array.from(
    new Set([
      ...approved,
      ...filterSubnetRoutes(node.AllowedIPs),
      ...filterSubnetRoutes(node.Routes),
      ...filterSubnetRoutes(node.AdvertisedRoutes),
    ]),
  );
  return {
    advertisedRoutes: combined,
    approvedRoutes: approved,
  };
}

export function parseTailscaleStatusJson(raw: string): TailscaleLivePeer[] {
  try {
    const parsed = JSON.parse(raw) as {
      Self?: RawTailscaleNodeJson;
      Peer?: Record<string, RawTailscaleNodeJson>;
      User?: Record<string, { LoginName?: string; DisplayName?: string }>;
    };

    const userLoginFor = (uid?: number): string | undefined => {
      if (uid === undefined || !parsed.User) return undefined;
      return parsed.User[String(uid)]?.LoginName;
    };

    const peers: TailscaleLivePeer[] = [];
    if (parsed.Self) {
      const routes = extractSubnetRoutes(parsed.Self);
      const hasExpiry = Boolean(parsed.Self.KeyExpiry && !parsed.Self.KeyExpiry.startsWith('0001-'));
      peers.push({
        hostName: parsed.Self.HostName || 'self',
        dnsName: (parsed.Self.DNSName || '').replace(/\.$/, ''),
        tailscaleIp: parsed.Self.TailscaleIPs?.[0] || '',
        tailscaleIps: parsed.Self.TailscaleIPs,
        os: parsed.Self.OS || 'linux',
        online: parsed.Self.Online ?? true,
        active: parsed.Self.Active,
        isSelf: true,
        rxBytes: parsed.Self.RxBytes,
        txBytes: parsed.Self.TxBytes,
        tags: parsed.Self.Tags,
        userLogin: userLoginFor(parsed.Self.UserID),
        expiryDisabled: parsed.Self.KeyExpiry ? !hasExpiry : undefined,
        keyExpiry: hasExpiry ? parsed.Self.KeyExpiry : undefined,
        advertisedRoutes: routes.advertisedRoutes,
        approvedRoutes: routes.approvedRoutes,
        exitNode: parsed.Self.ExitNode,
        exitNodeOption: parsed.Self.ExitNodeOption,
      });
    }
    if (parsed.Peer) {
      for (const p of Object.values(parsed.Peer)) {
        const routes = extractSubnetRoutes(p);
        const hasExpiry = Boolean(p.KeyExpiry && !p.KeyExpiry.startsWith('0001-'));
        peers.push({
          hostName: p.HostName || 'peer',
          dnsName: (p.DNSName || '').replace(/\.$/, ''),
          tailscaleIp: p.TailscaleIPs?.[0] || '',
          tailscaleIps: p.TailscaleIPs,
          os: p.OS || 'unknown',
          online: Boolean(p.Online),
          active: p.Active,
          curAddr: p.CurAddr || undefined,
          relay: p.Relay || undefined,
          rxBytes: p.RxBytes,
          txBytes: p.TxBytes,
          lastSeen: p.LastSeen,
          tags: p.Tags,
          userLogin: userLoginFor(p.UserID),
          expiryDisabled: p.KeyExpiry ? !hasExpiry : undefined,
          keyExpiry: hasExpiry ? p.KeyExpiry : undefined,
          advertisedRoutes: routes.advertisedRoutes,
          approvedRoutes: routes.approvedRoutes,
          exitNode: p.ExitNode,
          exitNodeOption: p.ExitNodeOption,
        });
      }
    }
    return peers;
  } catch {
    return [];
  }
}

interface TailscaleApiDeviceShape {
  id?: string;
  nodeId?: string;
  hostname?: string;
  name?: string;
  addresses?: string[];
  os?: string;
  lastSeen?: string;
  connectedToControl?: boolean;
  tags?: string[];
  user?: string;
  keyExpiryDisabled?: boolean;
  expires?: string;
  advertisedRoutes?: string[];
  enabledRoutes?: string[];
}

export function parseTailscaleApiDevices(rawJson: string): TailscaleLivePeer[] {
  const parsed = JSON.parse(rawJson) as { devices?: TailscaleApiDeviceShape[] };
  const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
  const now = Date.now();

  return devices.map((d) => {
    const dnsName = (d.name || '').replace(/\.$/, '');
    const hostName = d.hostname || dnsName.split('.')[0] || d.id || 'peer';
    const ipv4 = (d.addresses || []).find((a) => !a.includes(':')) || d.addresses?.[0] || '';
    const lastSeenMs = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
    const online =
      d.connectedToControl ??
      (!Number.isNaN(lastSeenMs) && now - lastSeenMs < 5 * 60 * 1000);
    const advertised = filterSubnetRoutes(d.advertisedRoutes);
    const approved = filterSubnetRoutes(d.enabledRoutes);

    return {
      hostName,
      dnsName,
      tailscaleIp: ipv4,
      tailscaleIps: d.addresses,
      os: d.os || 'linux',
      online,
      lastSeen: d.lastSeen,
      tags: d.tags,
      userLogin: d.user,
      expiryDisabled: d.keyExpiryDisabled,
      keyExpiry: d.keyExpiryDisabled ? undefined : d.expires,
      advertisedRoutes: advertised,
      approvedRoutes: approved,
    };
  });
}

export type TailscalePeerSourceKind = 'local-cli' | 'ssh-cli' | 'tailscale-api' | 'config-fallback';

/**
 * Fetches live Tailscale peers honoring explicit tailscale.sourceNodeId over ssh2 first
 * (for ACL-restricted cloud nodes), falling back cleanly through local CLI -> SSH -> REST API.
 */
export async function fetchTailscaleLiveSources(config: HomelabConfig): Promise<{
  peers: TailscaleLivePeer[];
  source: TailscalePeerSourceKind;
  viaLocalCli: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const explicitSource = config.tailscale?.sourceNodeId
    ? config.servers.find((s) => s.id === config.tailscale?.sourceNodeId)
    : undefined;
  const attemptedServerIds = new Set<string>();

  const trySshServer = async (srv: ServerConfig): Promise<TailscaleLivePeer[] | null> => {
    attemptedServerIds.add(srv.id);
    if (srv.ssh?.enabled === false || (!srv.ssh?.host && !srv.tailscaleIp)) return null;
    try {
      const res = await execSshRaw(srv, 'tailscale status --json', {
        timeoutMs: 4500,
        allowNonZero: true,
      });
      const parsed = parseTailscaleStatusJson(res.stdout.toString('utf8'));
      if (parsed.length > 0) return parsed;
      warnings.push(`Remote tailscale CLI on ${srv.name} returned no peers.`);
    } catch (err) {
      warnings.push(
        `SSH Tailscale collection via ${srv.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return null;
  };

  // 1. Honor explicit sourceNodeId over SSH first when pointing at a remote node
  if (explicitSource && explicitSource.metricsMode !== 'local-linux') {
    const sshPeers = await trySshServer(explicitSource);
    if (sshPeers) {
      return { peers: sshPeers, source: 'ssh-cli', viaLocalCli: false, warnings };
    }
  }

  // 2. Local tailscale CLI (skip cleanly if binary is absent in Alpine container)
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2500 });
    const parsed = parseTailscaleStatusJson(stdout);
    if (parsed.length > 0) {
      return { peers: parsed, source: 'local-cli', viaLocalCli: true, warnings };
    }
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code) : '';
    if (code !== 'ENOENT') {
      warnings.push('Local tailscale CLI unavailable or daemon not running; checking remote SSH fallback.');
    }
  }

  // 3. Fallback remote SSH node (any non-Termux Linux server not already attempted)
  const fallbackSsh = config.servers.find(
    (s) =>
      !attemptedServerIds.has(s.id) &&
      s.ssh?.enabled !== false &&
      (s.ssh?.host || s.tailscaleIp) &&
      s.metricsMode !== 'ssh-termux',
  );
  if (fallbackSsh) {
    const sshPeers = await trySshServer(fallbackSsh);
    if (sshPeers) {
      return { peers: sshPeers, source: 'ssh-cli', viaLocalCli: false, warnings };
    }
  }

  // 4. Tailscale REST API fallback
  const apiKey = getSecretValue('TAILSCALE_API_KEY');
  const tailnet = config.tailscale?.tailnet || config.tailscale?.tailnetName;
  if (apiKey && tailnet) {
    try {
      const res = await probeHttpEndpoint(
        `https://api.tailscale.com/api/v2/tailnet/${encodeURIComponent(tailnet)}/devices?fields=all`,
        {
          timeoutMs: 5000,
          readBody: true,
          allowSelfSignedFallback: false,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
          },
        },
      );
      if (res.ok && res.bodyText) {
        const parsed = parseTailscaleApiDevices(res.bodyText);
        if (parsed.length > 0) {
          return { peers: parsed, source: 'tailscale-api', viaLocalCli: false, warnings };
        }
      }
      warnings.push(`Tailscale API /devices returned HTTP ${res.status || 'error'}.`);
    } catch (err) {
      warnings.push(`Tailscale API query failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  warnings.push('Using configured Tailscale peers fallback (live tailscale CLI / API unavailable).');
  return { peers: [], source: 'config-fallback', viaLocalCli: false, warnings };
}

function appendMissingConfiguredTailnetPeers(
  livePeers: TailscaleLivePeer[],
  config: HomelabConfig,
): TailscaleLivePeer[] {
  if (livePeers.length === 0) return livePeers;
  const merged = [...livePeers];
  const tailnetSuffix = config.tailscale?.tailnetName || 'ts.net';

  for (const cp of config.tailscale?.peers || []) {
    const exists = merged.some(
      (p) =>
        p.tailscaleIp === cp.tailscaleIp ||
        p.hostName.toLowerCase() === cp.name.toLowerCase() ||
        p.hostName.toLowerCase() === cp.id.toLowerCase(),
    );
    if (exists) continue;
    const srv = config.servers.find((s) => s.id === cp.id || s.tailscaleIp === cp.tailscaleIp);
    const routes = srv?.lanIp ? [`${srv.lanIp.split('.').slice(0, 3).join('.')}.0/24`] : [];
    merged.push({
      hostName: cp.name,
      dnsName: `${cp.name}.${tailnetSuffix}`,
      tailscaleIp: cp.tailscaleIp,
      os: cp.os,
      online: false,
      advertisedRoutes: routes,
      approvedRoutes: routes,
    });
  }

  for (const srv of config.servers) {
    if (findMatchingTailnetPeer(srv, merged)) continue;
    const routes = srv.lanIp ? [`${srv.lanIp.split('.').slice(0, 3).join('.')}.0/24`] : [];
    merged.push({
      hostName: srv.name,
      dnsName: `${srv.hostname}.${tailnetSuffix}`,
      tailscaleIp: srv.tailscaleIp,
      os: srv.os,
      online: false,
      advertisedRoutes: routes,
      approvedRoutes: routes,
    });
  }

  return merged;
}

async function collectTailscaleLive(config: HomelabConfig, bypassCache = false): Promise<TailscaleLivePeer[]> {
  const now = Date.now();
  if (!bypassCache && tailscaleCache && now - tailscaleCache.fetchedAt < TAILSCALE_CACHE_TTL_MS) {
    return applyRecentTailmeshProbeToPeers(tailscaleCache.peers);
  }

  const res = await fetchTailscaleLiveSources(config);
  let peers = appendMissingConfiguredTailnetPeers(res.peers, config);
  peers = applyRecentTailmeshProbeToPeers(peers);
  tailscaleCache = { peers, fetchedAt: Date.now(), viaLocalCli: res.viaLocalCli };
  return peers;
}

function buildTailscalePeerSignature(peers: TailscaleLivePeer[]): string {
  return peers
    .map(
      (p) =>
        `${p.tailscaleIp}|${p.hostName}|${p.online ? 1 : 0}|${p.isSelf ? 1 : 0}|${p.curAddr || ''}|${p.relay || ''}`,
    )
    .sort()
    .join(';');
}

function findMatchingTailnetPeer(
  server: ServerConfig,
  peers: TailscaleLivePeer[],
): TailscaleLivePeer | undefined {
  const hLow = server.hostname.toLowerCase();
  const nLow = server.name.toLowerCase();
  return peers.find(
    (p) =>
      p.tailscaleIp === server.tailscaleIp ||
      p.hostName.toLowerCase() === hLow ||
      p.hostName.toLowerCase() === nLow ||
      p.dnsName.toLowerCase().startsWith(`${hLow}.`),
  );
}

export async function collectLiveOverview(
  config: HomelabConfig,
  forceImageCheck = false,
  bypassProbeCaches = false,
): Promise<OverviewPayload> {
  setSshClusterServers(config.servers);
  const tailscalePeers = await collectTailscaleLive(config, bypassProbeCaches);

  // If a peer just transitioned online on Tailnet, bust any cached host/docker state immediately
  for (const srv of config.servers) {
    const peer = findMatchingTailnetPeer(srv, tailscalePeers);
    if (peer) {
      const prev = prevTailnetOnline.get(srv.id);
      if (prev === false && peer.online) {
        termuxCache.delete(srv.id);
        sshDockerCache.delete(srv.id);
      }
      prevTailnetOnline.set(srv.id, peer.online);
    }
  }

  const hostResults = await Promise.all(
    config.servers.map((srv) =>
      withDeadline(
        collectServerLive(srv, bypassProbeCaches).catch((err: unknown) => ({
          host: buildUnavailableHost(srv, err instanceof Error ? err.message : String(err)),
          containers: [] as ContainerInfo[],
        })),
        HOST_COLLECTION_DEADLINE_MS,
        () => ({
          host: buildUnavailableHost(
            srv,
            `Collection timed out after ${Math.round(HOST_COLLECTION_DEADLINE_MS / 1000)}s`,
          ),
          containers: [] as ContainerInfo[],
        }),
      ),
    ),
  );
  // Offline hosts keep their last-known container IDs so their CPU baselines survive a blip.
  for (const r of hostResults) {
    if (r.host.online || r.containers.length > 0) {
      lastContainerIdsByServer.set(r.host.serverId, r.containers.map((c) => c.id.slice(-12)));
    }
  }
  for (const serverId of lastContainerIdsByServer.keys()) {
    if (!config.servers.some((srv) => srv.id === serverId)) lastContainerIdsByServer.delete(serverId);
  }
  pruneContainerCaches(new Set([...lastContainerIdsByServer.values()].flat()));
  const hosts: Record<string, HostTelemetry> = {};
  const rawContainers: ContainerInfo[] = [];

  for (const res of hostResults) {
    const srv = config.servers.find((s) => s.id === res.host.serverId);
    const peer = srv ? findMatchingTailnetPeer(srv, tailscalePeers) : undefined;
    hosts[res.host.serverId] = peer
      ? {
          ...res.host,
          lastSeen: res.host.lastSeen || (!res.host.online ? peer.lastSeen : res.host.lastUpdated),
          tailnetOnline: peer.online,
          tailnetEndpoint: !peer.online
            ? 'Offline'
            : peer.curAddr
              ? 'Direct'
              : peer.relay
                ? `DERP ${peer.relay}`
                : undefined,
        }
      : res.host;
    rawContainers.push(...res.containers);
  }

  await hydrateHostsViaBeszel(config, hosts);
  await Promise.all(
    config.servers
      .filter((srv) => isAndroidServer(srv) && !hosts[srv.id]?.android?.storage)
      .map(async (srv) => {
        const urls = [srv.tailscaleIp, srv.lanIp]
          .filter((ip, idx, arr): ip is string => Boolean(ip) && arr.indexOf(ip) === idx)
          .map((ip) => `http://${ip}:8099`);
        for (const base of urls) {
          const res = await probeHttpEndpoint(`${base}/`, { timeoutMs: 1400, readBody: true });
          if (res.status >= 200 && res.status < 400 && res.bodyText?.trim().startsWith('{')) {
            try {
              const data = JSON.parse(res.bodyText) as Record<string, unknown>;
              const num = (k1: string, k2?: string): number | undefined => {
                const v = data[k1] ?? (k2 ? data[k2] : undefined);
                return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
              };
              const str = (k1: string, k2?: string): string | undefined => {
                const v = data[k1] ?? (k2 ? data[k2] : undefined);
                return typeof v === 'string' && v.trim() ? v.trim() : undefined;
              };
              const healthRes = await probeHttpEndpoint(`${base}/health`, { timeoutMs: 1100 });
              const healthy = healthRes.status >= 200 && healthRes.status < 400;
              const storage: EdgeStorageStats = {
                stagedFilesCount: num('staged_files_count', 'stagedFilesCount') ?? num('file_count'),
                stagedSizeMb: num('staged_size_mb', 'stagedSizeMb') ?? num('total_size_mb'),
                oldestFile: str('oldest_file', 'oldestFile'),
                oldestAgeDays: num('oldest_age_days', 'oldestAgeDays'),
                daysUntilCleanup: num('days_until_oldest_file_deleted', 'daysUntilCleanup'),
                nextCleanupIn: str('next_cleanup_check_in', 'nextCleanupIn'),
                cleanupStatus: str('status', 'cleanup_status') || (healthy ? 'OK' : undefined),
                healthUrlReachable: healthy,
              };
              const current = hosts[srv.id];
              if (current) {
                const existingChecks = current.healthChecks || [];
                const statusCheck: HostServiceCheck = {
                  id: 'nord-status',
                  name: 'Edge Archive Watchdog (:8099)',
                  status: healthy ? 'healthy' : 'degraded',
                  summary: healthy
                    ? `${storage.stagedFilesCount ?? 0} staged files · ${storage.stagedSizeMb ?? 0} MB`
                    : `HTTP ${healthRes.status || 'unreachable'}`,
                  detail: storage.nextCleanupIn ? `Next cleanup: ${storage.nextCleanupIn}` : undefined,
                  checkedAt: new Date().toISOString(),
                };
                hosts[srv.id] = {
                  ...current,
                  android: { ...current.android, storage },
                  healthChecks: [
                    statusCheck,
                    ...existingChecks.filter((c) => c.id !== 'nord-status'),
                  ],
                };
              }
              break;
            } catch {
              // ignore invalid JSON
            }
          }
        }
      }),
  );
  for (const h of Object.values(hosts)) {
    if (h.online && h.lastSeen) {
      lastSeenByServer.set(h.serverId, h.lastSeen);
    } else if (!h.online && !h.lastSeen) {
      h.lastSeen = lastSeenByServer.get(h.serverId);
    }
  }

  const containers = await enrichContainersWithUpdates(
    rawContainers,
    config.integrations.wudUrl,
    forceImageCheck,
    { backgroundRegistry: !forceImageCheck },
  );

  const discoveredApps = buildAutoDiscoveredApps(config.apps, containers, config.servers, {
    selfPort: Number(process.env.PORT) || 3000,
  });
  const discoveredSig = discoveredApps.map((a) => `${a.id}:${a.url}`).join('|');

  const now = Date.now();
  let appHealth: Record<string, AppHealthStatus>;
  let appInsights: OverviewPayload['appInsights'];
  let adguard: AdGuardStatsSnapshot | undefined;
  let syncthing: SyncthingStatsSnapshot | undefined;
  if (
    !forceImageCheck &&
    !bypassProbeCaches &&
    appProbeCache &&
    appProbeCache.discoveredSig === discoveredSig &&
    now - appProbeCache.fetchedAt < APP_PROBE_CACHE_TTL_MS
  ) {
    appHealth = appProbeCache.appHealth;
    appInsights = appProbeCache.appInsights;
    adguard = appProbeCache.adguard;
    syncthing = appProbeCache.syncthing;
  } else {
    const serverById = new Map(config.servers.map((s) => [s.id, s]));
    const allAppsToProbe = [...config.apps, ...discoveredApps];
    const healthResults = await Promise.all(
      allAppsToProbe.map((app) =>
        probeAppHealth(app, hosts[app.serverId]?.online, {
          containers,
          server: serverById.get(app.serverId),
        }),
      ),
    );
    appHealth = {};
    for (const hr of healthResults) {
      appHealth[hr.appId] = hr;
    }

    const [insightsMap, adguardSnap, syncthingSnap] = await Promise.all([
      collectAllAppInsights(config.apps, containers, hosts, appHealth),
      collectAdGuardSnapshot(config, containers, hosts, discoveredApps),
      collectSyncthingSnapshot(config, containers, hosts, discoveredApps),
    ]);
    appInsights = insightsMap;
    adguard = adguardSnap;
    syncthing = syncthingSnap;
    for (const app of allAppsToProbe) {
      if (appHealth[app.id]) {
        appHealth[app.id] = reconcileServiceHealth(
          app,
          appHealth[app.id],
          appInsights[app.id],
          hosts[app.serverId]?.online,
        );
      }
    }
    appProbeCache = {
      appHealth,
      appInsights,
      adguard,
      syncthing,
      discoveredApps,
      discoveredSig,
      fetchedAt: Date.now(),
    };
  }

  return {
    mode: 'live',
    timestamp: new Date().toISOString(),
    hosts,
    containers,
    discoveredApps,
    appHealth,
    appInsights,
    ...(adguard ? { adguard } : {}),
    ...(syncthing ? { syncthing } : {}),
    tailscalePeers,
  };
}

export class TelemetryService {
  private latest: OverviewPayload | null = null;
  private timer: NodeJS.Timeout | null = null;
  private tailscaleWatchTimer: NodeJS.Timeout | null = null;
  private lastTailscaleSig = '';
  private pollingEnabled = false;
  private inFlight: Promise<OverviewPayload> | null = null;
  private forcedInFlight: Promise<OverviewPayload> | null = null;
  private updatesInFlight: Promise<OverviewPayload> | null = null;
  private lastForcedAt = 0;
  private lastCollectedAt = 0;
  /** Start order of the snapshot currently in `latest`; slower, older collections never overwrite newer ones. */
  private latestSeq = 0;
  private collectionSeq = 0;
  private demoMode: boolean;
  private pollIntervalMs: number;
  private listeners = new Set<(payload: OverviewPayload) => void>();

  constructor(private config: HomelabConfig) {
    setSshClusterServers(config.servers);
    this.demoMode = Boolean(config.demoMode);
    this.pollIntervalMs = Math.max(3000, config.pollIntervalMs ?? 15000);
  }

  isDemoMode(): boolean {
    return this.demoMode;
  }

  setDemoMode(enabled: boolean): void {
    this.demoMode = enabled;
    this.latest = null;
    this.lastCollectedAt = 0;
    this.lastTailscaleSig = '';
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
    if (wasEmpty && this.pollingEnabled) {
      this.startTailscaleWatch();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        if (this.tailscaleWatchTimer) {
          clearInterval(this.tailscaleWatchTimer);
          this.tailscaleWatchTimer = null;
        }
      }
    };
  }

  private startTailscaleWatch(): void {
    if (this.tailscaleWatchTimer || !this.pollingEnabled || this.listeners.size === 0) return;
    this.tailscaleWatchTimer = setInterval(() => {
      if (!this.pollingEnabled || this.listeners.size === 0 || this.demoMode) return;
      // Fast 2.5s watch for local tailscale CLI (IPC), or 5s bounded watch for remote SSH fallback
      if (tailscaleCache && tailscaleCache.viaLocalCli === false && Date.now() - tailscaleCache.fetchedAt < Math.min(this.pollIntervalMs, 5000)) {
        return;
      }
      void this.refreshTailscaleNow();
    }, TAILSCALE_LOCAL_WATCH_MS);
    this.tailscaleWatchTimer.unref?.();
  }

  async refreshTailscaleNow(): Promise<void> {
    if (this.demoMode || !this.latest) return;
    try {
      const peers = await collectTailscaleLive(this.config, true);
      const nextSig = buildTailscalePeerSignature(peers);
      if (nextSig === this.lastTailscaleSig) return;
      this.lastTailscaleSig = nextSig;

      const nextHosts: Record<string, HostTelemetry> = { ...this.latest.hosts };
      for (const srv of this.config.servers) {
        const prevHost = nextHosts[srv.id];
        if (!prevHost) continue;
        const peer = findMatchingTailnetPeer(srv, peers);
        if (peer) {
          nextHosts[srv.id] = {
            ...prevHost,
            tailnetOnline: peer.online,
            tailnetEndpoint: !peer.online
              ? 'Offline'
              : peer.curAddr
                ? 'Direct'
                : peer.relay
                  ? `DERP ${peer.relay}`
                  : undefined,
          };
        }
      }

      const updated: OverviewPayload = {
        ...this.latest,
        timestamp: new Date().toISOString(),
        hosts: nextHosts,
        tailscalePeers: peers,
      };
      this.latest = updated;
      for (const listener of this.listeners) {
        listener(updated);
      }
    } catch {
      // Non-fatal
    }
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

  /**
   * `fresh` skips coalescing with an in-flight or recent forced collection; use it when
   * inputs changed (e.g. credentials were just saved) and an older result would be wrong.
   */
  private async runCollection(
    forceImageCheck = false,
    bypassProbeCaches = false,
    fresh = false,
  ): Promise<OverviewPayload> {
    if (this.demoMode) {
      const data = buildDemoOverview(this.config);
      this.latest = data;
      this.lastCollectedAt = Date.now();
      return data;
    }
    const kind: 'updates' | 'forced' | 'regular' = forceImageCheck ? 'updates' : bypassProbeCaches ? 'forced' : 'regular';
    const existing =
      kind === 'updates' ? this.updatesInFlight : kind === 'forced' ? this.forcedInFlight : this.inFlight;
    if (existing && !fresh) return existing;
    if (
      !fresh &&
      kind === 'forced' &&
      this.latest &&
      this.latestSeq > 0 &&
      Date.now() - this.lastForcedAt < MIN_FORCED_REFRESH_INTERVAL_MS
    ) {
      return this.latest;
    }

    const seq = ++this.collectionSeq;
    const task = collectLiveOverview(this.config, forceImageCheck, bypassProbeCaches).then((data) => {
      if (this.demoMode) return data;
      if (seq >= this.latestSeq) {
        this.latest = data;
        this.latestSeq = seq;
        this.lastCollectedAt = Date.now();
        this.lastTailscaleSig = buildTailscalePeerSignature(data.tailscalePeers);
      }
      if (kind !== 'regular') this.lastForcedAt = Date.now();
      return data;
    });
    if (kind === 'updates') this.updatesInFlight = task;
    else if (kind === 'forced') this.forcedInFlight = task;
    else this.inFlight = task;
    try {
      return await task;
    } finally {
      if (this.updatesInFlight === task) this.updatesInFlight = null;
      if (this.forcedInFlight === task) this.forcedInFlight = null;
      if (this.inFlight === task) this.inFlight = null;
    }
  }

  private async tickAndNotify(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      const data = await this.runCollection(false, false);
      for (const listener of this.listeners) {
        listener(data);
      }
    } catch {
      // Keep last snapshot on transient poll errors
    } finally {
      this.scheduleNext();
    }
  }

  async getOverview(forceRefresh = false, options: { fresh?: boolean } = {}): Promise<OverviewPayload> {
    if (this.demoMode) {
      return buildDemoOverview(this.config);
    }
    if (forceRefresh) {
      const data = await this.runCollection(false, true, options.fresh === true);
      for (const listener of this.listeners) {
        listener(data);
      }
      return data;
    }
    if (this.latest) {
      // Stale-while-revalidate: serve instant cached snapshot and refresh asynchronously when stale
      if (!this.inFlight && Date.now() - this.lastCollectedAt >= this.pollIntervalMs) {
        void this.tickAndNotify();
      }
      return this.latest;
    }
    return this.runCollection(false, false);
  }

  async refreshUpdates(): Promise<OverviewPayload> {
    const data = await this.runCollection(true, true);
    for (const listener of this.listeners) {
      listener(data);
    }
    return data;
  }

  startPolling(): void {
    this.pollingEnabled = true;
    if (this.listeners.size > 0) {
      this.startTailscaleWatch();
      if (!this.timer && !this.inFlight) {
        void this.tickAndNotify();
      }
    }
  }

  stop(): void {
    this.pollingEnabled = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.tailscaleWatchTimer) {
      clearInterval(this.tailscaleWatchTimer);
      this.tailscaleWatchTimer = null;
    }
    this.listeners.clear();
    closeAllPooledSshClients();
  }
}
