import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Power,
  RefreshCw,
  ScrollText,
} from 'lucide-react';
import type {
  AppCategory,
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

const CATEGORY_TABS: Array<{ id: 'all' | AppCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'media', label: 'Media' },
  { id: 'photos', label: 'Photos' },
  { id: 'observability', label: 'Ops' },
  { id: 'productivity', label: 'Apps' },
  { id: 'network', label: 'Net' },
];

interface OverviewLaunchBoardProps {
  apps: AppConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  readOnly?: boolean;
  onNavigateApps: () => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onControlStack?: (serverId: string, stack: string, action: 'stop' | 'start') => Promise<void>;
}

/**
 * Minimalist Homarr-inspired app launch grid (zero duplicate charts/filters).
 */
export const OverviewLaunchBoard: React.FC<OverviewLaunchBoardProps> = ({
  apps,
  hosts,
  containers,
  appHealth,
  appInsights,
  readOnly = false,
  onNavigateApps,
  onOpenLogs,
  onControlStack,
}) => {
  const privacy = usePrivacy();
  const [catFilter, setCatFilter] = useState<'all' | AppCategory>('all');
  const [togglingStack, setTogglingStack] = useState<string | null>(null);

  const containerByKey = useMemo(() => {
    const map = new Map<string, ContainerInfo>();
    containers.forEach((c) => map.set(`${c.serverId}:${c.name}`, c));
    return map;
  }, [containers]);

  const mediaStackStates = useMemo(() => getMediaStackStates(containers), [containers]);
  const killedMediaServers = useMemo(
    () => new Set(mediaStackStates.filter((s) => s.killed).map((s) => s.serverId)),
    [mediaStackStates],
  );

  const visibleCategories = useMemo(() => {
    const present = new Set(apps.map((a) => a.category));
    return CATEGORY_TABS.filter((t) => t.id === 'all' || present.has(t.id));
  }, [apps]);

  const filteredApps = useMemo(
    () => (catFilter === 'all' ? apps : apps.filter((a) => a.category === catFilter)),
    [apps, catFilter],
  );

  const handleToggleMedia = async (serverId: string, action: 'stop' | 'start') => {
    if (!onControlStack) return;
    setTogglingStack(serverId);
    try {
      await onControlStack(serverId, 'media-stack', action);
    } finally {
      setTogglingStack(null);
    }
  };

  return (
    <div className="space-y-4">
      {apps.length > 0 && (
        <section className="@container space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <h2 className="text-sm font-semibold tracking-tight ink-1">Apps</h2>
              {visibleCategories.length > 2 && (
                <div
                  role="group"
                  aria-label="Filter apps by category"
                  className="glass-segment overflow-x-auto max-w-full scrollbar-none"
                >
                  {visibleCategories.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={catFilter === tab.id}
                      onClick={() => setCatFilter(tab.id)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer transition ${
                        catFilter === tab.id ? 'ink-1' : 'ink-3 hover:ink-1'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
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
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition disabled:opacity-50 ${
                        st.killed ? 'pill-ok hover:brightness-110' : 'pill-err hover:brightness-110'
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
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ink-2 hover:ink-1 hover:bg-white/[0.06] cursor-pointer transition"
              >
                Manage <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 @sm:grid-cols-3 @md:grid-cols-4 @[50rem]:grid-cols-6 gap-2.5">
            {filteredApps.map((app) => {
              const linked = app.containerName
                ? containerByKey.get(`${app.serverId}:${app.containerName}`)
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
                  className="glass-tile card-interactive group relative rounded-[18px] px-2.5 py-2.5 flex flex-col items-center text-center gap-1.5 overflow-hidden"
                >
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
                    className="flex flex-col items-center gap-1.5 w-full min-w-0"
                  >
                    <div className="relative">
                      <BrandMark
                        name={app.icon}
                        appId={app.id}
                        featured={hasUpdate}
                        className="h-11 w-11"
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
      )}
    </div>
  );
};
