// Shared scheduling helpers for the multi-server Jobs manager (server + client + tests).

export const CRON_PRESETS: Array<{ label: string; schedule: string; description: string }> = [
  { label: '5m', schedule: '*/5 * * * *', description: 'Every 5 minutes' },
  { label: 'Hourly', schedule: '0 * * * *', description: 'Top of every hour' },
  { label: 'Daily', schedule: '0 3 * * *', description: 'Every day at 03:00 UTC' },
  { label: 'Weekly', schedule: '30 3 * * 0', description: 'Sundays at 03:30 UTC' },
  { label: '3 days', schedule: '0 4 */3 * *', description: 'Every 3 days at 04:00 UTC' },
  { label: 'Monthly', schedule: '0 2 1 * *', description: '1st of every month at 02:00 UTC' },
];

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SPECIAL_SCHEDULES: Record<string, string> = {
  '@hourly': 'Every hour',
  '@daily': 'Every day at 00:00 UTC',
  '@midnight': 'Every day at 00:00 UTC',
  '@weekly': 'Sundays at 00:00 UTC',
  '@monthly': '1st of month at 00:00 UTC',
  '@yearly': 'Jan 1 at 00:00 UTC',
  '@annually': 'Jan 1 at 00:00 UTC',
  '@reboot': 'On system boot',
};

const pad2 = (n: string | number) => String(n).padStart(2, '0');

const CRON_FIELD_BOUNDS: Array<[number, number]> = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 7], // day of week (0 and 7 are Sunday)
];

function isValidCronField(field: string, min: number, max: number): boolean {
  if (!field) return false;
  return field.split(',').every((segment) => {
    const [rangePart, stepPart] = segment.split('/');
    if (segment.split('/').length > 2) return false;
    if (stepPart !== undefined && (!/^\d+$/.test(stepPart) || Number(stepPart) < 1)) return false;
    if (rangePart === '*') return true;
    const rangePieces = rangePart.split('-');
    if (rangePieces.length > 2) return false;
    if (!rangePieces.every((n) => /^\d+$/.test(n))) return false;
    const nums = rangePieces.map(Number);
    if (nums.some((n) => n < min || n > max)) return false;
    return nums.length === 1 || nums[0] <= nums[1];
  });
}

export function isValidCronSchedule(expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  if (SPECIAL_SCHEDULES[trimmed.toLowerCase()]) return true;
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((part, idx) => isValidCronField(part, CRON_FIELD_BOUNDS[idx][0], CRON_FIELD_BOUNDS[idx][1]));
}

export function describeCronSchedule(expr: string): string {
  const raw = expr.trim();
  if (!raw) return 'Unscheduled';
  const special = SPECIAL_SCHEDULES[raw.toLowerCase()];
  if (special) return special;

  // Handle common systemd OnCalendar phrases nicely
  if (/^Sun\s+\*-\*-\*\s+(\d{1,2}):(\d{2})/i.test(raw)) {
    const m = raw.match(/(\d{1,2}):(\d{2})/);
    return m ? `Sundays ${pad2(m[1])}:${m[2]} UTC` : raw;
  }

  const parts = raw.split(/\s+/);
  if (parts.length !== 5) return raw;
  const [min, hour, dom, mon, dow] = parts;

  if (/^\*\/\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Every ${min.slice(2)} min`;
  }
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `Hourly at :${pad2(min)}`;
  }
  if (/^\d+$/.test(min) && /^\*\/\d+$/.test(hour) && dom === '*' && mon === '*' && dow === '*') {
    return `Every ${hour.slice(2)}h at :${pad2(min)}`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && mon === '*' && dow === '*') {
    return `Daily ${pad2(hour)}:${pad2(min)} UTC`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && /^\*\/\d+$/.test(dom) && mon === '*' && dow === '*') {
    return `Every ${dom.slice(2)} days ${pad2(hour)}:${pad2(min)}`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && mon === '*' && /^[0-7]$/.test(dow)) {
    return `${WEEKDAYS[Number(dow) % 7]}s ${pad2(hour)}:${pad2(min)} UTC`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && mon === '*' && dow === '*') {
    return `Monthly day ${dom} ${pad2(hour)}:${pad2(min)}`;
  }
  return raw;
}

/**
 * Returns approximate trigger hours (0..23 UTC) for a cron/systemd expression so the Jobs UI
 * can plot a lightweight 24h schedule distribution chart.
 */
export function getScheduleHoursUtc(expr: string): number[] {
  const raw = expr.trim().toLowerCase();
  if (raw === '@hourly') return Array.from({ length: 24 }, (_, h) => h);
  if (raw === '@daily' || raw === '@midnight' || raw === '@weekly' || raw === '@monthly') return [0];
  if (raw === '@reboot') return [];

  const parts = raw.split(/\s+/);
  if (parts.length !== 5) {
    const timeMatch = raw.match(/(\d{1,2}):(\d{2})/);
    if (timeMatch) {
      const h = Number(timeMatch[1]);
      return h >= 0 && h < 24 ? [h] : [];
    }
    return [];
  }
  const hourField = parts[1];
  if (hourField === '*') {
    return parts[0].startsWith('*/') || /^\d+$/.test(parts[0])
      ? Array.from({ length: 24 }, (_, h) => h)
      : [];
  }
  if (/^\*\/\d+$/.test(hourField)) {
    const step = Math.max(1, Number(hourField.slice(2)));
    const out: number[] = [];
    for (let h = 0; h < 24; h += step) out.push(h);
    return out;
  }
  const out = new Set<number>();
  for (const seg of hourField.split(',')) {
    if (/^\d+$/.test(seg)) {
      const h = Number(seg);
      if (h >= 0 && h < 24) out.add(h);
    } else if (/^\d+-\d+$/.test(seg)) {
      const [a, b] = seg.split('-').map(Number);
      for (let h = Math.max(0, a); h <= Math.min(23, b); h++) out.add(h);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

/**
 * Classifies well-known OS maintenance timers so the Jobs tab highlights homelab jobs first
 * while keeping system timers one toggle away.
 */
const SYSTEM_TIMER_PREFIXES = [
  'apt-daily',
  'apport-',
  'dpkg-db-backup',
  'e2scrub_all',
  'fstrim',
  'fwupd-refresh',
  'logrotate',
  'man-db',
  'motd-news',
  'snapd.',
  'sysstat-',
  'systemd-tmpfiles-clean',
  'ua-timer',
  'unified-monitoring-agent',
  'update-notifier-',
  'xfs_scrub_all',
];

export function isSystemTimerUnit(unitName: string): boolean {
  const lower = unitName.trim().toLowerCase();
  return SYSTEM_TIMER_PREFIXES.some((prefix) => lower.startsWith(prefix));
}
