import type { OverviewPayload } from '../shared/types.js';
import { isReadOnlyMode } from './auth.js';
import { logger } from './logger.js';

export interface NtfyAlertConfig {
  url: string;
  topic: string;
  token?: string;
  batteryLowPct: number;
  cooldownMs: number;
}

export interface AlertEvent {
  key: string;
  title: string;
  message: string;
  priority: 'low' | 'default' | 'high';
  tags: string;
}

interface ConditionReading {
  key: string;
  active: boolean;
  immediate?: boolean;
  alert: Omit<AlertEvent, 'key'>;
  recovery: Omit<AlertEvent, 'key'>;
}

const DEFAULT_TOPIC = 'homelab-alerts';
const DEFAULT_BATTERY_LOW_PCT = 40;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
const SEND_TIMEOUT_MS = 3000;
const DEBOUNCE_POLLS = 2;

export function resolveNtfyAlertConfig(env: NodeJS.ProcessEnv = process.env): NtfyAlertConfig | null {
  const rawUrl = env.NTFY_URL?.trim();
  if (!rawUrl) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const rawTopic = (env.NTFY_TOPIC?.trim() || DEFAULT_TOPIC).replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9._-]+$/.test(rawTopic)) {
    return null;
  }

  const rawLow = Number(env.NTFY_BATTERY_LOW_PCT);
  const batteryLowPct = Number.isFinite(rawLow)
    ? Math.max(5, Math.min(90, Math.round(rawLow)))
    : DEFAULT_BATTERY_LOW_PCT;

  const rawCooldown = Number(env.NTFY_ALERT_COOLDOWN_MS);
  const cooldownMs = Number.isFinite(rawCooldown)
    ? Math.max(10_000, Math.min(24 * 60 * 60 * 1000, Math.round(rawCooldown)))
    : DEFAULT_COOLDOWN_MS;

  const token = env.NTFY_TOKEN?.trim() || undefined;
  return {
    url: parsed.href.replace(/\/+$/, ''),
    topic: rawTopic,
    ...(token ? { token } : {}),
    batteryLowPct,
    cooldownMs,
  };
}

function collectConditions(
  snapshot: OverviewPayload,
  batteryLowPct: number,
  configuredAppIds: ReadonlySet<string>,
): ConditionReading[] {
  const out: ConditionReading[] = [];

  for (const [serverId, host] of Object.entries(snapshot.hosts)) {
    out.push({
      key: `host-offline:${serverId}`,
      active: !host.online,
      alert: {
        title: `Host offline: ${serverId}`,
        message: host.error || `${serverId} stopped responding to telemetry probes.`,
        priority: 'high',
        tags: 'rotating_light,desktop_computer',
      },
      recovery: {
        title: `Host recovered: ${serverId}`,
        message: `${serverId} is back online (${host.uptime || 'live'}).`,
        priority: 'default',
        tags: 'white_check_mark,desktop_computer',
      },
    });

    if (host.online) {
      for (const disk of host.disks || []) {
        if (disk.isNetworkMount) continue;
        if (disk.smartStatus === 'FAILED') {
          out.push({
            key: `disk-smart-fail:${serverId}:${disk.mountpoint}`,
            active: true,
            immediate: true,
            alert: {
              title: `SMART FAILED: ${serverId} ${disk.mountpoint}`,
              message: `${disk.filesystem} reported SMART overall-health FAILED.`,
              priority: 'high',
              tags: 'warning,floppy_disk',
            },
            recovery: {
              title: `SMART recovered: ${serverId} ${disk.mountpoint}`,
              message: `${disk.filesystem} is no longer reporting SMART FAILED.`,
              priority: 'default',
              tags: 'white_check_mark,floppy_disk',
            },
          });
        } else if ((disk.smartReallocatedSectors ?? 0) > 0 || (disk.smartPendingSectors ?? 0) > 0) {
          out.push({
            key: `disk-sectors:${serverId}:${disk.mountpoint}`,
            active: true,
            immediate: true,
            alert: {
              title: `Disk sectors warning: ${serverId} ${disk.mountpoint}`,
              message: `${disk.smartReallocatedSectors ?? 0} reallocated, ${disk.smartPendingSectors ?? 0} pending sectors.`,
              priority: 'default',
              tags: 'warning,floppy_disk',
            },
            recovery: {
              title: `Disk sectors cleared: ${serverId} ${disk.mountpoint}`,
              message: `${disk.mountpoint} reports zero reallocated/pending sectors.`,
              priority: 'default',
              tags: 'white_check_mark,floppy_disk',
            },
          });
        } else {
          out.push({
            key: `disk-smart-fail:${serverId}:${disk.mountpoint}`,
            active: false,
            alert: {
              title: `SMART FAILED: ${serverId} ${disk.mountpoint}`,
              message: `${disk.filesystem} reported SMART overall-health FAILED.`,
              priority: 'high',
              tags: 'warning,floppy_disk',
            },
            recovery: {
              title: `SMART recovered: ${serverId} ${disk.mountpoint}`,
              message: `${disk.filesystem} SMART health is back to ${disk.smartStatus || 'OK'}.`,
              priority: 'default',
              tags: 'white_check_mark,floppy_disk',
            },
          });
          out.push({
            key: `disk-sectors:${serverId}:${disk.mountpoint}`,
            active: false,
            alert: {
              title: `Disk sectors warning: ${serverId} ${disk.mountpoint}`,
              message: 'Reallocated or pending sectors detected.',
              priority: 'default',
              tags: 'warning,floppy_disk',
            },
            recovery: {
              title: `Disk sectors cleared: ${serverId} ${disk.mountpoint}`,
              message: `${disk.mountpoint} reports zero reallocated/pending sectors.`,
              priority: 'default',
              tags: 'white_check_mark,floppy_disk',
            },
          });
        }
      }

      const isDischarging = /discharg/i.test(host.batteryStatus || '');
      const lowBattery =
        host.batteryPercent !== undefined && host.batteryPercent <= batteryLowPct && isDischarging;
      out.push({
        key: `battery-low:${serverId}`,
        active: lowBattery,
        immediate: true,
        alert: {
          title: `Low battery on ${serverId}: ${host.batteryPercent ?? '?'}%`,
          message: `Battery is discharging (${host.batteryStatus || 'unknown'}) at ${host.batteryPercent ?? '?'}%.`,
          priority: 'high',
          tags: 'battery,warning',
        },
        recovery: {
          title: `Battery recovered on ${serverId}`,
          message: `${serverId} battery is now ${host.batteryPercent ?? '?'}% (${host.batteryStatus || 'AC'}).`,
          priority: 'default',
          tags: 'electric_plug,white_check_mark',
        },
      });
    }
  }

  for (const [appId, insight] of Object.entries(snapshot.appInsights || {})) {
    if (!/frigate/i.test(appId) || /notify/i.test(appId)) continue;
    const isDegraded = insight.status === 'degraded' || insight.status === 'offline';
    out.push({
      key: `frigate-degraded:${appId}`,
      active: isDegraded,
      alert: {
        title: `Frigate degraded (${appId})`,
        message: insight.summary,
        priority: 'high',
        tags: 'video_camera,warning',
      },
      recovery: {
        title: `Frigate recovered (${appId})`,
        message: insight.summary,
        priority: 'default',
        tags: 'video_camera,white_check_mark',
      },
    });
  }

  for (const [appId, health] of Object.entries(snapshot.appHealth || {})) {
    if (!configuredAppIds.has(appId)) continue;
    const isDown = health.state === 'unreachable' || health.state === 'offline';
    out.push({
      key: `app-down:${appId}`,
      active: isDown,
      alert: {
        title: `Service unreachable: ${appId}`,
        message: health.reason || `${appId} is ${health.state}.`,
        priority: 'default',
        tags: 'warning,globe_with_meridians',
      },
      recovery: {
        title: `Service recovered: ${appId}`,
        message: `${appId} is ${health.state} again.`,
        priority: 'default',
        tags: 'white_check_mark,globe_with_meridians',
      },
    });
  }

  return out;
}

/**
 * Tracks alertable telemetry conditions across polls and emits notifications
 * strictly on state transitions after an initial silent baseline snapshot.
 */
export class AlertTracker {
  private initialized = false;
  private activeStates = new Map<string, boolean>();
  private pendingCounts = new Map<string, number>();
  private lastSentAt = new Map<string, number>();

  evaluate(
    snapshot: OverviewPayload,
    options: { batteryLowPct: number; cooldownMs: number; configuredAppIds: ReadonlySet<string>; now?: number },
  ): AlertEvent[] {
    if (snapshot.mode === 'demo') return [];
    const now = options.now ?? Date.now();
    const readings = collectConditions(snapshot, options.batteryLowPct, options.configuredAppIds);

    if (!this.initialized) {
      for (const r of readings) {
        this.activeStates.set(r.key, r.active);
      }
      this.initialized = true;
      return [];
    }

    const events: AlertEvent[] = [];
    for (const r of readings) {
      const prev = this.activeStates.get(r.key) ?? false;
      if (r.active === prev) {
        this.pendingCounts.delete(r.key);
        continue;
      }

      if (r.active) {
        const count = (this.pendingCounts.get(r.key) ?? 0) + 1;
        this.pendingCounts.set(r.key, count);
        if (!r.immediate && count < DEBOUNCE_POLLS) continue;
        this.pendingCounts.delete(r.key);
        this.activeStates.set(r.key, true);
        const last = this.lastSentAt.get(r.key);
        if (last === undefined || now - last >= options.cooldownMs) {
          this.lastSentAt.set(r.key, now);
          events.push({ key: r.key, ...r.alert });
        }
      } else {
        this.pendingCounts.delete(r.key);
        this.activeStates.set(r.key, false);
        events.push({ key: r.key, ...r.recovery });
      }
    }
    return events;
  }

  reset(): void {
    this.initialized = false;
    this.activeStates.clear();
    this.pendingCounts.clear();
    this.lastSentAt.clear();
  }
}

export async function sendNtfyAlert(config: NtfyAlertConfig, event: AlertEvent): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      Title: event.title.replace(/[\r\n]+/g, ' ').slice(0, 120),
      Priority: event.priority,
      Tags: event.tags,
      'Content-Type': 'text/plain; charset=utf-8',
    };
    if (config.token) {
      headers.Authorization = `Bearer ${config.token}`;
    }
    const res = await fetch(`${config.url}/${encodeURIComponent(config.topic)}`, {
      method: 'POST',
      headers,
      body: event.message,
      signal: controller.signal,
      redirect: 'manual',
    });
    if (!res.ok) {
      logger.warn('[ntfy] Alert delivery failed', { status: res.status, key: event.key });
      return false;
    }
    return true;
  } catch (err) {
    logger.warn('[ntfy] Alert delivery error', {
      key: event.key,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const defaultTracker = new AlertTracker();

export function resetAlertTracker(): void {
  defaultTracker.reset();
}

export function processAlertTransitions(
  snapshot: OverviewPayload,
  configuredAppIds: ReadonlySet<string>,
): void {
  if (snapshot.mode === 'demo' || isReadOnlyMode()) return;
  const config = resolveNtfyAlertConfig();
  if (!config) return;
  const events = defaultTracker.evaluate(snapshot, {
    batteryLowPct: config.batteryLowPct,
    cooldownMs: config.cooldownMs,
    configuredAppIds,
  });
  for (const event of events) {
    void sendNtfyAlert(config, event);
  }
}
