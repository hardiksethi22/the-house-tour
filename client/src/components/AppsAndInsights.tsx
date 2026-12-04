import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ScrollText,
  Search,
} from 'lucide-react';
import type {
  AppCategory,
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  SanitizedServerConfig,
} from '../../../shared/types';
import { ACCENT_STYLES, AppIcon } from './AppIcon';

interface AppsAndInsightsProps {
  apps: AppConfig[];
  servers: SanitizedServerConfig[];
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
  if (insight?.metrics && insight.metrics.length > 0) {
    return insight.metrics
      .slice(0, 2)
      .map((m) => `${m.value} ${m.label.toLowerCase()}`)
      .join(' · ');
  }
  return insight?.summary || app.description;
}

export const AppsAndInsights: React.FC<AppsAndInsightsProps> = ({
  apps,
  servers,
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
  const [category, setCategory] = useState<'all' | AppCategory>('all');

  const containerByKey = useMemo(() => {
    const map = new Map<string, ContainerInfo>();
    containers.forEach((c) => map.set(`${c.serverId}:${c.name}`, c));
    return map;
  }, [containers]);

  const availableCategories = useMemo(() => {
    const present = new Set(apps.map((a) => a.category));
    const list: Array<{ id: 'all' | AppCategory; label: string }> = [{ id: 'all', label: 'All' }];
    CATEGORY_ORDER.forEach((cat) => {
      if (present.has(cat)) {
        list.push({ id: cat, label: CATEGORY_LABELS[cat] });
      }
    });
    return list;
  }, [apps]);

  const q = searchQuery.trim().toLowerCase();

  const filteredApps = useMemo(() => {
    return apps.filter((app) => {
      if (selectedHostFilter && app.serverId !== selectedHostFilter) return false;
      if (category !== 'all' && app.category !== category) return false;
      if (
        q &&
        !app.name.toLowerCase().includes(q) &&
        !app.description.toLowerCase().includes(q) &&
        !app.serverId.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [apps, selectedHostFilter, category, q]);

  const hostOptions = useMemo(() => {
    const activeIds = new Set(apps.map((a) => a.serverId));
    return servers.filter((s) => activeIds.has(s.id));
  }, [apps, servers]);

  const sections = useMemo(() => {
    if (category !== 'all' || q) {
      return [{ id: 'filtered', title: category === 'all' ? 'Matching Services' : CATEGORY_LABELS[category], items: filteredApps }];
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
    const online = filteredApps.filter((app) => {
      const health = appHealth[app.id];
      const linked = app.containerName ? containerByKey.get(`${app.serverId}:${app.containerName}`) : undefined;
      return health?.reachable !== null && health?.reachable !== undefined
        ? health.reachable
        : linked?.state === 'running';
    }).length;
    return { online, total: filteredApps.length };
  }, [filteredApps, appHealth, containerByKey]);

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
                  {s.name}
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

        <div className="flex items-center gap-2.5 w-full sm:w-auto justify-between sm:justify-end">
          <span className="font-mono text-[11px] ink-3 shrink-0 tabular-nums">
            {summaryStats.online}/{summaryStats.total} up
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
                <h2 className="text-[11px] font-semibold uppercase tracking-wider ink-3 shrink-0">
                  {section.title}
                </h2>
                <div className="h-px flex-1 bg-white/[0.07]" />
                <span className="font-mono text-[10.5px] ink-3 shrink-0">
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
                  const isOnline =
                    health?.reachable !== null && health?.reachable !== undefined
                      ? health.reachable
                      : linkedContainer?.state === 'running';
                  const hasUpdate = linkedContainer?.imageUpdate?.status === 'update-available';
                  const subtitle = formatInlineInsight(app, insight);

                  return (
                    <div
                      key={app.id}
                      title={`${app.description} · Host: ${app.serverId}${
                        health?.latencyMs !== undefined ? ` · ${health.latencyMs}ms` : ''
                      }${
                        insight?.metrics?.length
                          ? `\n${insight.metrics.map((m) => `${m.label}: ${m.value}`).join(' · ')}`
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
                        href={app.url}
                        target="_blank"
                        rel="noreferrer"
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
                            title={isOnline ? 'Reachable' : 'Unreachable'}
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#111114] ${
                              isOnline ? 'bg-emerald-400' : 'bg-rose-400'
                            }`}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate text-[13px] font-semibold tracking-tight ink-1 group-hover:text-white transition">
                              {app.name}
                            </span>
                            {hasUpdate && (
                              <span className="pill-warn rounded-full border px-1.5 py-0 text-[9px] font-mono leading-4 shrink-0">
                                upd
                              </span>
                            )}
                            <ArrowUpRight className="w-3 h-3 ink-3 opacity-0 -translate-x-0.5 group-hover:opacity-100 group-hover:translate-x-0 transition shrink-0" />
                          </div>

                          <p className="truncate text-[11px] ink-2 leading-snug">
                            {subtitle}
                          </p>

                          <div className="flex items-center gap-1.5 font-mono text-[10px] ink-3 pt-0.5">
                            <span className="truncate">{app.serverId}</span>
                            {health?.latencyMs !== undefined && isOnline && (
                              <>
                                <span>·</span>
                                <span className="tabular-nums">{health.latencyMs}ms</span>
                              </>
                            )}
                          </div>
                        </div>
                      </a>

                      {/* Compact Right Edge Quick Actions */}
                      {(app.containerName || app.altUrl) && (
                        <div className="flex flex-col items-end justify-center gap-1 shrink-0">
                          {app.containerName && (
                            <button
                              type="button"
                              onClick={() => onOpenLogs(app.serverId, app.containerName!)}
                              title={`Stream logs for ${app.containerName}`}
                              className="surface-chip flex h-6 w-6 items-center justify-center rounded-lg ink-3 hover:ink-1 cursor-pointer"
                              aria-label={`Logs for ${app.name}`}
                            >
                              <ScrollText className="w-3 h-3" />
                            </button>
                          )}
                          {app.altUrl && (
                            <a
                              href={app.altUrl}
                              target="_blank"
                              rel="noreferrer"
                              title={`Open LAN fallback (${app.altUrl})`}
                              className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[9.5px] ink-3 hover:ink-1"
                            >
                              LAN
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};
