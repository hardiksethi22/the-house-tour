import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckSquare,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  PackagePlus,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  Square,
  Star,
  X,
} from 'lucide-react';
import type {
  AppCategory,
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostTelemetry,
  SanitizedServerConfig,
} from '../../../shared/types';
import { BrandMark, getBrandTint } from './AppIcon';
import { AreaSparkline } from './ChartPrimitives';
import { DetailSideCard } from './DetailSideCard';
import {
  buildAutoDiscoveredApps,
  buildContainerYamlSnippet,
  inferContainerCategoryAndIcon,
  inferWebPort,
  isContainerMappedToApp,
} from '../../../shared/autoApps';
import { formatImageUpdateLabel, formatMemoryMb } from '../utils/format';
import {
  getMediaStackStates,
  getServiceHealthPresentation,
  isInsightAuthAttention,
  isKilledMediaStackContainer,
  type ServiceHealthPresentation,
} from '../utils/health';
import { getSecretKeyForInsightType } from '../utils/integrations';
import { copyToClipboard } from '../utils/clipboard';
import { usePrivacy } from '../utils/privacy';

interface AppsAndInsightsProps {
  apps: AppConfig[];
  discoveredApps?: AppConfig[];
  servers: SanitizedServerConfig[];
  hosts?: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  selectedHostFilter: string | null;
  searchQuery: string;
  compact?: boolean;
  readOnly?: boolean;
  onSelectHostFilter: (hostId: string | null) => void;
  onSearchChange: (q: string) => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onOpenMultipleLogs?: (targets: Array<{ serverId: string; containerName: string }>) => void;
  onConfigureSecret?: (insightType: string) => void;
  onControlStack?: (serverId: string, stack: string, action: 'stop' | 'start') => Promise<void>;
  onControlContainers?: (
    targets: Array<{ serverId: string; containerName: string }>,
    action: 'stop' | 'start' | 'restart',
  ) => Promise<void>;
  latencyHistory?: Record<string, number[]>;
  favoriteIds?: string[];
  onToggleFavorite?: (appId: string) => void;
}

const CATEGORY_ORDER: AppCategory[] = [
  'media',
  'photos',
  'observability',
  'productivity',
  'network',
];

const CATEGORY_LABELS: Record<AppCategory, string> = {
  media: 'Media',
  photos: 'Photos & Cloud',
  observability: 'Observability',
  productivity: 'Productivity',
  network: 'Network',
};

const CRITICAL_CONTAINERS = new Set([
  'the-house-tour',
  'vaultwarden',
  'caddy',
  'adguardhome',
  'docker-socket-proxy',
  'socket-proxy',
  'tailscale',
]);

const PROBE_SOURCE_LABELS: Record<NonNullable<AppHealthStatus['probeSource']>, string> = {
  http: 'Direct HTTP probe',
  'ssh-http': 'SSH HTTP probe',
  'docker-fallback': 'Docker fallback (HTTP blocked)',
  docker: 'Docker container check',
};

export interface AppAttentionBadge {
  label: string;
  className: string;
  title: string;
}

/**
 * Selects the single highest-priority card badge: outages (`unreachable`/`offline`) take
 * precedence over pending container updates, followed by `degraded` / auth warnings.
 */
export function resolveAppAttentionBadge(
  status: Pick<ServiceHealthPresentation, 'state' | 'label' | 'reason'>,
  linkedContainer?: ContainerInfo,
  hasAuthAttention = false,
): AppAttentionBadge | null {
  if (status.state === 'unreachable' || status.state === 'offline') {
    return {
      label: status.label,
      className: 'pill-err border',
      title: status.reason,
    };
  }
  if (linkedContainer?.imageUpdate?.status === 'update-available') {
    return {
      label: 'Update',
      className: 'pill-warn border',
      title: formatImageUpdateLabel(linkedContainer.imageUpdate),
    };
  }
  if (status.state === 'degraded') {
    return {
      label: hasAuthAttention ? 'Auth' : 'Degraded',
      className: 'pill-warn border',
      title: status.reason,
    };
  }
  return null;
}

export const AppsAndInsights: React.FC<AppsAndInsightsProps> = ({
  apps,
  discoveredApps: discoveredAppsProp,
  servers,
  hosts = {},
  containers,
  appHealth,
  appInsights,
  selectedHostFilter,
  searchQuery,
  compact = false,
  readOnly = false,
  onSelectHostFilter,
  onSearchChange,
  onOpenLogs,
  onOpenMultipleLogs,
  onConfigureSecret,
  onControlStack,
  onControlContainers,
  latencyHistory = {},
  favoriteIds = [],
  onToggleFavorite,
}) => {
  const privacy = usePrivacy();
  const favSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const [category, setCategory] = useState<'all' | AppCategory>('all');
  const [showUnmapped, setShowUnmapped] = useState(false);
  const [copiedYamlId, setCopiedYamlId] = useState<string | null>(null);
  const [inspectApp, setInspectApp] = useState<AppConfig | null>(null);
  const [togglingMediaStack, setTogglingMediaStack] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [controlFeedback, setControlFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    label: string;
    detail: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const mediaStackStates = useMemo(
    () =>
      getMediaStackStates(containers).filter(
        (st) => !selectedHostFilter || st.serverId === selectedHostFilter,
      ),
    [containers, selectedHostFilter],
  );
  const killedMediaServers = useMemo(
    () => new Set(mediaStackStates.filter((st) => st.killed).map((st) => st.serverId)),
    [mediaStackStates],
  );

  const handleToggleMediaStack = async (serverId: string, action: 'stop' | 'start') => {
    if (!onControlStack) return;
    setTogglingMediaStack(serverId);
    try {
      await onControlStack(serverId, 'media-stack', action);
    } finally {
      setTogglingMediaStack(null);
    }
  };

  const containerKey = (serverId: string, containerName: string) =>
    `${serverId}:${containerName.trim().toLowerCase()}`;

  const toggleSelectKey = (key: string) => {
    setSelectedKeys((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const runContainerAction = async (
    targets: Array<{ serverId: string; containerName: string }>,
    action: 'stop' | 'start' | 'restart',
    clearSelectionOnOk = false,
  ) => {
    if (!onControlContainers || targets.length === 0) return;
    const keys = targets.map((t) => containerKey(t.serverId, t.containerName));
    setControlFeedback(null);
    setBusyKeys((cur) => {
      const next = new Set(cur);
      keys.forEach((k) => next.add(k));
      return next;
    });
    try {
      await onControlContainers(targets, action);
      const verb = action === 'stop' ? 'Stopped' : action === 'start' ? 'Started' : 'Restarted';
      setControlFeedback({
        tone: 'ok',
        text: `${verb} ${targets.length} ${targets.length === 1 ? 'app' : 'apps'}`,
      });
      if (clearSelectionOnOk) {
        setSelectedKeys(new Set());
        setSelectMode(false);
      }
    } catch (err) {
      setControlFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKeys((cur) => {
        const next = new Set(cur);
        keys.forEach((k) => next.delete(k));
        return next;
      });
    }
  };

  const requestContainerAction = (
    targets: Array<{ serverId: string; containerName: string }>,
    action: 'stop' | 'start' | 'restart',
    clearSelectionOnOk = false,
  ) => {
    if (action !== 'start') {
      const criticalHits = targets.filter((t) =>
        CRITICAL_CONTAINERS.has(t.containerName.trim().toLowerCase()),
      );
      if (criticalHits.length > 0) {
        setPendingConfirm({
          label: `${action === 'stop' ? 'Stop' : 'Restart'} ${criticalHits.map((t) => t.containerName).join(', ')}?`,
          detail: 'This is a critical infrastructure service. Confirm before continuing.',
          onConfirm: () => runContainerAction(targets, action, clearSelectionOnOk),
        });
        return;
      }
    }
    void runContainerAction(targets, action, clearSelectionOnOk);
  };

  const serverById = useMemo(() => new Map(servers.map((s) => [s.id, s])), [servers]);

  const containerByKey = useMemo(() => {
    const map = new Map<string, ContainerInfo>();
    containers.forEach((c) => map.set(containerKey(c.serverId, c.name), c));
    return map;
  }, [containers]);

  const resolvedDiscoveredApps = useMemo(() => {
    if (discoveredAppsProp) return discoveredAppsProp;
    return buildAutoDiscoveredApps(apps, containers, servers, {
      selfPort: typeof window !== 'undefined' ? window.location.port : undefined,
    });
  }, [discoveredAppsProp, apps, containers, servers]);

  const allApps = useMemo(() => [...apps, ...resolvedDiscoveredApps], [apps, resolvedDiscoveredApps]);

  const unmappedContainers = useMemo(() => {
    return containers.filter((c) => {
      if (selectedHostFilter && c.serverId !== selectedHostFilter) return false;
      return !isContainerMappedToApp(c, allApps);
    });
  }, [containers, selectedHostFilter, allApps]);

  const availableCategories = useMemo(() => {
    const present = new Set(allApps.map((a) => a.category));
    const list: Array<{ id: 'all' | AppCategory; label: string }> = [{ id: 'all', label: 'All' }];
    CATEGORY_ORDER.forEach((cat) => {
      if (present.has(cat)) {
        list.push({ id: cat, label: CATEGORY_LABELS[cat] });
      }
    });
    return list;
  }, [allApps]);

  const q = searchQuery.trim().toLowerCase();

  const filteredApps = useMemo(() => {
    return allApps.filter((app) => {
      if (selectedHostFilter && app.serverId !== selectedHostFilter) return false;
      if (category !== 'all' && app.category !== category) return false;
      if (
        q &&
        !app.name.toLowerCase().includes(q) &&
        !app.description.toLowerCase().includes(q) &&
        !app.serverId.toLowerCase().includes(q) &&
        !(app.containerName || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [allApps, selectedHostFilter, category, q]);

  const hostOptions = useMemo(() => {
    const activeIds = new Set(allApps.map((a) => a.serverId));
    return servers.filter((s) => activeIds.has(s.id));
  }, [allApps, servers]);

  const sections = useMemo(() => {
    if (category !== 'all' || q) {
      return [
        {
          id: 'filtered',
          title: category === 'all' ? 'Matching Services' : CATEGORY_LABELS[category],
          items: filteredApps,
        },
      ];
    }
    const grouped: Array<{ id: string; title: string; items: AppConfig[] }> = [];
    for (const cat of CATEGORY_ORDER) {
      const items = filteredApps.filter((a) => a.category === cat);
      if (items.length > 0) {
        grouped.push({ id: cat, title: CATEGORY_LABELS[cat], items });
      }
    }
    return grouped;
  }, [filteredApps, category, q]);

  const summaryStats = useMemo(() => {
    let healthy = 0;
    let reachable = 0;
    let down = 0;
    for (const app of filteredApps) {
      const linked = app.containerName ? containerByKey.get(containerKey(app.serverId, app.containerName)) : undefined;
      if (isKilledMediaStackContainer(linked, killedMediaServers)) {
        continue;
      }
      const st = getServiceHealthPresentation(
        app,
        appHealth[app.id],
        appInsights[app.id],
        linked,
        hosts[app.serverId]?.online,
      );
      if (st.state === 'healthy') {
        healthy++;
        reachable++;
      } else if (st.state === 'basic' || st.state === 'degraded' || appHealth[app.id]?.reachable) {
        reachable++;
      } else if (st.state === 'unreachable' || st.state === 'offline') {
        down++;
      }
    }
    return { healthy, reachable, down, total: filteredApps.length };
  }, [filteredApps, appHealth, appInsights, containerByKey, hosts, killedMediaServers]);

  const copyYaml = async (c: ContainerInfo) => {
    const snippet = buildContainerYamlSnippet(c, serverById.get(c.serverId), {
      selfPort: typeof window !== 'undefined' ? window.location.port : undefined,
    });
    const ok = await copyToClipboard(snippet, { toastLabel: `Copied YAML for ${c.name}` });
    if (ok) {
      setCopiedYamlId(c.id);
      setTimeout(() => setCopiedYamlId(null), 1500);
    }
  };

  const hasFilters = Boolean(selectedHostFilter || category !== 'all' || q);

  const selectableTargets = useMemo(() => {
    const out: Array<{ serverId: string; containerName: string; key: string }> = [];
    const seen = new Set<string>();
    for (const app of filteredApps) {
      if (!app.containerName) continue;
      const key = containerKey(app.serverId, app.containerName);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ serverId: app.serverId, containerName: app.containerName, key });
    }
    return out;
  }, [filteredApps]);

  const selectedTargets = useMemo(
    () => selectableTargets.filter((t) => selectedKeys.has(t.key)),
    [selectableTargets, selectedKeys],
  );
  const showingSelection = selectMode || selectedKeys.size > 0;
  const anyBatchBusy = selectedTargets.some((t) => busyKeys.has(t.key));

  // Pre-compute brand tints for reachable summary
  const reachableTint = '#34d399';
  const warningTint = '#fbbf24';
  const dangerTint = '#fb7185';

  return (
    <div className="@container space-y-5">
      {/* Unified Filter & Control Bar */}
      <div className="glass-tile card-interactive rounded-[22px] p-3 sm:p-4 flex flex-col lg:flex-row lg:flex-wrap lg:items-center gap-3">
        {/* Host Pills + Category Pills */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 min-w-0 lg:flex-1">
          {hostOptions.length > 1 && (
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 overflow-x-auto scrollbar-none pb-0.5 sm:pb-0">
              <button
                type="button"
                onClick={() => onSelectHostFilter(null)}
                className={`rounded-xl px-3 py-1.5 text-[11px] font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                  selectedHostFilter === null ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                }`}
              >
                All Hosts
              </button>
              {hostOptions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectHostFilter(selectedHostFilter === s.id ? null : s.id)}
                  className={`rounded-xl px-3 py-1.5 text-[11px] font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                    selectedHostFilter === s.id ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                  }`}
                >
                  {s.name ? privacy.redactHostName(s.id, s.name) : s.id}
                </button>
              ))}
            </div>
          )}

          {hostOptions.length > 1 && availableCategories.length > 2 && (
            <span aria-hidden="true" className="hidden 2xl:block h-5 w-px bg-white/[0.08]" />
          )}

          {availableCategories.length > 2 && (
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 overflow-x-auto scrollbar-none pb-0.5 sm:pb-0">
              {availableCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  className={`rounded-full px-3 py-1.5 text-[11px] font-medium transition cursor-pointer border shrink-0 whitespace-nowrap ${
                    category === cat.id
                      ? 'liquid-pill ink-1'
                      : 'border-transparent surface-chip ink-2 hover:ink-1'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Select Toggle + Infra Toggle + Reachability Pill + Search */}
        <div className="lg:ml-auto flex flex-wrap items-center gap-2 w-full lg:w-auto justify-between lg:justify-end min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            {selectableTargets.length > 0 && (onControlContainers || onOpenMultipleLogs) && (
              <button
                type="button"
                aria-pressed={showingSelection}
                onClick={() => {
                  if (showingSelection) {
                    setSelectMode(false);
                    setSelectedKeys(new Set());
                  } else {
                    setSelectMode(true);
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
                  showingSelection ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                }`}
                title="Select multiple apps to stop, start, restart, or open logs together"
              >
                <CheckSquare className="w-3 h-3" />
                {selectedTargets.length > 0 ? `Selected (${selectedTargets.length})` : 'Select'}
              </button>
            )}
            {unmappedContainers.length > 0 && (
              <button
                type="button"
                onClick={() => setShowUnmapped((s) => !s)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
                  showUnmapped ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                }`}
                title="Headless / infrastructure containers not shown as Web Apps"
              >
                <PackagePlus className="w-3 h-3" />
                Infra ({unmappedContainers.length})
              </button>
            )}

            {/* Reachability Summary Pill (clean ring without cramped inline text) */}
            {(() => {
              const pct =
                summaryStats.total > 0
                  ? Math.round((summaryStats.reachable / summaryStats.total) * 100)
                  : 0;
              const ringColor =
                summaryStats.down > 0
                  ? dangerTint
                  : summaryStats.reachable > summaryStats.healthy
                    ? warningTint
                    : reachableTint;
              const circumference = 2 * Math.PI * 6;
              const dash = Math.max(
                0,
                (summaryStats.reachable / Math.max(1, summaryStats.total)) * circumference,
              );
              return (
                <span
                  className="surface-chip inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-[11px] font-mono tabular-nums shrink-0 whitespace-nowrap"
                  title={`${summaryStats.healthy} full telemetry · ${Math.max(0, summaryStats.reachable - summaryStats.healthy)} reachable awaiting API token · ${summaryStats.down} down`}
                >
                  <svg viewBox="0 0 16 16" className="w-4 h-4 shrink-0" aria-hidden="true">
                    <circle
                      cx="8"
                      cy="8"
                      r="6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      className="ink-3 opacity-25"
                    />
                    <circle
                      cx="8"
                      cy="8"
                      r="6"
                      fill="none"
                      stroke={ringColor}
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeDasharray={`${dash} ${circumference}`}
                      style={{ transform: 'rotate(-90deg)', transformOrigin: 'center' }}
                      className="motion-safe:transition-[stroke-dasharray,stroke-dashoffset] motion-safe:duration-250 motion-safe:ease-[var(--ease-out)]"
                    />
                  </svg>
                  <span className="font-semibold ink-1">
                    {summaryStats.reachable}/{summaryStats.total}
                  </span>
                  <span className="ink-3">{pct}%</span>
                </span>
              );
            })()}
          </div>

          <div className="relative min-w-0 w-full sm:w-56 lg:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 ink-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Filter apps..."
              aria-label="Filter apps"
              className="glass-input w-full rounded-xl pl-10 pr-3 py-2 text-xs ink-1 placeholder:opacity-50"
            />
          </div>
        </div>
      </div>

      {pendingConfirm && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setPendingConfirm(null)}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={pendingConfirm.label}
            onClick={(e) => e.stopPropagation()}
            className="glass-popover w-full max-w-sm rounded-3xl border border-amber-400/35 p-5 text-xs space-y-4 shadow-2xl"
          >
            <div className="space-y-1">
              <p className="text-sm font-semibold ink-1">{pendingConfirm.label}</p>
              <p className="ink-2">{pendingConfirm.detail}</p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="surface-chip rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingConfirm.onConfirm;
                  setPendingConfirm(null);
                  void action();
                }}
                className="pill-err rounded-full border px-4 py-1.5 text-xs font-semibold cursor-pointer"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}

      {controlFeedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-2 text-xs ${
            controlFeedback.tone === 'err' ? 'pill-err' : 'pill-ok'
          }`}
        >
          <span className="truncate">{privacy.redactText(controlFeedback.text)}</span>
          <button
            type="button"
            onClick={() => setControlFeedback(null)}
            aria-label="Dismiss status message"
            className="rounded-lg p-0.5 opacity-80 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Headless / Infrastructure Containers Drawer */}
      {showUnmapped && unmappedContainers.length > 0 && (
        <div className="glass-tile animate-panel-in rounded-[22px] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold ink-1">
                Headless & Infra Containers ({unmappedContainers.length})
              </h3>
              <p className="text-[11px] ink-3">
                Background databases, caches, and agents excluded from Apps cards. Copy a YAML snippet if you want to promote one.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowUnmapped(false)}
              className="surface-chip rounded-lg p-1 ink-3 hover:ink-1 cursor-pointer"
              aria-label="Close unmapped containers drawer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 @md:grid-cols-2 @[51.25rem]:grid-cols-3 gap-2.5">
            {unmappedContainers.map((c) => {
              const port = inferWebPort(c.ports);
              const meta = inferContainerCategoryAndIcon(c.name, c.image);
              const isCopied = copiedYamlId === c.id;
              const isRunning = c.state === 'running';
              const isBusy = busyKeys.has(containerKey(c.serverId, c.name));
              const dotClass = isRunning
                ? 'bg-emerald-400'
                : c.state === 'paused' || c.state === 'restarting'
                  ? 'bg-amber-400'
                  : 'bg-zinc-500';
              return (
                <div
                  key={c.id}
                  className="surface-chip flex items-center justify-between gap-2.5 rounded-xl px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotClass}`} />
                      <span className="truncate text-xs font-semibold ink-1">{c.name}</span>
                      {!isRunning && (
                        <span className="rounded-full border px-1.5 py-0 text-[10px] font-medium surface-chip ink-3 shrink-0 capitalize">
                          {c.state === 'unknown' ? 'stopped' : c.state}
                        </span>
                      )}
                      <span className="surface-chip rounded px-1.5 py-0.5 font-mono text-[11px] ink-3">
                        {privacy.redactHostName(c.serverId, c.serverId)}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] ink-3">
                      {meta.category}
                      {port ? ` · :${port}` : ''} · {c.image}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {onControlContainers && !readOnly && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          requestContainerAction(
                            [{ serverId: c.serverId, containerName: c.name }],
                            isRunning ? 'stop' : 'start',
                          )
                        }
                        className={`surface-chip rounded-lg p-1.5 transition cursor-pointer disabled:opacity-50 ${
                          isRunning
                            ? 'ink-3 hover:bg-rose-500/15 hover:text-rose-400'
                            : 'ink-3 hover:bg-emerald-500/15 hover:text-emerald-400'
                        }`}
                        title={isRunning ? `Stop ${c.name}` : `Start ${c.name}`}
                        aria-label={isRunning ? `Stop ${c.name}` : `Start ${c.name}`}
                      >
                        {isBusy ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : isRunning ? (
                          <Square className="w-3 h-3 fill-current" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenLogs(c.serverId, c.name)}
                      className="surface-chip rounded-lg p-1.5 ink-3 hover:ink-1 cursor-pointer"
                      title={`Logs for ${c.name}`}
                    >
                      <ScrollText className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyYaml(c)}
                      className="liquid-pill inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium cursor-pointer"
                      title="Copy service YAML snippet"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" /> YAML
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Category Shelves */}
      {filteredApps.length === 0 ? (
        <div className="glass-tile rounded-[22px] p-8 text-center text-xs ink-3 space-y-2.5">
          <p>No apps match the current filters.</p>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                onSelectHostFilter(null);
                setCategory('all');
                onSearchChange('');
              }}
              className="liquid-pill rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
            >
              Reset filters
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {sections.map((section) => (
            <section key={section.id} className="space-y-2.5">
              <div className="flex items-center gap-3 px-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider ink-3 shrink-0">
                  {section.title}
                </h2>
                <div className="h-px flex-1 bg-white/[0.07]" />
                {section.id === 'media' &&
                  onControlStack &&
                  mediaStackStates.map((st) => {
                    const busy = togglingMediaStack === st.serverId;
                    const nextAction = st.killed ? 'start' : 'stop';
                    const warpContainer = containers.find(
                      (c) =>
                        c.serverId === st.serverId &&
                        c.project === 'media-stack' &&
                        c.name === 'warp',
                    );
                    return (
                      <div key={`media-ks-${st.serverId}`} className="flex items-center gap-1.5 shrink-0">
                        {warpContainer && (
                          <span
                            className="surface-chip inline-flex items-center gap-1 rounded-full border border-white/[0.08] px-2 py-0.5 font-mono text-[10.5px] ink-2"
                            title={`Cloudflare WARP tunnel (${warpContainer.state})`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                warpContainer.state === 'running' ? 'bg-emerald-400' : 'bg-zinc-500'
                              }`}
                            />
                            WARP {warpContainer.state === 'running' ? 'on' : 'off'}
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={busy || readOnly}
                          onClick={() => void handleToggleMediaStack(st.serverId, nextAction)}
                          title={
                            readOnly
                              ? 'Disabled in READ_ONLY mode'
                              : st.killed
                                ? `Start all ${st.total} media-stack containers (Jellyfin, *arr, qBittorrent, Seerr & WARP)`
                                : `Kill all ${st.total} media-stack containers (Jellyfin, *arr, qBittorrent, Seerr & WARP)`
                          }
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition cursor-pointer disabled:opacity-50 shrink-0 ${
                            st.killed ? 'pill-ok hover:brightness-110' : 'pill-err hover:brightness-110'
                          }`}
                        >
                          {busy ? (
                            <RefreshCw className="w-3 h-3 animate-spin" />
                          ) : (
                            <Power className="w-3 h-3" />
                          )}
                          {busy
                            ? st.killed
                              ? 'Starting…'
                              : 'Killing…'
                            : st.killed
                              ? 'Start Stack (+WARP)'
                              : 'Kill Switch (+WARP)'}
                        </button>
                      </div>
                    );
                  })}
                <span className="font-mono text-xs ink-3 shrink-0">
                  {section.items.length}
                </span>
              </div>

              <div className="grid grid-cols-1 @md:grid-cols-2 @[52rem]:grid-cols-3 @[78rem]:grid-cols-4 gap-3">
                {section.items.map((app) => {
                  const health = appHealth[app.id];
                  const insight = appInsights[app.id];
                  const linkedContainer = app.containerName
                    ? containerByKey.get(containerKey(app.serverId, app.containerName))
                    : undefined;
                  const isStandbyMedia = isKilledMediaStackContainer(linkedContainer, killedMediaServers);
                  const rawStatus = getServiceHealthPresentation(
                    app,
                    health,
                    insight,
                    linkedContainer,
                    hosts[app.serverId]?.online,
                  );
                  const status = isStandbyMedia
                    ? {
                        ...rawStatus,
                        label: 'Standby',
                        dotClass: 'bg-zinc-500',
                        reason: 'Media stack killed to save resources',
                      }
                    : rawStatus;
                  const hasAuthAttention = Boolean(
                    getSecretKeyForInsightType(app.insightConfig?.type) &&
                      isInsightAuthAttention(insight),
                  );
                  const attentionBadge = isStandbyMedia
                    ? {
                        label: 'Standby',
                        className: 'surface-chip ink-3 border border-white/[0.08]',
                        title: 'Media stack is stopped via kill switch',
                      }
                    : resolveAppAttentionBadge(
                        status,
                        linkedContainer,
                        hasAuthAttention,
                      );

                  const brandTint = getBrandTint(app.id, app.icon, app.containerName, app.insightConfig?.type);
                  const cKey = app.containerName ? containerKey(app.serverId, app.containerName) : null;
                  const isSelected = Boolean(cKey && selectedKeys.has(cKey));
                  const isBusy = Boolean(cKey && busyKeys.has(cKey));
                  const isRunning = linkedContainer?.state === 'running';

                  return (
                    <div
                      key={app.id}
                      title={`${privacy.redactText(app.description)} · Host: ${privacy.redactHostName(app.serverId, app.serverId)}\n${status.label}: ${privacy.redactText(status.reason)}${
                        health?.latencyMs !== undefined &&
                        health.probeSource !== 'docker-fallback' &&
                        health.probeSource !== 'docker'
                          ? ` · ${health.latencyMs}ms`
                          : ''
                      }${
                        insight?.metrics?.length
                          ? `\n${insight.metrics.map((m) => `${m.label}: ${privacy.redactText(m.value)}`).join(' · ')}`
                          : ''
                      }`}
                      onClick={() => {
                        if (showingSelection && cKey) toggleSelectKey(cKey);
                      }}
                      className={`glass-tile card-interactive group relative overflow-hidden rounded-[20px] ${
                        compact ? 'p-2.5' : 'px-3.5 py-3'
                      } flex items-center gap-3 ${showingSelection && cKey ? 'cursor-pointer' : ''} ${
                        isSelected ? 'ring-1 ring-[#6ba8f5]/80' : ''
                      }`}
                    >
                      {/* Multi-select Checkbox */}
                      {showingSelection && cKey && (
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isSelected}
                          aria-label={`Select ${app.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectKey(cKey);
                          }}
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition cursor-pointer ${
                            isSelected
                              ? 'border-[#6ba8f5] bg-[#6ba8f5] text-white'
                              : 'border-white/20 surface-chip hover:border-white/40'
                          }`}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                        </button>
                      )}

                      {/* Subtle brand-tinted top sheen on hover */}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-4 top-0 h-px opacity-0 group-hover:opacity-70 transition-opacity duration-300"
                        style={{
                          background: brandTint
                            ? `linear-gradient(90deg, transparent, ${brandTint}, transparent)`
                            : `linear-gradient(90deg, transparent, var(--accent-tint, #8ab4e8), transparent)`,
                        }}
                      />

                      {/* Icon + Body */}
                      <a
                        {...privacy.linkProps(app.url)}
                        onClick={(e) => {
                          if (showingSelection && cKey) {
                            e.preventDefault();
                          }
                        }}
                        className="flex flex-1 items-center gap-3 min-w-0"
                      >
                        <div className="relative shrink-0">
                          <BrandMark
                            name={app.icon}
                            appId={app.id}
                            containerName={app.containerName}
                            insightType={app.insightConfig?.type}
                            className={compact ? 'h-10 w-10' : 'h-12 w-12'}
                            featured={attentionBadge?.label === 'Update'}
                          />
                          <span
                            title={`${status.label}: ${privacy.redactText(status.reason)}`}
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-canvas,#0a0b0e)] ${status.dotClass}`}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate text-sm font-semibold tracking-tight ink-1 transition group-hover:opacity-80">
                              {privacy.redactText(app.name)}
                            </span>
                            {attentionBadge && (
                              <span
                                title={privacy.redactText(attentionBadge.title)}
                                className={`rounded-full px-2 py-0 text-[10.5px] font-medium shrink-0 ${attentionBadge.className}`}
                              >
                                {attentionBadge.label}
                              </span>
                            )}
                            <ArrowUpRight className="w-3.5 h-3.5 ink-3 opacity-0 -translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0 transition shrink-0" />
                          </div>

                          <p className="truncate text-xs ink-2 leading-snug">
                            {privacy.redactText(status.summary)}
                          </p>

                          <div className="flex items-center gap-1.5 font-mono text-[11px] ink-3 pt-0.5">
                            <span className="truncate">{privacy.redactHostName(app.serverId, app.serverId)}</span>
                            {health?.latencyMs !== undefined &&
                              health.reachable &&
                              health.probeSource !== 'docker-fallback' &&
                              health.probeSource !== 'docker' && (
                                <>
                                  <span>·</span>
                                  <span className="tabular-nums">{health.latencyMs}ms</span>
                                </>
                              )}
                          </div>
                        </div>
                      </a>

                      {/* Compact inline Inspect trigger on touch devices so subtitles never overlap */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInspectApp(app);
                        }}
                        aria-label={`Inspect ${app.name}`}
                        title={`Inspect ${app.name}`}
                        className="flex [@media(hover:hover)_and_(pointer:fine)]:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl surface-chip ink-2 active:bg-white/[0.12] cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>

                      {/* Side Actions (hover-reveal on desktop keeps subtitles readable) */}
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-xl glass-popover px-1 py-1 shrink-0 opacity-0 pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity duration-150"
                      >
                        {onToggleFavorite && (
                          <button
                            type="button"
                            onClick={() => onToggleFavorite(app.id)}
                            title={favSet.has(app.id) ? `Unpin ${app.name} from Quick Launch` : `Pin ${app.name} to Quick Launch`}
                            aria-label={favSet.has(app.id) ? `Unpin ${app.name}` : `Pin ${app.name}`}
                            className={`flex h-7 w-7 items-center justify-center rounded-lg transition cursor-pointer ${
                              favSet.has(app.id)
                                ? 'text-amber-400 hover:bg-amber-400/15'
                                : 'ink-3 hover:bg-white/[0.08] hover:text-amber-300'
                            }`}
                          >
                            <Star className={`w-3.5 h-3.5 ${favSet.has(app.id) ? 'fill-current' : ''}`} />
                          </button>
                        )}
                        {onControlContainers && app.containerName && linkedContainer && !readOnly && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              requestContainerAction(
                                [{ serverId: app.serverId, containerName: app.containerName! }],
                                isRunning ? 'stop' : 'start',
                              )
                            }
                            title={isRunning ? `Stop ${app.name}` : `Start ${app.name}`}
                            aria-label={isRunning ? `Stop ${app.name}` : `Start ${app.name}`}
                            className={`flex h-7 w-7 items-center justify-center rounded-lg transition cursor-pointer disabled:opacity-50 ${
                              isRunning
                                ? 'ink-2 hover:bg-rose-500/15 hover:text-rose-400'
                                : 'ink-2 hover:bg-emerald-500/15 hover:text-emerald-400'
                            }`}
                          >
                            {isBusy ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : isRunning ? (
                              <Square className="w-3 h-3 fill-current" />
                            ) : (
                              <Play className="w-3.5 h-3.5 fill-current" />
                            )}
                          </button>
                        )}
                        {app.containerName && (
                          <button
                            type="button"
                            onClick={() => onOpenLogs(app.serverId, app.containerName!)}
                            title={`Stream logs for ${app.containerName}`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg ink-2 hover:bg-white/[0.08] hover:ink-1 active:bg-white/[0.12] transition cursor-pointer"
                            aria-label={`Logs for ${app.name}`}
                          >
                            <ScrollText className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setInspectApp(app)}
                          title={`Inspect ${app.name} health, insights & links`}
                          className="flex h-7 w-7 items-center justify-center rounded-lg ink-2 hover:bg-white/[0.08] hover:ink-1 active:bg-white/[0.12] transition cursor-pointer"
                          aria-label={`Inspect ${app.name}`}
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Sticky Multi-App Batch Action Bar */}
      {selectedTargets.length > 0 && (
        <div
          role="region"
          aria-label="Selected app actions"
          className="sticky bottom-3 z-30 mx-auto w-fit max-w-full glass-popover animate-panel-in rounded-2xl px-3 py-2 flex flex-wrap items-center gap-2"
        >
          <span className="text-xs font-semibold ink-1 tabular-nums px-1">
            {selectedTargets.length} selected
          </span>
          <button
            type="button"
            onClick={() => setSelectedKeys(new Set(selectableTargets.map((t) => t.key)))}
            className="surface-chip rounded-full px-2.5 py-1 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer"
          >
            All ({selectableTargets.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedKeys(new Set());
              setSelectMode(false);
            }}
            className="surface-chip rounded-full px-2.5 py-1 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer"
          >
            Clear
          </button>
          {onControlContainers && (
            <>
              <button
                type="button"
                disabled={anyBatchBusy || readOnly}
                onClick={() => requestContainerAction(selectedTargets, 'stop', true)}
                className="pill-err inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
              >
                <Square className="w-3 h-3 fill-current" />
                Stop
              </button>
              <button
                type="button"
                disabled={anyBatchBusy || readOnly}
                onClick={() => void runContainerAction(selectedTargets, 'start', true)}
                className="pill-ok inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3 h-3 fill-current" />
                Start
              </button>
              <button
                type="button"
                disabled={anyBatchBusy || readOnly}
                onClick={() => requestContainerAction(selectedTargets, 'restart', true)}
                className="surface-chip inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold ink-1 cursor-pointer disabled:opacity-50"
              >
                <RotateCw className={`w-3 h-3 ${anyBatchBusy ? 'animate-spin' : ''}`} />
                Restart
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              if (onOpenMultipleLogs) onOpenMultipleLogs(selectedTargets);
              else selectedTargets.forEach((t) => onOpenLogs(t.serverId, t.containerName));
            }}
            className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold cursor-pointer"
          >
            <ScrollText className="w-3 h-3" />
            Logs
          </button>
        </div>
      )}

      {/* Service Detail Side Card */}
      {(() => {
        if (!inspectApp) return null;
        const app = inspectApp;
        const health = appHealth[app.id];
        const insight = appInsights[app.id];
        const linked = app.containerName
          ? containerByKey.get(containerKey(app.serverId, app.containerName))
          : undefined;
        const status = getServiceHealthPresentation(app, health, insight, linked, hosts[app.serverId]?.online);
        const mappedSecretKey = getSecretKeyForInsightType(app.insightConfig?.type);
        const showConfigureSecretCta = Boolean(
          onConfigureSecret && mappedSecretKey && isInsightAuthAttention(insight),
        );

        return (
          <DetailSideCard
            open={true}
            onClose={() => setInspectApp(null)}
            title={privacy.redactText(app.name)}
            subtitle={`${privacy.redactText(app.description)} · Host: ${privacy.redactHostName(app.serverId, app.serverId)}`}
            footer={
              <>
                <a
                  {...privacy.linkProps(app.url)}
                  title={privacy.enabled ? privacy.redactUrl(app.url) : app.url}
                  className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
                >
                  Open Service <ExternalLink className="w-3.5 h-3.5" />
                </a>
                {app.altUrl && (
                  <a
                    {...privacy.linkProps(app.altUrl)}
                    title={privacy.enabled ? privacy.redactUrl(app.altUrl) : app.altUrl}
                    className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1"
                  >
                    Open LAN <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                {onToggleFavorite && (
                  <button
                    type="button"
                    onClick={() => onToggleFavorite(app.id)}
                    aria-label={favSet.has(app.id) ? `Unpin ${app.name}` : `Pin ${app.name}`}
                    className={`surface-chip inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium cursor-pointer ${
                      favSet.has(app.id) ? 'text-amber-400' : 'ink-1'
                    }`}
                  >
                    <Star className={`w-3.5 h-3.5 ${favSet.has(app.id) ? 'fill-current' : ''}`} />
                    {favSet.has(app.id) ? 'Pinned' : 'Pin'}
                  </button>
                )}
                {onControlContainers && app.containerName && linked && !readOnly && (
                  <>
                    <button
                      type="button"
                      disabled={busyKeys.has(containerKey(app.serverId, app.containerName))}
                      onClick={() =>
                        requestContainerAction(
                          [{ serverId: app.serverId, containerName: app.containerName! }],
                          linked.state === 'running' ? 'stop' : 'start',
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                        linked.state === 'running' ? 'pill-err' : 'pill-ok'
                      }`}
                    >
                      {linked.state === 'running' ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current" />
                      )}
                      {linked.state === 'running' ? 'Stop' : 'Start'}
                    </button>
                    <button
                      type="button"
                      disabled={busyKeys.has(containerKey(app.serverId, app.containerName))}
                      onClick={() =>
                        requestContainerAction(
                          [{ serverId: app.serverId, containerName: app.containerName! }],
                          'restart',
                        )
                      }
                      className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ink-1 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCw className="w-3 h-3" /> Restart
                    </button>
                  </>
                )}
                {app.containerName && (
                  <button
                    type="button"
                    onClick={() => {
                      setInspectApp(null);
                      onOpenLogs(app.serverId, app.containerName!);
                    }}
                    className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                  >
                    <ScrollText className="w-3.5 h-3.5" /> Logs
                  </button>
                )}
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <div className="surface-chip rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="ink-3">Health</span>
                  <div className="flex items-center gap-1.5">
                    {app.autoDiscovered && (
                      <span className="surface-chip rounded-full px-2 py-0.5 text-[11px] font-mono ink-2">
                        Auto-discovered
                      </span>
                    )}
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${status.badgeClass}`}>
                      <span className={`h-2 w-2 rounded-full ${status.dotClass}`} />
                      {status.label}
                    </span>
                  </div>
                </div>
                {health?.probeSource && (
                  <div className="flex justify-between gap-2">
                    <span className="ink-3">Probe Source</span>
                    <span className="font-mono ink-1 text-right">
                      {PROBE_SOURCE_LABELS[health.probeSource]}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="ink-3">Reason</span>
                  <span className="font-mono ink-1 text-right">{privacy.redactText(status.reason)}</span>
                </div>
                {health?.latencyMs !== undefined && (
                  <div className="flex justify-between gap-2">
                    <span className="ink-3">Probe Latency</span>
                    <span className="font-mono ink-1">{health.latencyMs}ms</span>
                  </div>
                )}
                <div className="space-y-1 pt-1 border-t border-white/[0.07]">
                  <span className="ink-3 block">Endpoint URL</span>
                  <p className="break-all font-mono ink-1">{privacy.redactUrl(app.url)}</p>
                </div>
              </div>

              {(latencyHistory[app.id]?.length ?? 0) >= 2 && (() => {
                const samples = latencyHistory[app.id];
                const minL = Math.min(...samples);
                const maxL = Math.max(...samples);
                const avgL = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
                return (
                  <div className="surface-chip rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium ink-2">Latency Trend</span>
                      <span className="font-mono ink-3 tabular-nums">
                        {minL}–{maxL}ms · avg {avgL}ms
                      </span>
                    </div>
                    <AreaSparkline
                      values={samples}
                      stroke="#68b897"
                      height={56}
                      unit="ms"
                    />
                  </div>
                );
              })()}

              {showConfigureSecretCta && (
                <div className="pill-warn rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium">
                      {insight?.status === 'auth-needed'
                        ? 'Telemetry API key not configured'
                        : 'Telemetry credentials rejected'}
                    </p>
                    <p className="text-[11px] opacity-80 truncate font-mono">{mappedSecretKey}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setInspectApp(null);
                      onConfigureSecret!(app.insightConfig!.type);
                    }}
                    className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium shrink-0 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Configure API Key →
                  </button>
                </div>
              )}

              {insight && insight.metrics.length > 0 && (
                <div className="grid grid-cols-2 gap-2.5">
                  {insight.metrics.map((m) => (
                    <div key={m.label} className="surface-chip rounded-xl p-3">
                      <span className="text-[11px] uppercase tracking-wider ink-3 block">{m.label}</span>
                      <span className="font-mono text-sm font-semibold ink-1 mt-0.5 block">
                        {privacy.redactText(m.value)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {linked && (
                <div className="surface-chip rounded-xl p-3.5 space-y-1.5">
                  <div className="flex justify-between gap-2">
                    <span className="ink-3">Container</span>
                    <span className="font-mono ink-1">{linked.name}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="ink-3">Runtime</span>
                    <span className="font-mono ink-1">{linked.status}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="ink-3">CPU / RAM</span>
                    <span className="font-mono ink-1">
                      {linked.cpuPercent ?? '—'}% · {formatMemoryMb(linked.memoryUsedMb)}
                    </span>
                  </div>
                  {linked.imageUpdate?.status === 'update-available' && (
                    <div className="flex justify-between gap-2">
                      <span className="ink-3">Image Update</span>
                      <span className="pill-warn rounded-full border px-2 py-0.5 font-mono text-[11px]">
                        {formatImageUpdateLabel(linked.imageUpdate)}
                      </span>
                    </div>
                  )}
                  {app.autoDiscovered && (
                    <button
                      type="button"
                      onClick={() => void copyYaml(linked)}
                      className="mt-2 liquid-pill inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer"
                    >
                      {copiedYamlId === linked.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied YAML Snippet
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" /> Copy config.yaml Snippet
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          </DetailSideCard>
        );
      })()}
    </div>
  );
};