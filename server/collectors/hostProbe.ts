// Host probe shell scripts and the pure parsers that turn their output into HostTelemetry.
import type {
  ContainerInfo,
  DiskMountHealth,
  EdgeAndroidTelemetry,
  EdgeStorageStats,
  HostAutoUpdateStatus,
  HostServiceCheck,
  HostTelemetry,
  ServerConfig,
} from '../../shared/types.js';

interface CpuSample {
  total: number;
  idle: number;
  percent?: number;
}

const prevCpuByServer = new Map<string, CpuSample>();

const LINUX_FAST_PROBE_SCRIPT = [
  'P=/proc; [ -d /host/proc ] && P=/host/proc',
  'echo "__UPTIME__"; cat $P/uptime 2>/dev/null || uptime || true',
  'echo "__LOAD__"; cat $P/loadavg 2>/dev/null || true',
  'echo "__STAT__"; head -n 1 $P/stat 2>/dev/null || true',
  'echo "__MEM__"; cat $P/meminfo 2>/dev/null || true',
  'echo "__TEMP__"; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || cat /sys/class/thermal/thermal_zone1/temp 2>/dev/null || true',
  'echo "__BATT__"; for b in /sys/class/power_supply/BAT*; do if [ -r "$b/capacity" ]; then c=$(cat "$b/capacity" 2>/dev/null); s=$(cat "$b/status" 2>/dev/null); f=$(cat "$b/charge_full" 2>/dev/null || cat "$b/energy_full" 2>/dev/null || true); d=$(cat "$b/charge_full_design" 2>/dev/null || cat "$b/energy_full_design" 2>/dev/null || true); cy=$(cat "$b/cycle_count" 2>/dev/null || true); v=$(cat "$b/voltage_now" 2>/dev/null || true); h=$(cat "$b/health" 2>/dev/null || true); if [ -n "$c" ]; then printf "{\\"percentage\\":%s,\\"status\\":\\"%s\\",\\"full\\":\\"%s\\",\\"design\\":\\"%s\\",\\"cycles\\":\\"%s\\",\\"voltageUv\\":\\"%s\\",\\"health\\":\\"%s\\"}\\n" "$c" "${s:-UNKNOWN}" "$f" "$d" "$cy" "$v" "$h"; break; fi; fi; done; true',
].join('; ');

const TERMUX_FAST_PROBE_SCRIPT = [
  'echo "__UPTIME__"; cat /proc/uptime 2>/dev/null || uptime || true',
  'echo "__LOAD__"; cat /proc/loadavg 2>/dev/null || true',
  'echo "__STAT__"; head -n 1 /proc/stat 2>/dev/null || (if command -v su >/dev/null; then if command -v timeout >/dev/null; then timeout 2 su -c "head -n 1 /proc/stat" </dev/null 2>/dev/null; else su -c "head -n 1 /proc/stat" </dev/null 2>/dev/null; fi; else false; fi) || (top -n 1 -b 2>/dev/null | grep -m1 "%cpu") || true',
  'echo "__MEM__"; cat /proc/meminfo 2>/dev/null || true',
  'echo "__TEMP__"; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || cat /sys/class/thermal/thermal_zone1/temp 2>/dev/null || true',
  'echo "__BATT__"; B=$( (command -v timeout >/dev/null && timeout 2 termux-battery-status 2>/dev/null) || termux-battery-status 2>/dev/null || true); if [ -n "$B" ]; then printf "%s\\n" "$B"; elif [ -r /sys/class/power_supply/battery/capacity ]; then P=/sys/class/power_supply/battery; c=$(cat $P/capacity 2>/dev/null); s=$(cat $P/status 2>/dev/null); t=$(cat $P/temp 2>/dev/null); v=$(cat $P/voltage_now 2>/dev/null); i=$(cat $P/current_now 2>/dev/null); h=$(cat $P/health 2>/dev/null); cy=$(cat $P/cycle_count 2>/dev/null); echo "__SYSFS__$c|$s|$t|$v|$i|$h|$cy"; elif command -v su >/dev/null; then RUN_SU=\'P=/sys/class/power_supply/battery; [ -r "$P/capacity" ] && echo "__SYSFS__$(cat $P/capacity 2>/dev/null)|$(cat $P/status 2>/dev/null)|$(cat $P/temp 2>/dev/null)|$(cat $P/voltage_now 2>/dev/null)|$(cat $P/current_now 2>/dev/null)|$(cat $P/health 2>/dev/null)|$(cat $P/cycle_count 2>/dev/null)"; dumpsys battery 2>/dev/null || true\'; if command -v timeout >/dev/null; then timeout 2 su -c "$RUN_SU" </dev/null 2>/dev/null || true; else su -c "$RUN_SU" </dev/null 2>/dev/null || true; fi; else dumpsys battery 2>/dev/null || true; fi',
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

export const DISK_PROBE_SCRIPT =
  'df -kP -T -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null || df -k /data /sdcard /storage/emulated/0 / /hostfs 2>/dev/null || df -k 2>/dev/null || true';

export const ANDROID_DISK_PROBE_SCRIPT =
  'df -k /data /sdcard /storage/emulated/0 / 2>/dev/null || df -k 2>/dev/null || true';

export const ANDROID_EDGE_HEALTH_PROBE_SCRIPT = [
  'echo "__NORD_STATUS__"; (python3 -c "import urllib.request; print(urllib.request.urlopen(\'http://127.0.0.1:8099/\', timeout=2).read().decode())" 2>/dev/null || curl -sf --max-time 2 http://127.0.0.1:8099/ 2>/dev/null || wget -qO- -T 2 http://127.0.0.1:8099/ 2>/dev/null || true)',
  'echo "__NORD_HEALTH__"; (python3 -c "import urllib.request; print(urllib.request.urlopen(\'http://127.0.0.1:8099/health\', timeout=2).status)" 2>/dev/null || curl -s --max-time 2 -o /dev/null -w "%{http_code}" http://127.0.0.1:8099/health 2>/dev/null || echo 0)',
  'echo "__SYNCTHING_HEALTH__"; (curl -skf --max-time 2 https://127.0.0.1:8384/rest/noauth/health 2>/dev/null || curl -sf --max-time 2 http://127.0.0.1:8384/rest/noauth/health 2>/dev/null || true)',
  'echo "__EDGE_ROOT__"; RUN_ROOT=\'echo "UID=$(id -u 2>/dev/null)"; echo "WAKELOCK_FILE=$(cat /sys/power/wake_lock 2>/dev/null | tr "\\n" " ")"; echo "WAKELOCK_PROC=$(dumpsys power 2>/dev/null | grep -E "mHoldingWakeLockSuspendBlocker=true|termux.*wakelock" | head -n 2 | tr "\\n" " "; pgrep -af "termux-wake-lock|wake" 2>/dev/null | head -n 2 | tr "\\n" " ")"; echo "SYNCTHING=$(pgrep -af "syncthing" 2>/dev/null | head -n 2)"; echo "BESZEL=$(pgrep -af "beszel-agent" 2>/dev/null | head -n 2)"; echo "TAILSCALE=$(ip -o addr show 2>/dev/null | grep -oE "100\\.[0-9]+\\.[0-9]+\\.[0-9]+" | head -n 1)"; echo "TAILSCALE_PROC=$(pgrep -af "tailscale" 2>/dev/null | head -n 2)"; echo "BOOT_SCRIPTS=$(ls /data/adb/service.d 2>/dev/null | tr "\\n" " ")"\'; if command -v su >/dev/null; then if command -v timeout >/dev/null; then timeout 2 su -c "$RUN_ROOT" </dev/null 2>/dev/null || true; else su -c "$RUN_ROOT" </dev/null 2>/dev/null || true; fi; else sh -c "$RUN_ROOT" 2>/dev/null || true; fi',
].join('; ');

export const LINUX_HOST_HEALTH_PROBE_SCRIPT = [
  'echo "__HC_SERVICE__"; if systemctl list-unit-files home-healthcheck.timer 2>/dev/null | grep -q home-healthcheck; then echo "TIMER=$(systemctl is-active home-healthcheck.timer 2>/dev/null || echo inactive)"; echo "SVC_ACTIVE=$(systemctl is-active home-healthcheck.service 2>/dev/null || echo inactive)"; echo "SVC_SHOW=$(systemctl show home-healthcheck.service -p Result,ExecMainStatus,ExecMainExitTimestamp --value 2>/dev/null | tr "\\n" "|")"; fi',
  'echo "__HC_TS__"; tailscale debug prefs 2>/dev/null | grep -m1 "CorpDNS" || true',
  'echo "__HC_ADGUARD__"; if docker ps --format "{{.Names}}" 2>/dev/null | grep -qi adguard || ss -ltn 2>/dev/null | grep -q ":8083 "; then echo "ADGUARD_HTTP=$(ss -ltn 2>/dev/null | grep -q ":8083 " && echo 1 || echo 0)"; echo "DNS_53=$(ss -lun 2>/dev/null | grep -E "(\\*|0\\.0\\.0\\.0|100\\.[0-9.]+|192\\.168\\.[0-9.]+):53 " >/dev/null && echo 1 || echo 0)"; fi',
  'echo "__HC_DOCKER__"; docker info --format "{{.ServerVersion}}|{{.ContainersRunning}}|{{.Containers}}" 2>/dev/null || true',
  'echo "__HC_AUTOUPDATE__"; if systemctl list-unit-files docker-autoupdate.timer 2>/dev/null | grep -q docker-autoupdate; then echo "AU_SCHEDULER=systemd"; echo "AU_TIMER=$(systemctl is-active docker-autoupdate.timer 2>/dev/null || echo inactive)"; elif [ -f /hostfs/etc/systemd/system/docker-autoupdate.timer ]; then echo "AU_SCHEDULER=systemd"; if ls /hostfs/etc/systemd/system/timers.target.wants/docker-autoupdate.timer >/dev/null 2>&1; then echo "AU_TIMER=active"; else echo "AU_TIMER=inactive"; fi; elif crontab -l 2>/dev/null | grep -q "docker-autoupdate.py"; then echo "AU_SCHEDULER=cron"; echo "AU_TIMER=active"; fi; for f in /hostfs/var/lib/docker-autoupdate/status.json /var/lib/docker-autoupdate/status.json "$HOME/.local/state/docker-autoupdate/status.json"; do if [ -r "$f" ]; then printf "AU_JSON="; tr -d "\\r\\n" < "$f"; echo ""; break; fi; done',
].join('; ');

export const SMART_PROBE_SCRIPT =
  'for d in /dev/sd? /dev/nvme?n?; do [ -e "$d" ] && (sudo -n smartctl -H -A "$d" 2>/dev/null || smartctl -H -A "$d" 2>/dev/null || sudo -n smartctl -H "$d" 2>/dev/null || smartctl -H "$d" 2>/dev/null || true); done; true';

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

function parseSmartDetails(smartRaw: string): {
  smartStatus: DiskMountHealth['smartStatus'];
  smartTempC?: number;
  smartPowerOnHours?: number;
  smartReallocatedSectors?: number;
  smartPendingSectors?: number;
} {
  let smartStatus: DiskMountHealth['smartStatus'] = 'UNKNOWN';
  if (/SMART overall-health self-assessment test result:\s*PASSED|SMART Health Status:\s*OK/i.test(smartRaw)) {
    smartStatus = 'PASSED';
  } else if (/SMART overall-health self-assessment test result:\s*FAILED|SMART Health Status:\s*(?:FAILED|CRITICAL)/i.test(smartRaw)) {
    smartStatus = 'FAILED';
  }

  let smartTempC: number | undefined;
  const ataTemp = smartRaw.match(/\b(?:Temperature_Celsius|Airflow_Temperature_Cel)\b[^\n]*\s(\d+)(?:\s*\([^)]*\))?\s*$/m);
  const nvmeTemp = smartRaw.match(/^Temperature:\s*(\d+)\s*Celsius/im);
  if (ataTemp) {
    const val = Number(ataTemp[1]);
    if (Number.isFinite(val) && val > 0 && val < 120) smartTempC = val;
  } else if (nvmeTemp) {
    const val = Number(nvmeTemp[1]);
    if (Number.isFinite(val) && val > 0 && val < 120) smartTempC = val;
  }

  let smartPowerOnHours: number | undefined;
  const pohAta = smartRaw.match(/\bPower_On_Hours\b[^\n]*\s(\d+)(?:h\S*)?\s*$/m);
  const pohNvme = smartRaw.match(/^Power On Hours:\s*([\d,]+)/im);
  if (pohAta) {
    const val = Number(pohAta[1]);
    if (Number.isFinite(val) && val >= 0) smartPowerOnHours = val;
  } else if (pohNvme) {
    const val = Number(pohNvme[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val >= 0) smartPowerOnHours = val;
  }

  let smartReallocatedSectors: number | undefined;
  const realloc = smartRaw.match(/\bReallocated_Sector_Ct\b[^\n]*\s(\d+)\s*$/m);
  if (realloc) {
    const val = Number(realloc[1]);
    if (Number.isFinite(val) && val >= 0) smartReallocatedSectors = val;
  }

  let smartPendingSectors: number | undefined;
  const pending = smartRaw.match(/\bCurrent_Pending_Sector\b[^\n]*\s(\d+)\s*$/m);
  if (pending) {
    const val = Number(pending[1]);
    if (Number.isFinite(val) && val >= 0) smartPendingSectors = val;
  }

  return {
    smartStatus,
    ...(smartTempC !== undefined ? { smartTempC } : {}),
    ...(smartPowerOnHours !== undefined ? { smartPowerOnHours } : {}),
    ...(smartReallocatedSectors !== undefined ? { smartReallocatedSectors } : {}),
    ...(smartPendingSectors !== undefined ? { smartPendingSectors } : {}),
  };
}

function parseDiskHealth(diskRaw: string, smartRaw: string, server?: ServerConfig): DiskMountHealth[] {
  const smart = parseSmartDetails(smartRaw);
  const smartStatus = smart.smartStatus;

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
    const hasBadSectors =
      !isNetworkMount &&
      !isTermux &&
      ((smart.smartReallocatedSectors ?? 0) > 0 || (smart.smartPendingSectors ?? 0) > 0);
    const health: DiskMountHealth['health'] =
      smartStatus === 'FAILED' || usedPercent >= 90
        ? 'critical'
        : usedPercent >= 78 || hasBadSectors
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
      ...(isNetworkMount || isTermux
        ? {}
        : {
            ...(smart.smartTempC !== undefined ? { smartTempC: smart.smartTempC } : {}),
            ...(smart.smartPowerOnHours !== undefined ? { smartPowerOnHours: smart.smartPowerOnHours } : {}),
            ...(smart.smartReallocatedSectors !== undefined
              ? { smartReallocatedSectors: smart.smartReallocatedSectors }
              : {}),
            ...(smart.smartPendingSectors !== undefined
              ? { smartPendingSectors: smart.smartPendingSectors }
              : {}),
          }),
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
  let batteryHealthPercent: number | undefined;
  let batteryCycles: number | undefined;
  let batteryVoltageMv: number | undefined;
  let batteryCurrentMa: number | undefined;
  let batteryHealth: string | undefined;
  let batteryTempC: number | undefined;
  const battRaw = (sections.BATT || '').trim();
  const sysfsLine = battRaw
    .split(/\r?\n/)
    .find((line) => line.startsWith('__SYSFS__'));
  if (sysfsLine) {
    const [capRaw, statusRaw, tempRaw, voltRaw, currRaw, healthRaw, cyclesRaw] = sysfsLine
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
    const rawCycles = Number(cyclesRaw);
    if (cyclesRaw && cyclesRaw.trim() !== '' && Number.isFinite(rawCycles) && rawCycles >= 0) {
      batteryCycles = Math.round(rawCycles);
    }
  }

  if (battRaw.startsWith('{')) {
    try {
      const batt = JSON.parse(battRaw) as {
        percentage?: number;
        status?: string;
        temperature?: number;
        temp?: number;
        voltageMv?: number;
        voltageUv?: number | string;
        currentMa?: number;
        health?: string;
        full?: number | string;
        design?: number | string;
        cycles?: number | string;
      };
      if (typeof batt.percentage === 'number') batteryPercent = batt.percentage;
      if (batt.status) batteryStatus = batt.status;
      if (typeof batt.temperature === 'number' && !temperatureC) {
        temperatureC = Number(batt.temperature.toFixed(1));
      } else if (typeof batt.temp === 'number' && batt.temp > 0) {
        batteryTempC = Number((batt.temp > 100 ? batt.temp / 10 : batt.temp).toFixed(1));
        if (!temperatureC) temperatureC = batteryTempC;
      }
      if (typeof batt.voltageMv === 'number' && batt.voltageMv > 0) {
        batteryVoltageMv = batt.voltageMv;
      } else if (batt.voltageUv !== undefined && String(batt.voltageUv).trim() !== '') {
        const uv = Number(batt.voltageUv);
        if (Number.isFinite(uv) && uv > 0) {
          batteryVoltageMv = Math.round(uv > 20000 ? uv / 1000 : uv);
        }
      }
      if (typeof batt.currentMa === 'number') batteryCurrentMa = batt.currentMa;
      if (batt.health && batt.health.trim()) batteryHealth = batt.health.trim();
      const fullNum = batt.full !== undefined && String(batt.full).trim() !== '' ? Number(batt.full) : Number.NaN;
      const designNum = batt.design !== undefined && String(batt.design).trim() !== '' ? Number(batt.design) : Number.NaN;
      // Guard against vendor placeholders (e.g. Android drivers returning 50).
      if (
        Number.isFinite(fullNum) &&
        Number.isFinite(designNum) &&
        fullNum > 1000 &&
        designNum > 1000 &&
        fullNum <= designNum * 1.15
      ) {
        batteryHealthPercent = Math.min(100, Math.round((fullNum / designNum) * 100));
      }
      if (batt.cycles !== undefined && String(batt.cycles).trim() !== '') {
        const cy = Number(batt.cycles);
        if (Number.isFinite(cy) && cy >= 0) batteryCycles = Math.round(cy);
      }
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
    isAndroidServer(server) &&
    (batteryVoltageMv !== undefined ||
      batteryCurrentMa !== undefined ||
      batteryTempC !== undefined ||
      batteryHealth !== undefined);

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
    ...(batteryHealthPercent !== undefined ? { batteryHealthPercent } : {}),
    ...(batteryHealth ? { batteryHealthLabel: batteryHealth } : {}),
    ...(batteryCycles !== undefined ? { batteryCycles } : {}),
    ...(batteryVoltageMv !== undefined ? { batteryVoltageMv } : {}),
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

function parseLinuxHostAutoUpdateBlock(block: string): HostAutoUpdateStatus | undefined {
  const trimmed = block.trim();
  if (!trimmed) return undefined;

  const schedulerRaw = trimmed.match(/^AU_SCHEDULER=(\S+)/m)?.[1];
  const timerRaw = trimmed.match(/^AU_TIMER=(\S+)/m)?.[1];
  const jsonLine = trimmed.match(/^AU_JSON=(.+)$/m)?.[1];

  const scheduler: HostAutoUpdateStatus['scheduler'] =
    schedulerRaw === 'systemd' || schedulerRaw === 'cron' ? schedulerRaw : undefined;
  const timerActive = timerRaw ? timerRaw === 'active' : undefined;

  let parsed: Record<string, unknown> | null = null;
  if (jsonLine) {
    try {
      const candidate = JSON.parse(jsonLine) as unknown;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  }

  if (!parsed && !scheduler && timerActive === undefined) {
    return undefined;
  }

  const rawStatus = typeof parsed?.status === 'string' ? parsed.status : undefined;
  const status: HostAutoUpdateStatus['status'] =
    rawStatus === 'ok' || rawStatus === 'partial' || rawStatus === 'error'
      ? rawStatus
      : timerActive
        ? 'scheduled'
        : 'unknown';

  const toEntryArray = (val: unknown): HostAutoUpdateStatus['updated'] =>
    Array.isArray(val)
      ? val
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            name: String(item.name || ''),
            image: String(item.image || ''),
            ...(typeof item.kind === 'string' ? { kind: item.kind } : {}),
            ...(typeof item.fromDigest === 'string' ? { fromDigest: item.fromDigest } : {}),
            ...(typeof item.toDigest === 'string' ? { toDigest: item.toDigest } : {}),
          }))
          .filter((item) => Boolean(item.name))
      : [];

  const toErrorArray = (val: unknown): HostAutoUpdateStatus['errors'] =>
    Array.isArray(val)
      ? val
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            name: String(item.name || 'host'),
            error: String(item.error || 'Unknown error'),
          }))
      : [];

  const toRunsArray = (val: unknown): HostAutoUpdateStatus['recentRuns'] =>
    Array.isArray(val)
      ? val
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            runAt: String(item.runAt || ''),
            status: (item.status === 'error' || item.status === 'partial' ? item.status : 'ok') as
              | 'ok'
              | 'partial'
              | 'error',
            updatedCount: Number(item.updatedCount) || 0,
            errorCount: Number(item.errorCount) || 0,
            ...(typeof item.durationSec === 'number' ? { durationSec: item.durationSec } : {}),
            updatedNames: Array.isArray(item.updatedNames) ? item.updatedNames.map(String) : [],
          }))
          .filter((item) => Boolean(item.runAt))
      : undefined;

  return {
    ...(typeof parsed?.host === 'string' ? { host: parsed.host } : {}),
    schedule: typeof parsed?.schedule === 'string' && parsed.schedule ? parsed.schedule : 'Weekly (Sundays)',
    ...(scheduler ? { scheduler } : {}),
    ...(timerActive !== undefined ? { timerActive } : {}),
    ...(typeof parsed?.nextRunAt === 'string' ? { nextRunAt: parsed.nextRunAt } : {}),
    ...(typeof parsed?.lastRunAt === 'string' ? { lastRunAt: parsed.lastRunAt } : {}),
    ...(typeof parsed?.durationSec === 'number' ? { durationSec: parsed.durationSec } : {}),
    status,
    checkedCount: Number(parsed?.checkedCount) || 0,
    updatedCount: Number(parsed?.updatedCount) || 0,
    upToDateCount: Number(parsed?.upToDateCount) || 0,
    skippedPinnedCount: Number(parsed?.skippedPinnedCount) || 0,
    ...(parsed?.skippedStoppedCount !== undefined
      ? { skippedStoppedCount: Number(parsed.skippedStoppedCount) || 0 }
      : {}),
    errorCount: Number(parsed?.errorCount) || 0,
    updated: toEntryArray(parsed?.updated),
    ...(Array.isArray(parsed?.upToDate) ? { upToDate: parsed.upToDate.map(String) } : {}),
    pinned: toEntryArray(parsed?.pinned),
    ...(Array.isArray(parsed?.skippedStopped)
      ? { skippedStopped: parsed.skippedStopped.map(String) }
      : {}),
    errors: toErrorArray(parsed?.errors),
    ...(typeof parsed?.prunedSpace === 'string' ? { prunedSpace: parsed.prunedSpace } : {}),
    recentRuns: toRunsArray(parsed?.recentRuns),
  };
}

export function parseLinuxHostHealthReport(
  raw: string,
  disks: DiskMountHealth[] = [],
): { healthChecks: HostServiceCheck[]; autoUpdate?: HostAutoUpdateStatus } {
  const checkedAt = new Date().toISOString();
  const sections: Record<string, string> = {};
  let current = '';
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^__(HC_SERVICE|HC_TS|HC_ADGUARD|HC_DOCKER|HC_AUTOUPDATE)__$/);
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

  const autoUpdate = sections.HC_AUTOUPDATE ? parseLinuxHostAutoUpdateBlock(sections.HC_AUTOUPDATE) : undefined;
  if (autoUpdate) {
    const checkStatus: HostServiceCheck['status'] =
      autoUpdate.status === 'error' || autoUpdate.timerActive === false
        ? 'offline'
        : autoUpdate.status === 'partial' || autoUpdate.errorCount > 0
          ? 'degraded'
          : 'healthy';
    const summaryParts = [autoUpdate.schedule];
    if (autoUpdate.lastRunAt) {
      summaryParts.push(
        `${autoUpdate.checkedCount} checked · ${autoUpdate.updatedCount} updated · ${autoUpdate.skippedPinnedCount} pinned`,
      );
      if ((autoUpdate.skippedStoppedCount ?? 0) > 0) {
        summaryParts.push(`${autoUpdate.skippedStoppedCount} stopped`);
      }
      if (autoUpdate.errorCount > 0) {
        summaryParts.push(`${autoUpdate.errorCount} errors`);
      }
    } else if (autoUpdate.timerActive) {
      summaryParts.push(`${autoUpdate.scheduler || 'schedule'} active · awaiting first run`);
    } else {
      summaryParts.push('schedule inactive');
    }
    const updatedNames = autoUpdate.updated.map((u) => u.name);
    checks.push({
      id: 'docker-autoupdate',
      name: 'Weekly Docker Auto-Update',
      status: checkStatus,
      summary: summaryParts.join(' · '),
      detail:
        updatedNames.length > 0
          ? `Updated: ${updatedNames.join(', ')}`
          : autoUpdate.nextRunAt
            ? `Next: ${autoUpdate.nextRunAt.slice(0, 16).replace('T', ' ')} UTC`
            : undefined,
      checkedAt,
    });
  }

  return { healthChecks: checks, autoUpdate };
}

export function parseLinuxHostHealth(raw: string, disks: DiskMountHealth[] = []): HostServiceCheck[] {
  return parseLinuxHostHealthReport(raw, disks).healthChecks;
}
