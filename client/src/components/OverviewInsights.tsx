import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Cpu,
  ExternalLink,
  HardDrive,
  MemoryStick,
} from 'lucide-react';
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostTelemetry,
  SanitizedServerConfig,
} from '../../../shared/types';
import { ACCENT_STYLES, AppIcon } from './AppIcon';
import { DetailSideCard } from './DetailSideCard';
import { getServiceHealthPresentation } from '../utils/health';
import { usePrivacy } from '../utils/privacy';

interface OverviewClusterStripProps {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  apps: AppConfig[];
  appHealth: Record<string, AppHealthStatus>;
  onNavigateServers: () => void;
  onNavigateApps: () => void;
}

export const OverviewClusterStrip: React.FC<OverviewClusterStripProps> = ({
  servers,
  hosts,
  containers,
  apps,
  appHealth,
  onNavigateServers,
  onNavigateApps,
}) => {
  const privacy = usePrivacy();
  const [servicesDrawerOpen, setServicesDrawerOpen] = useState(false);

  const stats = useMemo(() => {
    const onlineServers = servers.filter((s) => hosts[s.id]?.online);
    const totalCores = servers.reduce((acc, s) => acc + s.specs.cores, 0);
    const avgCpu =
      onlineServers.length > 0
        ? Math.round(
            onlineServers.reduce((acc, s) => acc + (hosts[s.id]?.cpuPercent ?? 0), 0) /
              onlineServers.length,
          )
        : 0;

    let memUsed = 0;
    let memTotal = 0;
    let diskUsed = 0;
    let diskTotal = 0;
    for (const srv of servers) {
      const t = hosts[srv.id];
      if (t?.online) {
        memUsed += t.memoryUsedGb;
        memTotal += t.memoryTotalGb;
      } else {
        memTotal += srv.specs.memoryGb;
      }

      const localDisks = (t?.disks || []).filter((d) => !d.isNetworkMount);
      if (localDisks.length > 0) {
        // Deduplicate shared block device backing (e.g. multiple bind paths) by filesystem+size
        const seenFs = new Set<string>();
        for (const d of localDisks) {
          const key = `${srv.id}:${d.filesystem}:${d.totalGb}`;
          if (seenFs.has(key)) continue;
          seenFs.add(key);
          diskUsed += d.usedGb;
          diskTotal += d.totalGb;
        }
      } else if (t?.diskTotalGb !== undefined && t.diskUsedGb !== undefined) {
        diskUsed += t.diskUsedGb;
        diskTotal += t.diskTotalGb;
      }
    }

    const memPct = memTotal > 0 ? Math.round((memUsed / memTotal) * 100) : 0;
    const diskPct = diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : 0;

    const totalApps = apps.length;
    const checked = apps.filter((a) => Boolean(appHealth[a.id]));
    const reachable = apps.filter((a) => {
      const h = appHealth[a.id];
      if (!h) return false;
      return h.reachable === true || h.state === 'healthy' || h.state === 'basic' || h.state === 'degraded';
    });
    const healthy = apps.filter((a) => appHealth[a.id]?.state === 'healthy');
    const basic = apps.filter((a) => appHealth[a.id]?.state === 'basic');
    const degraded = apps.filter((a) => appHealth[a.id]?.state === 'degraded');
    const down = apps.filter((a) => {
      const h = appHealth[a.id];
      return Boolean(h && (h.state === 'unreachable' || h.state === 'offline' || h.reachable === false));
    });
    const latencies = reachable
      .map((a) => appHealth[a.id]?.latencyMs)
      .filter((n): n is number => typeof n === 'number');
    const avgLatency =
      latencies.length > 0
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : null;

    const runningContainers = containers.filter((c) => c.state === 'running').length;

    return {
      onlineNodes: onlineServers.length,
      totalCores,
      avgCpu,
      memUsed: memUsed.toFixed(1),
      memTotal: memTotal.toFixed(0),
      memPct,
      diskUsed: Math.round(diskUsed),
      diskTotal: Math.round(diskTotal),
      diskPct,
      totalApps,
      checkedCount: checked.length,
      reachableCount: reachable.length,
      healthyCount: healthy.length,
      basicCount: basic.length,
      degradedCount: degraded.length,
      downCount: down.length,
      healthyList: healthy,
      basicList: basic,
      degradedList: degraded,
      downList: down,
      pendingList: apps.filter((a) => !appHealth[a.id]),
      avgLatency,
      runningContainers,
      totalContainers: containers.length,
    };
  }, [servers, hosts, containers, apps, appHealth]);

  return (
    <>
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        {/* Cluster CPU */}
        <div className="liquid-glass rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider">
              <Cpu className="w-3.5 h-3.5 text-[#8ab4e8]" />
              Compute Avg
            </span>
            <span className="font-mono ink-2">{stats.totalCores}c</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold tracking-tight ink-1 tabular-nums">
              {stats.avgCpu}%
            </span>
            <span className="font-mono text-xs ink-3">
              {stats.onlineNodes}/{servers.length} up
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#527fb3] to-[#74a3d8] transition-all duration-500"
              style={{ width: `${Math.min(100, stats.avgCpu)}%` }}
            />
          </div>
        </div>

        {/* Cluster Memory */}
        <div
          title={`${stats.runningContainers}/${stats.totalContainers} Docker containers running across hosts (includes web apps & background infra)`}
          className="liquid-glass rounded-2xl p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider">
              <MemoryStick className="w-3.5 h-3.5 text-[#7ac4a5]" />
              Memory Pool
            </span>
            <span className="font-mono ink-2">{stats.memPct}%</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold tracking-tight ink-1 tabular-nums">
              {stats.memUsed} <span className="text-xs font-normal ink-3">/ {stats.memTotal}G</span>
            </span>
            <span className="font-mono text-xs ink-3">
              {stats.runningContainers}/{stats.totalContainers} ct
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#478a6f] to-[#65b092] transition-all duration-500"
              style={{ width: `${Math.min(100, stats.memPct)}%` }}
            />
          </div>
        </div>

        {/* Cluster Storage */}
        <button
          type="button"
          onClick={onNavigateServers}
          className="liquid-glass rounded-2xl p-3.5 space-y-2.5 text-left hover:border-white/20 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider">
              <HardDrive className="w-3.5 h-3.5 text-[#dda171]" />
              Local Storage
            </span>
            <span className="font-mono ink-2">{stats.diskPct}%</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold tracking-tight ink-1 tabular-nums">
              {stats.diskUsed} <span className="text-xs font-normal ink-3">/ {stats.diskTotal} GB</span>
            </span>
            <span className="text-xs ink-3 inline-flex items-center gap-0.5">
              Disks <ArrowRight className="w-3 h-3" />
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#a87143] to-[#cc8f5c] transition-all duration-500"
              style={{ width: `${Math.min(100, stats.diskPct)}%` }}
            />
          </div>
        </button>

        {/* Services Health — click opens Side Card breakdown */}
        <button
          type="button"
          onClick={() => setServicesDrawerOpen(true)}
          title={`Click to inspect · ${stats.reachableCount}/${stats.totalApps} HTTP reachable (${stats.healthyCount} full telemetry · ${stats.basicCount} basic · ${stats.degradedCount} degraded · ${stats.downCount} down)`}
          className="liquid-glass rounded-2xl p-3.5 space-y-2.5 text-left hover:border-white/20 cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider">
              <Activity className="w-3.5 h-3.5 text-[#a1a6e3]" />
              Services Reachable
            </span>
            <span className="font-mono ink-2">
              {stats.avgLatency !== null ? `${stats.avgLatency}ms` : '—'}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold tracking-tight ink-1 tabular-nums">
              {stats.checkedCount > 0 ? stats.reachableCount : '—'}
              <span className="text-xs font-normal ink-3">/{stats.totalApps}</span>
            </span>
            <span className="text-xs ink-3 inline-flex items-center gap-1 truncate">
              {stats.downCount > 0
                ? `${stats.downCount} down`
                : stats.degradedCount > 0
                  ? `${stats.degradedCount} degraded`
                  : stats.basicCount > 0
                    ? `${stats.basicCount} basic`
                    : 'Inspect'}
              <ArrowRight className="w-3 h-3 shrink-0" />
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#6970b8] to-[#8c93db] transition-all duration-500"
              style={{
                width: `${
                  stats.totalApps > 0 && stats.checkedCount > 0
                    ? Math.min(100, (stats.reachableCount / stats.totalApps) * 100)
                    : 100
                }%`,
              }}
            />
          </div>
        </button>
      </section>

      <DetailSideCard
        open={servicesDrawerOpen}
        onClose={() => setServicesDrawerOpen(false)}
        title="Service Reachability"
        subtitle={`${stats.reachableCount}/${stats.totalApps} HTTP reachable · ${stats.healthyCount} full · ${stats.basicCount} basic · ${stats.degradedCount} degraded · ${stats.downCount} down`}
        footer={
          <button
            type="button"
            onClick={() => {
              setServicesDrawerOpen(false);
              onNavigateApps();
            }}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
          >
            Open All Apps <ArrowRight className="w-3.5 h-3.5" />
          </button>
        }
      >
        {[
          { label: 'Unreachable / Offline', items: stats.downList, tone: 'pill-err', dot: 'bg-rose-400' },
          { label: 'Degraded · Telemetry Error', items: stats.degradedList, tone: 'pill-warn', dot: 'bg-amber-400' },
          { label: 'Healthy · Basic Probe (No API)', items: stats.basicList, tone: 'surface-chip', dot: 'bg-emerald-400' },
          { label: 'Healthy · Full Telemetry', items: stats.healthyList, tone: 'pill-ok', dot: 'bg-emerald-400' },
          { label: 'Pending First Check', items: stats.pendingList, tone: 'surface-chip', dot: 'bg-zinc-500' },
        ]
          .filter((g) => g.items.length > 0)
          .map((group) => (
            <section key={group.label} className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold ink-2">
                <span>{group.label}</span>
                <span className="font-mono ink-3">{group.items.length}</span>
              </div>
              <div className="space-y-2">
                {group.items.map((app) => {
                  const h = appHealth[app.id];
                  return (
                    <a
                      key={app.id}
                      {...privacy.linkProps(app.url)}
                      title={privacy.enabled ? privacy.redactUrl(app.url) : app.url}
                      className="surface-chip flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 hover:border-white/20 transition"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${group.dot}`} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold ink-1">{app.name}</div>
                          <div className="truncate text-xs ink-3">
                            {privacy.redactHostName(app.serverId, app.serverId)} ·{' '}
                            {privacy.redactText(h?.reason || 'Pending check')}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-xs font-mono ink-2">
                        {h?.latencyMs !== undefined && h.reachable && <span>{h.latencyMs}ms</span>}
                        <ExternalLink className="w-3.5 h-3.5 ink-3" />
                      </div>
                    </a>
                  );
                })}
              </div>
            </section>
          ))}
      </DetailSideCard>
    </>
  );
};

interface OverviewInsightsProps {
  apps: AppConfig[];
  servers: SanitizedServerConfig[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  onNavigateApps: () => void;
}

const DEFAULT_SPOTLIGHT_IDS = [
  'immich',
  'uptime-kuma',
  'jellyfin',
  'qbittorrent',
  'radarr',
  'sonarr',
  'wud',
  'beszel',
];

export const OverviewInsights: React.FC<OverviewInsightsProps> = ({
  apps,
  servers,
  appHealth,
  appInsights,
  onNavigateApps,
}) => {
  const privacy = usePrivacy();
  const [hostFilter, setHostFilter] = useState<string>('all');

  const spotlightApps = useMemo(() => {
    const pool = hostFilter === 'all' ? apps : apps.filter((a) => a.serverId === hostFilter);
    const picked: AppConfig[] = [];
    const seen = new Set<string>();
    const add = (app: AppConfig) => {
      if (picked.length < 8 && !seen.has(app.id)) {
        seen.add(app.id);
        picked.push(app);
      }
    };

    pool.filter((a) => a.featured).forEach(add);
    pool.filter((a) => DEFAULT_SPOTLIGHT_IDS.includes(a.id)).forEach(add);
    pool.forEach(add);
    return picked;
  }, [apps, hostFilter]);

  const activeServerTabs = useMemo(() => {
    const ids = new Set(apps.map((a) => a.serverId));
    return servers.filter((s) => ids.has(s.id));
  }, [apps, servers]);

  if (apps.length === 0) return null;

  return (
    <section className="@container liquid-glass rounded-3xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-sm sm:text-base font-semibold tracking-tight ink-1">
            Key Services
          </h2>
          {activeServerTabs.length > 1 && (
            <div className="surface-chip flex items-center gap-0.5 rounded-full p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setHostFilter('all')}
                className={`rounded-full px-2.5 py-0.5 font-medium transition cursor-pointer ${
                  hostFilter === 'all' ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                All
              </button>
              {activeServerTabs.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setHostFilter(s.id)}
                  className={`rounded-full px-2.5 py-0.5 font-medium transition cursor-pointer ${
                    hostFilter === s.id ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
                  }`}
                >
                  {privacy.redactHostName(s.id, s.name)}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onNavigateApps}
          className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
        >
          All {apps.length} <ArrowRight className="w-3 h-3" />
        </button>
      </div>

      <div className="grid grid-cols-1 @md:grid-cols-2 @[780px]:grid-cols-4 gap-3">
        {spotlightApps.map((app) => {
          const accent = ACCENT_STYLES[app.accent] || ACCENT_STYLES.sky;
          const insight = appInsights[app.id];
          const health = appHealth[app.id];
          const status = getServiceHealthPresentation(app, health, insight);

          return (
            <a
              key={app.id}
              {...privacy.linkProps(app.url)}
              title={`${privacy.redactText(app.description)} · Host: ${privacy.redactHostName(app.serverId, app.serverId)} · ${status.label}: ${privacy.redactText(status.reason)}${
                health?.latencyMs !== undefined ? ` · ${health.latencyMs}ms` : ''
              }`}
              className="liquid-glass-subtle group flex flex-col justify-between rounded-2xl p-3.5 transition-all duration-200 hover:-translate-y-0.5 hover:border-white/20"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${accent.badge}`}>
                    <AppIcon name={app.icon} className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold ink-1 group-hover:text-white">
                        {privacy.redactText(app.name)}
                      </span>
                      <ExternalLink className="w-2.5 h-2.5 ink-3 opacity-0 group-hover:opacity-100 transition shrink-0" />
                    </div>
                  </div>
                </div>

                <span
                  title={`${status.label}: ${privacy.redactText(status.reason)}`}
                  className={`h-2 w-2 shrink-0 rounded-full ${status.dotClass}`}
                />
              </div>

              {insight && insight.metrics.length > 0 ? (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {insight.metrics.slice(0, 2).map((m) => (
                    <div key={m.label} className="surface-chip rounded-xl px-2.5 py-2 min-w-0">
                      <span className="block truncate text-[11px] uppercase tracking-wider ink-3">
                        {m.label}
                      </span>
                      <span className="block truncate font-mono text-xs font-semibold ink-1 mt-0.5">
                        {privacy.redactText(m.value)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="surface-chip mt-3 rounded-xl px-2.5 py-2 text-xs ink-2 truncate">
                  {privacy.redactText(insight?.summary || app.description)}
                </div>
              )}
            </a>
          );
        })}
      </div>
    </section>
  );
};
