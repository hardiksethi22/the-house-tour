import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Power,
  RefreshCw,
  ScrollText,
  Star,
} from 'lucide-react';
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostTelemetry,
} from '../../../shared/types';
import { BrandMark } from './AppIcon';
import {
  getMediaStackStates,
  getServiceHealthPresentation,
  isKilledMediaStackContainer,
} from '../utils/health';
import { usePrivacy } from '../utils/privacy';

const DEFAULT_DOCK_LIMIT = 6;

interface OverviewLaunchBoardProps {
  apps: AppConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  favoriteIds?: string[];
  onToggleFavorite?: (appId: string) => void;
  readOnly?: boolean;
  onNavigateApps: () => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onControlStack?: (serverId: string, stack: string, action: 'stop' | 'start') => Promise<void>;
}

const containerKey = (serverId: string, name: string) =>
  `${serverId}:${name.trim().toLowerCase()}`;

export function selectDockApps(apps: ReadonlyArray<AppConfig>, favoriteIds: ReadonlyArray<string>, limit = DEFAULT_DOCK_LIMIT): AppConfig[] {
  if (favoriteIds.length > 0) {
    const favSet = new Set(favoriteIds);
    return apps.filter((a) => favSet.has(a.id));
  }
  const featured = apps.filter((a) => a.featured);
  if (featured.length >= limit) return featured.slice(0, limit);
  const seen = new Set(featured.map((a) => a.id));
  return [...featured, ...apps.filter((a) => !seen.has(a.id))].slice(0, limit);
}

/**
 * Focused single-row macOS-style Dock for pinned favorites (or featured / top 6 primary apps).
 * Keeps Overview calm and uncluttered while the full directory lives under Apps.
 */
export const OverviewLaunchBoard: React.FC<OverviewLaunchBoardProps> = ({
  apps,
  hosts,
  containers,
  appHealth,
  appInsights,
  favoriteIds = [],
  onToggleFavorite,
  readOnly = false,
  onNavigateApps,
  onOpenLogs,
  onControlStack,
}) => {
  const privacy = usePrivacy();
  const [togglingStack, setTogglingStack] = useState<string | null>(null);
  const favSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const containerByKey = useMemo(() => {
    const map = new Map<string, ContainerInfo>();
    containers.forEach((c) => map.set(containerKey(c.serverId, c.name), c));
    return map;
  }, [containers]);

  const mediaStackStates = useMemo(() => getMediaStackStates(containers), [containers]);
  const killedMediaServers = useMemo(
    () => new Set(mediaStackStates.filter((s) => s.killed).map((s) => s.serverId)),
    [mediaStackStates],
  );

  const hasPinned = favSet.size > 0;
  const dockApps = useMemo(() => selectDockApps(apps, favoriteIds), [apps, favoriteIds]);

  const handleToggleMedia = async (serverId: string, action: 'stop' | 'start') => {
    if (!onControlStack) return;
    setTogglingStack(serverId);
    try {
      await onControlStack(serverId, 'media-stack', action);
    } finally {
      setTogglingStack(null);
    }
  };

  if (apps.length === 0) return null;

  return (
    <section className="@container space-y-2.5" aria-label="Pinned apps dock">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-sm font-semibold tracking-tight ink-1">
            {hasPinned ? 'Pinned' : 'Quick Dock'}
          </h2>
          {hasPinned && (
            <span className="surface-chip rounded-full px-2 py-0.5 font-mono text-[11px] ink-3 tabular-nums">
              {dockApps.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onControlStack &&
            mediaStackStates.map((st) => {
              const busy = togglingStack === st.serverId;
              return (
                <button
                  key={`ov-ks-${st.serverId}`}
                  type="button"
                  disabled={busy || readOnly}
                  onClick={() => void handleToggleMedia(st.serverId, st.killed ? 'start' : 'stop')}
                  title={
                    readOnly
                      ? 'Disabled in READ_ONLY mode'
                      : st.killed
                        ? 'Start media stack & WARP'
                        : 'Kill media stack & WARP'
                  }
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-[background-color,border-color,opacity] duration-150 ease-[var(--ease-out)] disabled:opacity-50 ${
                    st.killed
                      ? 'pill-ok [@media(hover:hover)_and_(pointer:fine)]:hover:brightness-110'
                      : 'pill-err [@media(hover:hover)_and_(pointer:fine)]:hover:brightness-110'
                  }`}
                >
                  {busy ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Power className="w-3 h-3" />}
                  <span>
                    {busy
                      ? st.killed
                        ? 'Starting…'
                        : 'Stopping…'
                      : st.killed
                        ? 'Start Media'
                        : 'Stop Media'}
                  </span>
                </button>
              );
            })}
          <button
            type="button"
            onClick={onNavigateApps}
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ink-2 hover:ink-1 hover:bg-white/[0.06] cursor-pointer transition"
          >
            All {apps.length} Apps <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 @sm:grid-cols-3 @[46rem]:grid-cols-6 gap-2.5">
        {dockApps.map((app) => {
          const linked = app.containerName
            ? containerByKey.get(containerKey(app.serverId, app.containerName))
            : undefined;
          const isStandby = isKilledMediaStackContainer(linked, killedMediaServers);
          const health = appHealth[app.id];
          const insight = appInsights[app.id];
          const status = isStandby
            ? { label: 'Standby', dotClass: 'bg-zinc-500' }
            : getServiceHealthPresentation(app, health, insight, linked, hosts[app.serverId]?.online);
          const topMetric = insight?.status === 'ok' ? insight.metrics[0] : undefined;
          const hasUpdate = linked?.imageUpdate?.status === 'update-available';
          const datum = isStandby
            ? 'Standby'
            : topMetric
              ? privacy.redactText(topMetric.value)
              : health?.latencyMs !== undefined &&
                  health.reachable &&
                  health.probeSource !== 'docker-fallback' &&
                  health.probeSource !== 'docker'
                ? `${health.latencyMs}ms`
                : '';

          return (
            <div
              key={app.id}
              className="glass-tile card-interactive group relative rounded-[20px] px-3 py-3 flex flex-col items-center text-center gap-2 overflow-hidden"
            >
              {onToggleFavorite && hasPinned && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite(app.id);
                  }}
                  title={`Unpin ${app.name}`}
                  aria-label={`Unpin ${app.name}`}
                  className="tile-actions absolute top-1.5 left-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-lg surface-chip text-amber-400 cursor-pointer"
                >
                  <Star className="w-3 h-3 fill-current" />
                </button>
              )}
              {app.containerName && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenLogs(app.serverId, app.containerName!);
                  }}
                  title={`Logs for ${app.name}`}
                  aria-label={`Logs for ${app.name}`}
                  className="tile-actions absolute top-1.5 right-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-lg surface-chip ink-3 hover:ink-1 cursor-pointer"
                >
                  <ScrollText className="w-3 h-3" />
                </button>
              )}

              <a
                {...privacy.linkProps(app.url)}
                title={`${privacy.redactText(app.name)} · ${status.label}`}
                className="flex flex-col items-center gap-2 w-full min-w-0"
              >
                <div className="relative">
                  <BrandMark
                    name={app.icon}
                    appId={app.id}
                    containerName={app.containerName}
                    insightType={app.insightConfig?.type}
                    featured={hasUpdate}
                    className="h-12 w-12"
                  />
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-canvas)] ${status.dotClass}`}
                    title={status.label}
                  />
                </div>

                <div className="w-full min-w-0">
                  <div className="truncate text-[12.5px] font-semibold tracking-tight ink-1">
                    {privacy.redactText(app.name)}
                  </div>
                  {datum && (
                    <div className="text-[11px] font-mono ink-3 truncate tabular-nums">
                      {datum}
                    </div>
                  )}
                </div>
              </a>
            </div>
          );
        })}
      </div>
    </section>
  );
};
