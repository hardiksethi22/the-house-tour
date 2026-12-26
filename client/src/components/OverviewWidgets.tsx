import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CalendarClock,
  Cpu,
  HardDrive,
  LayoutGrid,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type {
  AdGuardStatsSnapshot,
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostTelemetry,
  JobsSnapshot,
  SanitizedServerConfig,
  SyncthingStatsSnapshot,
} from '../../../shared/types';
import { describeCronSchedule } from '../../../shared/jobs';
import { BrandMark } from './AppIcon';
import { DonutRing, MultiAreaChart } from './ChartPrimitives';
import { DetailSideCard } from './DetailSideCard';
import { GlassSelect } from './GlassSelect';
import { formatMemoryMb } from '../utils/format';
import { getServiceHealthPresentation } from '../utils/health';
import { usePrivacy } from '../utils/privacy';
import { buildStaticDemoJobsSnapshot, STATIC_DEMO_CONFIG } from '../utils/staticDemo';

export type WidgetKind =
  | 'cpu-trend'
  | 'memory-leaders'
  | 'storage-overview'
  | 'jobs-pulse'
  | 'dns-sync'
  | 'media-photos'
  | 'app-stats'
  | 'notes';

export type WidgetSize = 'sm' | 'md' | 'lg';

export interface DashboardWidgetConfig {
  id: string;
  kind: WidgetKind;
  /** Target app id when kind === 'app-stats'. */
  appId?: string;
  /** Width preset on the 12-column desktop grid (1/3, 1/2, or full row). */
  size?: WidgetSize;
}

const WIDGET_SIZE_LABELS: Array<{ id: WidgetSize; short: string; title: string }> = [
  { id: 'sm', short: 'S', title: 'Compact (1/3 width)' },
  { id: 'md', short: 'M', title: 'Medium (1/2 width)' },
  { id: 'lg', short: 'L', title: 'Wide (Full width)' },
];

function resolveWidgetSize(w: DashboardWidgetConfig): WidgetSize {
  if (w.size === 'sm' || w.size === 'md' || w.size === 'lg') return w.size;
  return w.kind === 'cpu-trend' || w.kind === 'dns-sync' ? 'lg' : 'md';
}

const WIDGET_SPAN_CLASS: Record<WidgetSize, string> = {
  sm: 'md:col-span-6 lg:col-span-4',
  md: 'md:col-span-6 lg:col-span-6',
  lg: 'md:col-span-12 lg:col-span-12',
};

const STORAGE_KEY = 'homelab_widgets_v2';
const NOTES_STORAGE_KEY = 'homelab_widget_notes_v1';
const HOST_SERIES_PALETTE = ['#6ba8f5', '#7ac4a5', '#dda171', '#b49df0', '#e88da3', '#e0b95f'];

const DEFAULT_WIDGETS: DashboardWidgetConfig[] = [
  { id: 'w-cpu-trend', kind: 'cpu-trend', size: 'lg' },
  { id: 'w-memory-leaders', kind: 'memory-leaders', size: 'md' },
  { id: 'w-jobs-pulse', kind: 'jobs-pulse', size: 'md' },
  { id: 'w-dns-sync', kind: 'dns-sync', size: 'lg' },
];

const BUILTIN_CATALOG: Array<{ kind: Exclude<WidgetKind, 'app-stats'>; title: string; desc: string }> = [
  { kind: 'cpu-trend', title: 'CPU Trend', desc: 'Live multi-host CPU history chart' },
  { kind: 'memory-leaders', title: 'Memory Leaders', desc: 'Top containers ranked by RAM usage' },
  { kind: 'storage-overview', title: 'Storage', desc: 'Local disk utilization across nodes' },
  { kind: 'jobs-pulse', title: 'Jobs Pulse', desc: 'Running, failed, and upcoming schedules' },
  { kind: 'dns-sync', title: 'AdGuard DNS & Sync', desc: '24h queries vs blocked graph & Syncthing' },
  { kind: 'media-photos', title: 'Media & Photos', desc: 'Compact library counters for media apps' },
  { kind: 'notes', title: 'Scratchpad', desc: 'Private local operator note card' },
];

function loadWidgets(): DashboardWidgetConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WIDGETS;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_WIDGETS;
    const valid = parsed.filter(
      (item): item is DashboardWidgetConfig =>
        Boolean(item && typeof item === 'object' && typeof (item as DashboardWidgetConfig).id === 'string' && typeof (item as DashboardWidgetConfig).kind === 'string'),
    );
    return valid.length > 0 ? valid : DEFAULT_WIDGETS;
  } catch {
    return DEFAULT_WIDGETS;
  }
}

function widgetLabel(w: DashboardWidgetConfig, apps: AppConfig[]): string {
  if (w.kind === 'app-stats') {
    const app = apps.find((a) => a.id === w.appId);
    return app ? `${app.name} Stats` : 'App Stats';
  }
  return BUILTIN_CATALOG.find((c) => c.kind === w.kind)?.title || w.kind;
}

interface OverviewWidgetsProps {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  apps: AppConfig[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  cpuHistory: Record<string, number[]>;
  adguard?: AdGuardStatsSnapshot;
  syncthing?: SyncthingStatsSnapshot;
  demoMode: boolean;
  staticMode: boolean;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onNavigateJobs: () => void;
  onNavigateServers: () => void;
}

export const OverviewWidgets: React.FC<OverviewWidgetsProps> = ({
  servers,
  hosts,
  containers,
  apps,
  appHealth,
  appInsights,
  cpuHistory,
  adguard,
  syncthing,
  demoMode,
  staticMode,
  onOpenLogs,
  onNavigateJobs,
  onNavigateServers,
}) => {
  const privacy = usePrivacy();
  const [widgets, setWidgets] = useState<DashboardWidgetConfig[]>(loadWidgets);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedAppId, setSelectedAppId] = useState<string>('');
  const [jobsSnap, setJobsSnap] = useState<JobsSnapshot | null>(null);
  const [notes, setNotes] = useState<string>(() => {
    try {
      return localStorage.getItem(NOTES_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(widgets));
    } catch {
      // ignore
    }
  }, [widgets]);

  useEffect(() => {
    try {
      localStorage.setItem(NOTES_STORAGE_KEY, notes);
    } catch {
      // ignore
    }
  }, [notes]);

  const hasJobsWidget = widgets.some((w) => w.kind === 'jobs-pulse');
  useEffect(() => {
    if (!hasJobsWidget) return;
    if (staticMode) {
      setJobsSnap(buildStaticDemoJobsSnapshot({ ...STATIC_DEMO_CONFIG, servers }));
      return;
    }
    const qs = demoMode ? '?demo=1' : '';
    let cancelled = false;
    void fetch(`/api/jobs${qs}`)
      .then((r) => (r.ok ? (r.json() as Promise<JobsSnapshot>) : null))
      .then((data) => {
        if (!cancelled && data) setJobsSnap(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [demoMode, hasJobsWidget, servers, staticMode]);

  const appsWithInsights = useMemo(
    () => apps.filter((a) => Boolean(appInsights[a.id]?.metrics.length) || Boolean(a.insightConfig)),
    [apps, appInsights],
  );
  const selectableApps = appsWithInsights.length > 0 ? appsWithInsights : apps;

  const cpuSeries = useMemo(
    () =>
      servers
        .filter((s) => (cpuHistory[s.id]?.length ?? 0) > 0)
        .slice(0, 5)
        .map((s, idx) => ({
          id: s.id,
          label: privacy.redactHostName(s.id, s.name),
          stroke: HOST_SERIES_PALETTE[idx % HOST_SERIES_PALETTE.length],
          values: cpuHistory[s.id] || [],
        })),
    [servers, cpuHistory, privacy],
  );

  const topContainers = useMemo(
    () =>
      containers
        .filter((c) => c.state === 'running' && (c.memoryUsedMb ?? 0) > 0)
        .sort((a, b) => (b.memoryUsedMb ?? 0) - (a.memoryUsedMb ?? 0))
        .slice(0, 5),
    [containers],
  );
  const maxMemMb = Math.max(1, ...topContainers.map((c) => c.memoryUsedMb ?? 0));

  const storageRows = useMemo(() => {
    return servers
      .map((s) => {
        const local = (hosts[s.id]?.disks || []).filter((d) => !d.isNetworkMount);
        const used = local.reduce((acc, d) => acc + d.usedGb, 0) || hosts[s.id]?.diskUsedGb || 0;
        const total = local.reduce((acc, d) => acc + d.totalGb, 0) || hosts[s.id]?.diskTotalGb || 0;
        if (total <= 0) return null;
        return {
          id: s.id,
          name: privacy.redactHostName(s.id, s.name),
          used: Math.round(used),
          total: Math.round(total),
          pct: Math.min(100, Math.round((used / total) * 100)),
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [servers, hosts, privacy]);

  const moveWidget = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= widgets.length) return;
    setWidgets((cur) => {
      const next = [...cur];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const toggleBuiltin = (kind: Exclude<WidgetKind, 'app-stats'>) => {
    setWidgets((cur) => {
      const exists = cur.some((w) => w.kind === kind);
      if (exists) return cur.filter((w) => w.kind !== kind);
      return [...cur, { id: `w-${kind}-${Date.now()}`, kind }];
    });
  };

  const addAppWidget = () => {
    const id = selectedAppId || selectableApps[0]?.id;
    if (!id) return;
    setWidgets((cur) => {
      if (cur.some((w) => w.kind === 'app-stats' && w.appId === id)) return cur;
      return [...cur, { id: `w-app-${id}`, kind: 'app-stats', appId: id }];
    });
  };

  const removeWidget = (id: string) => {
    setWidgets((cur) => cur.filter((w) => w.id !== id));
  };

  const setWidgetSize = (id: string, size: WidgetSize) => {
    setWidgets((cur) => cur.map((w) => (w.id === id ? { ...w, size } : w)));
  };

  const renderSizePill = (w: DashboardWidgetConfig, className = '') => {
    const active = resolveWidgetSize(w);
    return (
      <div
        role="group"
        aria-label={`Resize ${widgetLabel(w, apps)}`}
        className={`inline-flex items-center gap-0.5 rounded-full p-0.5 glass-popover ${className}`}
      >
        {WIDGET_SIZE_LABELS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            title={opt.title}
            aria-pressed={active === opt.id}
            onClick={(e) => {
              e.stopPropagation();
              setWidgetSize(w.id, opt.id);
            }}
            className={`min-h-6 min-w-6 inline-flex items-center justify-center rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold cursor-pointer transition-colors ${
              active === opt.id ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
            }`}
          >
            {opt.short}
          </button>
        ))}
      </div>
    );
  };

  const wrapWidget = (w: DashboardWidgetConfig, inner: React.ReactNode) => {
    const spanClass = WIDGET_SPAN_CLASS[resolveWidgetSize(w)];
    return (
      <div key={w.id} className={`group relative ${spanClass} flex flex-col`}>
        {inner}
        <div className="hidden sm:block pointer-events-none absolute -top-2.5 right-3 z-10 opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto [@media(hover:none),(pointer:coarse)]:opacity-95 [@media(hover:none),(pointer:coarse)]:pointer-events-auto transition-opacity duration-150 ease-[var(--ease-out)]">
          {renderSizePill(w)}
        </div>
      </div>
    );
  };

  const renderWidget = (w: DashboardWidgetConfig) => {
    const size = resolveWidgetSize(w);
    const spanClass = 'flex-1';

    if (w.kind === 'cpu-trend') {
      const chartH = size === 'sm' ? 96 : size === 'lg' ? 132 : 116;
      return wrapWidget(
        w,
        <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} flex flex-col justify-between gap-3`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight ink-1">
              <Cpu className="w-4 h-4 text-[#6ba8f5]" />
              CPU Trend
            </h3>
          </div>
          <MultiAreaChart series={cpuSeries} height={chartH} unit="%" />
        </div>,
      );
    }

    if (w.kind === 'memory-leaders') {
      return wrapWidget(
        w,
        <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} space-y-2.5`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold tracking-tight ink-1">Memory Leaders</h3>
            <span className="font-mono text-[11px] ink-3">RAM</span>
          </div>
          <div className="space-y-2">
            {topContainers.map((c) => {
              const mem = c.memoryUsedMb ?? 0;
              const pct = Math.max(4, Math.round((mem / maxMemMb) * 100));
              const linkedApp = apps.find((a) => a.serverId === c.serverId && a.containerName === c.name);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onOpenLogs(c.serverId, c.name)}
                  className="w-full flex items-center gap-2.5 text-left group cursor-pointer"
                >
                  <BrandMark
                    name={linkedApp?.icon || 'container'}
                    appId={linkedApp?.id}
                    containerName={c.name}
                    insightType={linkedApp?.insightConfig?.type}
                    className="h-7 w-7 shrink-0"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium ink-1 group-hover:underline">{c.name}</span>
                      <span className="font-mono text-[11px] ink-2 tabular-nums shrink-0">{formatMemoryMb(mem)}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      <div
                        className="h-full w-full origin-left rounded-full bg-gradient-to-r from-[#5a8de0] to-[#7ac4a5] motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-[var(--ease-out)]"
                        style={{ transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})` }}
                      />
                    </div>
                  </div>
                </button>
              );
            })}
            {topContainers.length === 0 && <p className="py-6 text-center text-xs ink-3">Awaiting telemetry…</p>}
          </div>
        </div>,
      );
    }

    if (w.kind === 'storage-overview') {
      return wrapWidget(
        w,
        <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} space-y-3`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight ink-1">
              <HardDrive className="w-4 h-4 text-[#dda171]" />
              Storage
            </h3>
            <button type="button" onClick={onNavigateServers} className="inline-flex items-center gap-1 text-xs ink-3 hover:ink-1 cursor-pointer">
              Disks <ArrowRight className="w-3 h-3" />
            </button>
          </div>
          <div className="space-y-2.5">
            {storageRows.map((row) => (
              <div key={row.id} className="space-y-1">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-medium ink-1 truncate">{row.name}</span>
                  <span className="font-mono text-[11px] ink-2 tabular-nums shrink-0">
                    {row.used}/{row.total} GB · {row.pct}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                  <div
                    className={`h-full w-full origin-left rounded-full motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-[var(--ease-out)] ${
                      row.pct >= 88 ? 'bg-rose-400' : row.pct >= 75 ? 'bg-amber-400' : 'bg-[#cf9260]'
                    }`}
                    style={{ transform: `scaleX(${Math.max(0, Math.min(1, row.pct / 100))})` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>,
      );
    }

    if (w.kind === 'jobs-pulse') {
      const visible = (jobsSnap?.jobs ?? []).filter((j) => !j.isSystem);
      const running = visible.filter((j) => j.status === 'running').length;
      const failed = visible.filter((j) => j.status === 'failed').length;
      const pct = visible.length > 0 ? Math.round(((visible.length - failed) / visible.length) * 100) : 100;
      const next = visible.slice(0, 3);
      return wrapWidget(
        w,
        <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} space-y-3`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight ink-1">
              <CalendarClock className="w-4 h-4 text-[#7ac4a5]" />
              Jobs
            </h3>
            <button type="button" onClick={onNavigateJobs} className="inline-flex items-center gap-1 text-xs ink-3 hover:ink-1 cursor-pointer">
              Manage <ArrowRight className="w-3 h-3" />
            </button>
          </div>
          <div className="flex items-center gap-4">
            <DonutRing
              percent={pct}
              stroke={failed > 0 ? '#f28b96' : '#68b897'}
              size={54}
              value={`${visible.length}`}
            />
            <div className="grid grid-cols-2 gap-3 flex-1 text-xs">
              <div>
                <span className="block text-[11px] ink-3">Running</span>
                <span className={`font-mono text-base font-semibold tabular-nums ${running > 0 ? 'text-sky-400' : 'ink-1'}`}>{running}</span>
              </div>
              <div>
                <span className="block text-[11px] ink-3">Failed</span>
                <span className={`font-mono text-base font-semibold tabular-nums ${failed > 0 ? 'text-rose-400' : 'ink-1'}`}>{failed}</span>
              </div>
            </div>
          </div>
          {next.length > 0 && (
            <div className="space-y-1.5 border-t border-white/[0.06] pt-2.5">
              {next.map((j) => (
                <button
                  key={j.id}
                  type="button"
                  onClick={onNavigateJobs}
                  className="w-full min-h-[28px] py-1 px-1.5 -mx-1.5 rounded-lg flex items-center justify-between gap-2 text-xs hover:bg-white/[0.04] hover:ink-1 ink-2 cursor-pointer transition"
                >
                  <span className="truncate font-medium ink-1">{j.name}</span>
                  <span className="font-mono text-[11px] ink-3 shrink-0">{describeCronSchedule(j.schedule)}</span>
                </button>
              ))}
            </div>
          )}
        </div>,
      );
    }

    if (w.kind === 'dns-sync') {
      const totalQ = adguard?.totalQueries;
      const blockedCount = adguard?.blockedFiltering;
      const blockedPct =
        adguard?.blockedPercent ??
        (totalQ && totalQ > 0 && blockedCount !== undefined ? (blockedCount / totalQ) * 100 : null);
      const qSeries = adguard?.dnsQueriesSeries ?? [];
      const bSeries = adguard?.blockedSeries ?? [];
      const hasSeries = qSeries.length >= 2 || bSeries.length >= 2;
      const topBlocked = adguard?.topBlockedDomains?.slice(0, 3) ?? [];
      const dnsLines = [
        ...(qSeries.length > 0
          ? [{ id: 'dns-queries', label: 'Queries', stroke: '#68b897', values: qSeries }]
          : []),
        ...(bSeries.length > 0
          ? [{ id: 'dns-blocked', label: 'Blocked', stroke: '#f28b96', values: bSeries }]
          : []),
      ];
      return wrapWidget(
        w,
        <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} flex flex-col justify-between gap-3.5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandMark name="shield" appId={adguard?.appId || 'adguardhome'} className="h-7 w-7 shrink-0" />
              <h3 className="text-sm font-semibold tracking-tight ink-1 truncate">AdGuard DNS</h3>
              {adguard?.protectionEnabled !== undefined && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                    adguard.protectionEnabled ? 'pill-ok' : 'pill-warn'
                  }`}
                >
                  {adguard.protectionEnabled ? 'Protected' : 'Paused'}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
              <span className="ink-1">
                {totalQ !== undefined ? totalQ.toLocaleString() : '—'}{' '}
                <span className="ink-3">queries</span>
              </span>
              <span className="text-emerald-400 font-semibold">
                {blockedPct !== null ? `${blockedPct.toFixed(1)}%` : '—'}{' '}
                <span className="ink-3 font-normal">blocked</span>
              </span>
              {adguard?.avgProcessingMs !== undefined && (
                <span className="hidden sm:inline ink-2">
                  {adguard.avgProcessingMs.toFixed(1)}ms
                </span>
              )}
              {syncthing && (
                <span className="surface-chip rounded-full px-2.5 py-0.5 text-[11px] ink-2">
                  Sync {syncthing.connectedDevices}/{syncthing.totalDevices} · {syncthing.folders.length}f
                </span>
              )}
            </div>
          </div>

          {hasSeries ? (
            <div className={`grid gap-4 ${size === 'lg' && topBlocked.length > 0 ? 'lg:grid-cols-12 items-center' : ''}`}>
              <div className={size === 'lg' && topBlocked.length > 0 ? 'lg:col-span-8 min-w-0' : 'min-w-0'}>
                <MultiAreaChart
                  series={dnsLines}
                  height={size === 'sm' ? 92 : 114}
                  unit=""
                  autoScale
                />
              </div>
              {size === 'lg' && topBlocked.length > 0 && (
                <div className="lg:col-span-4 space-y-2 border-t lg:border-t-0 lg:border-l border-white/[0.06] pt-3 lg:pt-0 lg:pl-4 min-w-0">
                  <div className="text-[11px] font-medium uppercase tracking-wider ink-3">
                    Top Blocked
                  </div>
                  <div className="space-y-1.5">
                    {topBlocked.map((item) => (
                      <div key={item.name} className="flex items-center justify-between gap-2 text-xs min-w-0">
                        <span className="truncate font-mono text-[11px] ink-2">
                          {privacy.redactText(item.name)}
                        </span>
                        <span className="font-mono text-[11px] text-rose-300 tabular-nums shrink-0">
                          {item.count.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div className="surface-chip rounded-xl p-3 space-y-1">
                <span className="block text-[11px] ink-3">DNS Blocked</span>
                <span className="font-mono text-base font-semibold ink-1 tabular-nums">
                  {blockedPct !== null ? `${blockedPct.toFixed(1)}%` : '—'}
                </span>
                <span className="block font-mono text-[11px] ink-3 tabular-nums">
                  {totalQ !== undefined ? `${totalQ.toLocaleString()} q` : 'Not configured'}
                </span>
              </div>
              <div className="surface-chip rounded-xl p-3 space-y-1">
                <span className="block text-[11px] ink-3">Syncthing</span>
                <span className="font-mono text-base font-semibold ink-1 tabular-nums">
                  {syncthing ? `${syncthing.connectedDevices}/${syncthing.totalDevices}` : '—'}
                </span>
                <span className="block font-mono text-[11px] ink-3 tabular-nums">
                  {syncthing ? `${syncthing.folders.length} folders` : 'Not configured'}
                </span>
              </div>
            </div>
          )}
        </div>,
      );
    }

    if (w.kind === 'media-photos') {
      const immich = appInsights.immich;
      const jellyfin = appInsights.jellyfin;
      return wrapWidget(
        w,
        <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} space-y-3`}>
          <h3 className="text-sm font-semibold tracking-tight ink-1">Media & Photos</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="surface-chip rounded-xl p-3 space-y-1">
              <span className="block text-[11px] ink-3">Immich</span>
              <span className="font-mono text-base font-semibold ink-1 tabular-nums truncate block">
                {immich?.metrics[0]?.value || '—'}
              </span>
              <span className="block font-mono text-[11px] ink-3 truncate">
                {immich?.metrics[1]?.value || 'Photos'}
              </span>
            </div>
            <div className="surface-chip rounded-xl p-3 space-y-1">
              <span className="block text-[11px] ink-3">Jellyfin</span>
              <span className="font-mono text-base font-semibold ink-1 tabular-nums truncate block">
                {jellyfin?.metrics[0]?.value || '—'}
              </span>
              <span className="block font-mono text-[11px] ink-3 truncate">
                {jellyfin?.metrics[1]?.value || 'Library'}
              </span>
            </div>
          </div>
        </div>,
      );
    }

    if (w.kind === 'app-stats') {
      const app = apps.find((a) => a.id === w.appId);
      if (!app) return null;
      const insight = appInsights[app.id];
      const health = appHealth[app.id];
      const st = getServiceHealthPresentation(app, health, insight, undefined, hosts[app.serverId]?.online);
      return wrapWidget(
        w,
        <a
          {...privacy.linkProps(app.url)}
          className={`glass-tile card-interactive rounded-2xl p-4 sm:p-5 ${spanClass} flex flex-col justify-between gap-3`}
        >
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandMark
                name={app.icon}
                appId={app.id}
                containerName={app.containerName}
                insightType={app.insightConfig?.type}
                className="h-9 w-9 shrink-0"
              />
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold tracking-tight ink-1">
                  {privacy.redactText(app.name)}
                </h3>
                <span className="font-mono text-[11px] ink-3">
                  {privacy.redactHostName(app.serverId, app.serverId)}
                </span>
              </div>
            </div>
            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${st.dotClass}`} title={st.label} />
          </div>
          {insight && insight.metrics.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
              {insight.metrics.slice(0, 4).map((m) => (
                <div key={m.label} className="surface-chip rounded-xl px-2.5 py-2 min-w-0">
                  <span className="block text-[11px] ink-3 truncate">{m.label}</span>
                  <span className="block font-mono text-xs font-semibold ink-1 tabular-nums truncate">
                    {privacy.redactText(m.value)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs ink-2 truncate">{privacy.redactText(st.summary)}</div>
          )}
        </a>,
      );
    }

    // notes
    return wrapWidget(
      w,
      <div className={`liquid-glass rounded-2xl p-4 sm:p-5 ${spanClass} space-y-2.5`}>
        <h3 className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight ink-1">
          <StickyNote className="w-4 h-4 text-amber-300" />
          Scratchpad
        </h3>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Quick local notes (stored in browser)…"
          rows={4}
          className="glass-input w-full resize-none rounded-xl p-2.5 text-xs ink-1 leading-relaxed"
        />
      </div>,
    );
  };

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <h2 className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight ink-1">
          <LayoutGrid className="w-4 h-4 ink-3" />
          Widgets
        </h2>
        <button
          type="button"
          onClick={() => setEditorOpen(true)}
          className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer transition"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Customize
        </button>
      </div>

      {widgets.length === 0 ? (
        <div className="liquid-glass rounded-2xl p-8 text-center space-y-2">
          <p className="text-xs ink-3">No widgets pinned.</p>
          <button
            type="button"
            onClick={() => setEditorOpen(true)}
            className="liquid-pill rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
          >
            Add Widgets
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
          {widgets.map((w) => renderWidget(w))}
        </div>
      )}

      <DetailSideCard
        open={editorOpen}
        title="Customize Widgets"
        subtitle="Saved locally in your browser"
        onClose={() => setEditorOpen(false)}
        footer={
          <button
            type="button"
            onClick={() => setWidgets(DEFAULT_WIDGETS)}
            className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset defaults
          </button>
        }
      >
        <div className="space-y-5 text-xs">
          {/* Active & Reorder */}
          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider ink-3">
              Active ({widgets.length})
            </h3>
            <div className="space-y-1.5">
              {widgets.map((w, idx) => (
                <div key={w.id} className="surface-chip flex items-center justify-between gap-2 rounded-xl px-3 py-2">
                  <span className="font-medium ink-1 truncate min-w-0 flex-1">{widgetLabel(w, apps)}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {renderSizePill(w, 'mr-1')}
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveWidget(idx, -1)}
                      aria-label={`Move ${widgetLabel(w, apps)} up`}
                      className="rounded-lg p-1 ink-3 hover:ink-1 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === widgets.length - 1}
                      onClick={() => moveWidget(idx, 1)}
                      aria-label={`Move ${widgetLabel(w, apps)} down`}
                      className="rounded-lg p-1 ink-3 hover:ink-1 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeWidget(w.id)}
                      aria-label={`Remove ${widgetLabel(w, apps)}`}
                      className="rounded-lg p-1 ink-3 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Pin App Stats Widget */}
          {selectableApps.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                Pin App Stats
              </h3>
              <div className="flex items-center gap-2">
                <GlassSelect
                  className="flex-1"
                  ariaLabel="Select app to pin stats widget"
                  value={selectedAppId || selectableApps[0]?.id || ''}
                  onChange={setSelectedAppId}
                  options={selectableApps.map((a) => ({
                    value: a.id,
                    label: privacy.redactText(a.name),
                    hint: privacy.redactHostName(a.serverId, a.serverId),
                  }))}
                />
                <button
                  type="button"
                  onClick={addAppWidget}
                  className="liquid-pill inline-flex items-center gap-1 rounded-xl px-3 py-2 font-semibold cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Pin
                </button>
              </div>
            </div>
          )}

          {/* Built-in Catalog */}
          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider ink-3">
              Library
            </h3>
            <div className="space-y-1.5">
              {BUILTIN_CATALOG.map((item) => {
                const enabled = widgets.some((w) => w.kind === item.kind);
                return (
                  <button
                    key={item.kind}
                    type="button"
                    aria-pressed={enabled}
                    onClick={() => toggleBuiltin(item.kind)}
                    className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition cursor-pointer ${
                      enabled ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{item.title}</div>
                      <div className="text-[11px] opacity-75 truncate">{item.desc}</div>
                    </div>
                    <span className="font-mono text-[11px] shrink-0">{enabled ? 'On' : 'Add'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </DetailSideCard>
    </section>
  );
};
