import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  PackagePlus,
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
import { formatMemoryMb } from '../utils/format';
import { getServiceHealthPresentation } from '../utils/health';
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
  onSelectHostFilter: (hostId: string | null) => void;
  onSearchChange: (q: string) => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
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

function formatInlineInsight(app: AppConfig, insight?: AppInsight): string {
  if (insight?.metrics && insight.metrics.length > 0 && insight.status === 'ok') {
    return insight.metrics
      .slice(0, 2)
      .map((m) => `${m.value} ${m.label.toLowerCase()}`)
      .join(' · ');
  }
  return insight?.summary || app.description;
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
  onSelectHostFilter,
  onSearchChange,
  onOpenLogs,
}) => {
  const privacy = usePrivacy();
  const [category, setCategory] = useState<'all' | AppCategory>('all');
  const [showUnmapped, setShowUnmapped] = useState(false);
  const [copiedYamlId, setCopiedYamlId] = useState<string | null>(null);
  const [inspectApp, setInspectApp] = useState<AppConfig | null>(null);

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
  }, [filteredApps, appHealth, appInsights, containerByKey, hosts]);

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
      {/* Slim Filter & Control Bar */}
      <div className="liquid-glass rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {hostOptions.length > 1 && (
            <div className="surface-chip flex items-center gap-0.5 rounded-xl p-0.5">
              <button
                type="button"
                onClick={() => onSelectHostFilter(null)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  selectedHostFilter === null ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                }`}
              >
                All Hosts
              </button>
              {hostOptions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectHostFilter(selectedHostFilter === s.id ? null : s.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    selectedHostFilter === s.id ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                  }`}
                >
                  {s.name ? privacy.redactHostName(s.id, s.name) : s.id}
                </button>
              ))}
            </div>
          )}

          {availableCategories.length > 2 && (
            <div className="flex flex-wrap items-center gap-1">
              {availableCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer border ${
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

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
          {unmappedContainers.length > 0 && (
            <button
              type="button"
              onClick={() => setShowUnmapped((s) => !s)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                showUnmapped ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
              }`}
              title="Headless / infrastructure containers not shown as Web Apps"
            >
              <PackagePlus className="w-3 h-3" />
              {unmappedContainers.length} infra
            </button>
          )}
          <span
            className="font-mono text-[11px] ink-3 shrink-0 tabular-nums"
            title={`${summaryStats.healthy} full telemetry · ${Math.max(0, summaryStats.reachable - summaryStats.healthy)} reachable awaiting API token · ${summaryStats.down} down`}
          >
            {summaryStats.reachable}/{summaryStats.total} reachable
          </span>
          <div className="relative flex-1 sm:w-52 sm:flex-initial">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Filter apps..."
              className="surface-chip w-full rounded-xl pl-8 pr-3 py-1 text-xs ink-1 placeholder:text-zinc-500 focus:outline-none focus:border-white/30"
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

          <div className="grid grid-cols-1 @md:grid-cols-2 @[820px]:grid-cols-3 gap-2.5">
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
                <span className="font-mono text-xs ink-3 shrink-0">
                  {section.items.length}
                </span>
              </div>

              <div className="grid grid-cols-1 @md:grid-cols-2 @[720px]:grid-cols-3 @[1080px]:grid-cols-4 gap-3">
                {section.items.map((app) => {
                  const accent = ACCENT_STYLES[app.accent] || ACCENT_STYLES.sky;
                  const health = appHealth[app.id];
                  const insight = appInsights[app.id];
                  const linkedContainer = app.containerName
                    ? containerByKey.get(`${app.serverId}:${app.containerName}`)
                    : undefined;
                  const status = getServiceHealthPresentation(
                    app,
                    health,
                    insight,
                    linkedContainer,
                    hosts[app.serverId]?.online,
                  );
                  const hasUpdate = linkedContainer?.imageUpdate?.status === 'update-available';
                  const subtitle = formatInlineInsight(app, insight);

                  return (
                    <div
                      key={app.id}
                      title={`${privacy.redactText(app.description)} · Host: ${privacy.redactHostName(app.serverId, app.serverId)}\n${status.label}: ${privacy.redactText(status.reason)}${
                        health?.latencyMs !== undefined ? ` · ${health.latencyMs}ms` : ''
                      }${
                        insight?.metrics?.length
                          ? `\n${insight.metrics.map((m) => `${m.label}: ${privacy.redactText(m.value)}`).join(' · ')}`
                          : ''
                      }`}
                      className={`liquid-glass group relative overflow-hidden rounded-2xl ${
                        compact ? 'p-2.5' : 'px-3.5 py-3'
                      } flex items-center gap-3 transition-all duration-200 hover:-translate-y-0.5 hover:border-white/20`}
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
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#111114] ${status.dotClass}`}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate text-sm font-semibold tracking-tight ink-1 group-hover:text-white transition">
                              {privacy.redactText(app.name)}
                            </span>
                            {app.autoDiscovered && (
                              <span
                                className="surface-chip rounded-full px-1.5 py-0 text-[11px] font-mono ink-2 shrink-0"
                                title="Automatically discovered from running containers"
                              >
                                auto
                              </span>
                            )}
                            {status.state === 'basic' && (
                              <span
                                className="surface-chip rounded-full px-1.5 py-0 text-[11px] font-mono ink-3 shrink-0"
                                title="HTTP healthy · Optional telemetry API key not set"
                              >
                                No API
                              </span>
                            )}
                            {hasUpdate && (
                              <span className="pill-warn rounded-full border px-1.5 py-0 text-[11px] font-mono shrink-0">
                                upd
                              </span>
                            )}
                            <ArrowUpRight className="w-3.5 h-3.5 ink-3 opacity-0 -translate-x-0.5 group-hover:opacity-100 group-hover:translate-x-0 transition shrink-0" />
                          </div>

                          <p className="truncate text-xs ink-2 leading-snug">
                            {privacy.redactText(
                              status.state === 'unreachable' || status.state === 'offline'
                                ? status.reason
                                : subtitle,
                            )}
                          </p>

                          <div className="flex items-center gap-1.5 font-mono text-[11px] ink-3 pt-0.5">
                            <span className="truncate">{privacy.redactHostName(app.serverId, app.serverId)}</span>
                            {status.state === 'degraded' && (
                              <span className="text-amber-300/90 truncate">· {status.label.toLowerCase()}</span>
                            )}
                            {(health?.probeSource === 'docker-fallback' || health?.probeSource === 'docker') && (
                              <span
                                title={privacy.redactText(status.reason)}
                                className="surface-chip rounded-full px-1.5 py-0 text-[10px] ink-2 shrink-0"
                              >
                                via Docker
                              </span>
                            )}
                            {health?.latencyMs !== undefined && health.reachable && health.probeSource !== 'docker-fallback' && health.probeSource !== 'docker' && (
                              <>
                                <span>·</span>
                                <span className="tabular-nums">{health.latencyMs}ms</span>
                              </>
                            )}
                          </div>
                        </div>
                      </a>

                      {/* Side Card Details & Logs Trigger */}
                      <div className="flex flex-col items-end justify-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setInspectApp(app)}
                          title={`Inspect ${app.name} health, insights & links`}
                          className="flex h-7 w-7 items-center justify-center rounded-lg ink-3 hover:bg-white/[0.08] hover:ink-1 transition cursor-pointer"
                          aria-label={`Inspect ${app.name}`}
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                        {app.containerName && (
                          <button
                            type="button"
                            onClick={() => onOpenLogs(app.serverId, app.containerName!)}
                            title={`Stream logs for ${app.containerName}`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg ink-3 hover:bg-white/[0.08] hover:ink-1 transition cursor-pointer"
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
                  <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${status.badgeClass}`}>
                    <span className={`h-2 w-2 rounded-full ${status.dotClass}`} />
                    {status.label}
                  </span>
                </div>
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
