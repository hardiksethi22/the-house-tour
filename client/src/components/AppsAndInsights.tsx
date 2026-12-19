import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  PackagePlus,
  Power,
  RefreshCw,
  ScrollText,
  Search,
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
import { ACCENT_STYLES, AppIcon } from './AppIcon';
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
  onConfigureSecret?: (insightType: string) => void;
  onControlStack?: (serverId: string, stack: string, action: 'stop' | 'start') => Promise<void>;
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
  onConfigureSecret,
  onControlStack,
}) => {
  const privacy = usePrivacy();
  const [category, setCategory] = useState<'all' | AppCategory>('all');
  const [showUnmapped, setShowUnmapped] = useState(false);
  const [copiedYamlId, setCopiedYamlId] = useState<string | null>(null);
  const [inspectApp, setInspectApp] = useState<AppConfig | null>(null);
  const [togglingMediaStack, setTogglingMediaStack] = useState<string | null>(null);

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

  const serverById = useMemo(() => new Map(servers.map((s) => [s.id, s])), [servers]);

  const containerByKey = useMemo(() => {
    const map = new Map<string, ContainerInfo>();
    containers.forEach((c) => map.set(`${c.serverId}:${c.name}`, c));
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
      if (c.state !== 'running') return false;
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
      const linked = app.containerName ? containerByKey.get(`${app.serverId}:${app.containerName}`) : undefined;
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

  return (
    <div className="@container space-y-5">
      {/* Single Responsive Filter & Control Bar */}
      <div className="liquid-glass rounded-2xl p-3 sm:px-3.5 sm:py-2.5 flex flex-col lg:flex-row lg:flex-wrap lg:items-center gap-2.5">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 min-w-0">
          {hostOptions.length > 1 && (
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 overflow-x-auto scrollbar-none pb-0.5 sm:pb-0">
              <button
                type="button"
                onClick={() => onSelectHostFilter(null)}
                className={`rounded-xl px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                  selectedHostFilter === null ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1 hover:bg-white/[0.04]'
                }`}
              >
                All Hosts
              </button>
              {hostOptions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectHostFilter(selectedHostFilter === s.id ? null : s.id)}
                  className={`rounded-xl px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                    selectedHostFilter === s.id ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1 hover:bg-white/[0.04]'
                  }`}
                >
                  {s.name ? privacy.redactHostName(s.id, s.name) : s.id}
                </button>
              ))}
            </div>
          )}

          {hostOptions.length > 1 && availableCategories.length > 2 && (
            <span aria-hidden="true" className="hidden lg:block h-4 w-px bg-white/[0.08]" />
          )}

          {availableCategories.length > 2 && (
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 overflow-x-auto scrollbar-none pb-0.5 sm:pb-0">
              {availableCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  className={`rounded-full px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer border shrink-0 whitespace-nowrap ${
                    category === cat.id
                      ? 'liquid-pill ink-1'
                      : 'border-transparent ink-3 hover:ink-1 hover:bg-white/[0.04]'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:ml-auto flex flex-wrap items-center gap-2 w-full lg:w-auto justify-between lg:justify-end min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            {unmappedContainers.length > 0 && (
              <button
                type="button"
                onClick={() => setShowUnmapped((s) => !s)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
                  showUnmapped ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                }`}
                title="Headless / infrastructure containers not shown as Web Apps"
              >
                <PackagePlus className="w-3 h-3" />
                Infra ({unmappedContainers.length})
              </button>
            )}
            <span
              className="font-mono text-[11px] ink-3 shrink-0 tabular-nums"
              title={`${summaryStats.healthy} full telemetry · ${Math.max(0, summaryStats.reachable - summaryStats.healthy)} reachable awaiting API token · ${summaryStats.down} down`}
            >
              {summaryStats.reachable}/{summaryStats.total} reachable
            </span>
          </div>
          <div className="relative min-w-0 w-full sm:w-48">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Filter apps..."
              aria-label="Filter apps"
              className="surface-chip w-full rounded-xl pl-8 pr-3 py-1.5 text-xs ink-1 placeholder:opacity-50 focus:outline-none focus:border-white/30"
            />
          </div>
        </div>
      </div>

      {/* Headless / Infrastructure Containers Drawer */}
      {showUnmapped && unmappedContainers.length > 0 && (
        <div className="liquid-glass animate-panel-in rounded-2xl p-4 space-y-3">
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
              return (
                <div
                  key={c.id}
                  className="liquid-glass-subtle flex items-center justify-between gap-2.5 rounded-xl px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <span className="truncate text-xs font-semibold ink-1">{c.name}</span>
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

      {/* Category Shelves directly on canvas */}
      {filteredApps.length === 0 ? (
        <div className="liquid-glass rounded-2xl p-8 text-center text-xs ink-3 space-y-2.5">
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

              <div className="grid grid-cols-1 @md:grid-cols-2 @[45rem]:grid-cols-3 @[67.5rem]:grid-cols-4 gap-3">
                {section.items.map((app) => {
                  const accent = ACCENT_STYLES[app.accent] || ACCENT_STYLES.sky;
                  const health = appHealth[app.id];
                  const insight = appInsights[app.id];
                  const linkedContainer = app.containerName
                    ? containerByKey.get(`${app.serverId}:${app.containerName}`)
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
                      className={`liquid-glass card-interactive group relative overflow-hidden rounded-2xl ${
                        compact ? 'p-2.5' : 'px-3.5 py-3'
                      } flex items-center gap-3`}
                    >
                      {/* Subtle accent top sheen on hover */}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-4 top-0 h-px opacity-40 group-hover:opacity-90 transition-opacity"
                        style={{
                          background: `linear-gradient(90deg, transparent, ${accent.stroke}, transparent)`,
                        }}
                      />

                      {/* Clickable App Icon + Body */}
                      <a
                        {...privacy.linkProps(app.url)}
                        className="flex flex-1 items-center gap-3 min-w-0"
                      >
                        <div className="relative shrink-0">
                          <div
                            className={`flex ${
                              compact ? 'h-9 w-9' : 'h-10 w-10'
                            } items-center justify-center rounded-xl border ${accent.badge}`}
                          >
                            <AppIcon name={app.icon} className="w-4 h-4" />
                          </div>
                          <span
                            title={`${status.label}: ${privacy.redactText(status.reason)}`}
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-canvas)] ${status.dotClass}`}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate text-sm font-semibold tracking-tight ink-1 transition">
                              {privacy.redactText(app.name)}
                            </span>
                            {attentionBadge && (
                              <span
                                title={privacy.redactText(attentionBadge.title)}
                                className={`rounded-full px-1.5 py-0 text-[10.5px] font-medium shrink-0 ${attentionBadge.className}`}
                              >
                                {attentionBadge.label}
                              </span>
                            )}
                            <ArrowUpRight className="w-3.5 h-3.5 ink-3 opacity-0 -translate-x-0.5 group-hover:opacity-100 group-hover:translate-x-0 transition shrink-0" />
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

                      {/* Side Card Details & Logs Trigger */}
                      <div className="flex flex-col items-end justify-center gap-1 shrink-0 opacity-90 sm:opacity-65 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => setInspectApp(app)}
                          title={`Inspect ${app.name} health, insights & links`}
                          className="flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:bg-white/[0.08] hover:ink-1 active:bg-white/[0.12] transition cursor-pointer"
                          aria-label={`Inspect ${app.name}`}
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                        {app.containerName && (
                          <button
                            type="button"
                            onClick={() => onOpenLogs(app.serverId, app.containerName!)}
                            title={`Stream logs for ${app.containerName}`}
                            className="flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:bg-white/[0.08] hover:ink-1 active:bg-white/[0.12] transition cursor-pointer"
                            aria-label={`Logs for ${app.name}`}
                          >
                            <ScrollText className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Service Detail Side Card */}
      {(() => {
        if (!inspectApp) return null;
        const app = inspectApp;
        const health = appHealth[app.id];
        const insight = appInsights[app.id];
        const linked = app.containerName
          ? containerByKey.get(`${app.serverId}:${app.containerName}`)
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
