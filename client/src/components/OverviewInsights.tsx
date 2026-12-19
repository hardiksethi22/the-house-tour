import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  Cpu,
  ExternalLink,
  HardDrive,
  MemoryStick,
  Network,
  ShieldAlert,
} from 'lucide-react';
import type {
  AppConfig,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  HostTelemetry,
  IntegrationsConfig,
  SanitizedServerConfig,
  TailscaleLivePeer,
} from '../../../shared/types';
import { ACCENT_STYLES, AppIcon } from './AppIcon';
import { DetailSideCard } from './DetailSideCard';
import {
  getMediaStackStates,
  getServiceHealthPresentation,
  isAppInKilledMediaStack,
} from '../utils/health';
import { formatPercent, summarizeClusterResources } from '../utils/hostMetrics';
import { usePrivacy } from '../utils/privacy';

export type ClusterAttentionKind =
  | 'offline-hosts'
  | 'down-apps'
  | 'audit-critical'
  | 'audit-warnings'
  | 'disk-warnings'
  | 'degraded-apps'
  | 'container-updates';

export type ClusterAttentionTone = 'critical' | 'warning';

export type ClusterAttentionTarget = 'servers' | 'audit' | 'apps' | 'updates' | 'services-drawer';

export interface ClusterAttentionItem {
  id: string;
  kind: ClusterAttentionKind;
  tone: ClusterAttentionTone;
  label: string;
  count: number;
  target: ClusterAttentionTarget;
  serverId?: string;
}

export interface ClusterAttentionInput {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  apps: AppConfig[];
  appHealth: Record<string, AppHealthStatus>;
  auditCriticalCount?: number;
  auditWarningCount?: number;
  redactHostName?: (serverId: string, name: string) => string;
}

/**
 * Aggregates actionable cluster triage items in priority order (critical outages/findings first,
 * then storage/telemetry/update warnings). Returns an empty array when the cluster is healthy.
 */
export function buildClusterAttentionItems({
  servers,
  hosts,
  containers,
  apps,
  appHealth,
  auditCriticalCount = 0,
  auditWarningCount = 0,
  redactHostName,
}: ClusterAttentionInput): ClusterAttentionItem[] {
  const formatHost = (srv: SanitizedServerConfig) =>
    redactHostName ? redactHostName(srv.id, srv.name) : srv.name;

  const items: ClusterAttentionItem[] = [];

  const offlineHosts = servers.filter((s) => hosts[s.id] && !hosts[s.id].online);
  if (offlineHosts.length > 0) {
    items.push({
      id: 'offline-hosts',
      kind: 'offline-hosts',
      tone: 'critical',
      count: offlineHosts.length,
      label:
        offlineHosts.length === 1
          ? `${formatHost(offlineHosts[0])} offline`
          : `${offlineHosts.length} hosts offline`,
      target: 'servers',
      serverId: offlineHosts[0]?.id,
    });
  }

  const killedMediaServers = new Set(
    getMediaStackStates(containers)
      .filter((s) => s.killed)
      .map((s) => s.serverId),
  );

  const downApps = apps.filter((a) => {
    if (isAppInKilledMediaStack(a, containers, killedMediaServers)) return false;
    const h = appHealth[a.id];
    return Boolean(h && (h.state === 'unreachable' || h.state === 'offline' || h.reachable === false));
  });
  if (downApps.length > 0) {
    items.push({
      id: 'down-apps',
      kind: 'down-apps',
      tone: 'critical',
      count: downApps.length,
      label:
        downApps.length === 1
          ? `${downApps[0].name} unreachable`
          : `${downApps.length} services down`,
      target: 'services-drawer',
    });
  }

  if (auditCriticalCount > 0) {
    items.push({
      id: 'audit-critical',
      kind: 'audit-critical',
      tone: 'critical',
      count: auditCriticalCount,
      label: `${auditCriticalCount} critical audit ${auditCriticalCount === 1 ? 'finding' : 'findings'}`,
      target: 'audit',
    });
  }

  const diskWarnings = servers.filter((s) =>
    (hosts[s.id]?.disks || []).some((d) => d.health !== 'healthy' || d.smartStatus === 'FAILED'),
  );
  if (diskWarnings.length > 0) {
    items.push({
      id: 'disk-warnings',
      kind: 'disk-warnings',
      tone: 'warning',
      count: diskWarnings.length,
      label:
        diskWarnings.length === 1
          ? `Storage warning (${formatHost(diskWarnings[0])})`
          : `${diskWarnings.length} storage warnings`,
      target: 'servers',
      serverId: diskWarnings[0]?.id,
    });
  }

  if (auditWarningCount > 0) {
    items.push({
      id: 'audit-warnings',
      kind: 'audit-warnings',
      tone: 'warning',
      count: auditWarningCount,
      label: `${auditWarningCount} audit ${auditWarningCount === 1 ? 'warning' : 'warnings'}`,
      target: 'audit',
    });
  }

  const degradedApps = apps.filter((a) => {
    const h = appHealth[a.id];
    return Boolean(h && h.state === 'degraded' && h.reachable !== false);
  });
  if (degradedApps.length > 0) {
    items.push({
      id: 'degraded-apps',
      kind: 'degraded-apps',
      tone: 'warning',
      count: degradedApps.length,
      label:
        degradedApps.length === 1
          ? `${degradedApps[0].name} degraded`
          : `${degradedApps.length} services degraded`,
      target: 'services-drawer',
    });
  }

  const updatesReady = containers.filter(
    (c) => c.imageUpdate?.status === 'update-available',
  ).length;
  if (updatesReady > 0) {
    items.push({
      id: 'container-updates',
      kind: 'container-updates',
      tone: 'warning',
      count: updatesReady,
      label: `${updatesReady} container ${updatesReady === 1 ? 'update' : 'updates'} ready`,
      target: 'updates',
    });
  }

  return items;
}

interface OverviewClusterStripProps {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  apps: AppConfig[];
  appHealth: Record<string, AppHealthStatus>;
  tailscalePeers?: TailscaleLivePeer[];
  auditCriticalCount?: number;
  auditWarningCount?: number;
  onNavigateServers: (serverId?: string) => void;
  onInspectUpdates?: () => void;
  onNavigateApps: () => void;
  onNavigateAudit?: () => void;
  onOpenTailmesh?: () => void;
}

function renderAttentionIcon(kind: ClusterAttentionKind) {
  switch (kind) {
    case 'audit-critical':
    case 'audit-warnings':
      return <ShieldAlert className="w-3.5 h-3.5 shrink-0" />;
    case 'disk-warnings':
      return <HardDrive className="w-3.5 h-3.5 shrink-0" />;
    case 'container-updates':
      return <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />;
    case 'offline-hosts':
    case 'down-apps':
    case 'degraded-apps':
    default:
      return <AlertTriangle className="w-3.5 h-3.5 shrink-0" />;
  }
}

export const OverviewClusterStrip: React.FC<OverviewClusterStripProps> = ({
  servers,
  hosts,
  containers,
  apps,
  appHealth,
  tailscalePeers = [],
  auditCriticalCount = 0,
  auditWarningCount = 0,
  onNavigateServers,
  onInspectUpdates,
  onNavigateApps,
  onNavigateAudit,
  onOpenTailmesh,
}) => {
  const privacy = usePrivacy();
  const [servicesDrawerOpen, setServicesDrawerOpen] = useState(false);

  const stats = useMemo(() => {
    const totalCores = servers.reduce((acc, s) => acc + s.specs.cores, 0);
    // CPU and memory only aggregate hosts with live figures; an unreachable host's
    // zeroed placeholders would otherwise drag the averages towards 0%.
    const resources = summarizeClusterResources(servers, hosts);

    let diskUsed = 0;
    let diskTotal = 0;
    for (const srv of servers) {
      const t = hosts[srv.id];
      const localDisks = (t?.disks || []).filter((d) => !d.isNetworkMount);
      if (localDisks.length > 0) {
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

    const diskPct = diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : null;

    const killedMediaServers = new Set(
      getMediaStackStates(containers)
        .filter((s) => s.killed)
        .map((s) => s.serverId),
    );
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
      if (isAppInKilledMediaStack(a, containers, killedMediaServers)) return false;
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
    const meshOnline = tailscalePeers.filter((p) => p.online).length;
    const meshTotal = tailscalePeers.length;

    return {
      onlineNodes: resources.onlineNodes,
      reportingNodes: resources.reportingNodes,
      totalCores,
      avgCpu: resources.avgCpu,
      memUsed: resources.reportingNodes > 0 ? resources.memUsedGb.toFixed(1) : '—',
      memTotal: resources.memTotalGb.toFixed(0),
      memPct: resources.memPct,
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
      meshOnline,
      meshTotal,
    };
  }, [servers, hosts, containers, apps, appHealth, tailscalePeers]);

  const attentionItems = useMemo(
    () =>
      buildClusterAttentionItems({
        servers,
        hosts,
        containers,
        apps,
        appHealth,
        auditCriticalCount,
        auditWarningCount,
        redactHostName: (id, name) => privacy.redactHostName(id, name),
      }),
    [servers, hosts, containers, apps, appHealth, auditCriticalCount, auditWarningCount, privacy],
  );

  const handleAttentionClick = (item: ClusterAttentionItem) => {
    switch (item.target) {
      case 'servers':
        onNavigateServers(item.serverId);
        break;
      case 'audit':
        if (onNavigateAudit) onNavigateAudit();
        else onNavigateServers();
        break;
      case 'updates':
        if (onInspectUpdates) onInspectUpdates();
        else onNavigateServers();
        break;
      case 'services-drawer':
        setServicesDrawerOpen(true);
        break;
      case 'apps':
        onNavigateApps();
        break;
    }
  };

  return (
    <>
      <section
        aria-label="Cluster summary metrics"
        className="liquid-glass rounded-2xl grid grid-cols-2 lg:grid-cols-4 overflow-hidden"
      >
        {/* 1. Compute */}
        <div className="px-3.5 py-3 sm:px-5 sm:py-4 flex flex-col justify-between gap-2 border-r border-b lg:border-b-0 border-white/[0.07] min-w-0">
          <div className="flex items-center justify-between gap-1 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium truncate">
              <Cpu className="w-3.5 h-3.5 text-[#8ab4e8] shrink-0" />
              Compute
            </span>
            <span className="font-mono shrink-0">{stats.totalCores}c</span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5 min-w-0">
            <span
              className="text-xl sm:text-2xl font-semibold tracking-tight ink-1 tabular-nums whitespace-nowrap"
              title={
                stats.avgCpu === null
                  ? 'No host is reporting CPU usage'
                  : `Average across ${stats.reportingNodes} reporting host${stats.reportingNodes === 1 ? '' : 's'}`
              }
            >
              {formatPercent(stats.avgCpu)}
            </span>
            <span className="text-[11px] sm:text-xs ink-3 tabular-nums truncate">
              {stats.onlineNodes}/{servers.length} up
            </span>
          </div>
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-full rounded-full bg-[#78a9e2] transition-all duration-500"
              style={{ width: `${Math.min(100, stats.avgCpu ?? 0)}%` }}
            />
          </div>
        </div>

        {/* 2. Memory */}
        <div
          title={`${stats.runningContainers}/${stats.totalContainers} containers running across cluster`}
          className="px-3.5 py-3 sm:px-5 sm:py-4 flex flex-col justify-between gap-2 border-b lg:border-b-0 lg:border-r border-white/[0.07] min-w-0"
        >
          <div className="flex items-center justify-between gap-1 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium truncate">
              <MemoryStick className="w-3.5 h-3.5 text-[#7ac4a5] shrink-0" />
              Memory
            </span>
            <span className="font-mono tabular-nums shrink-0">{formatPercent(stats.memPct)}</span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5 min-w-0">
            <span className="text-xl sm:text-2xl font-semibold tracking-tight ink-1 tabular-nums whitespace-nowrap">
              {stats.memUsed}
              {stats.reportingNodes > 0 && (
                <span className="ml-0.5 text-[11px] sm:text-xs font-normal ink-3">/{stats.memTotal}G</span>
              )}
            </span>
            <span className="text-[11px] sm:text-xs ink-3 tabular-nums shrink-0">
              {stats.runningContainers}/{stats.totalContainers} ct
            </span>
          </div>
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-full rounded-full bg-[#68b897] transition-all duration-500"
              style={{ width: `${Math.min(100, stats.memPct ?? 0)}%` }}
            />
          </div>
        </div>

        {/* 3. Storage */}
        <button
          type="button"
          onClick={() => onNavigateServers()}
          className="px-3.5 py-3 sm:px-5 sm:py-4 flex flex-col justify-between gap-2 text-left border-r border-white/[0.07] hover:bg-white/[0.03] active:bg-white/[0.05] transition cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between w-full gap-1 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium truncate">
              <HardDrive className="w-3.5 h-3.5 text-[#dda171] shrink-0" />
              Storage
            </span>
            <span className="font-mono tabular-nums shrink-0">{formatPercent(stats.diskPct)}</span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5 w-full min-w-0">
            <span className="text-xl sm:text-2xl font-semibold tracking-tight ink-1 tabular-nums whitespace-nowrap">
              {stats.diskUsed}
              <span className="ml-0.5 text-[11px] sm:text-xs font-normal ink-3">
                /{stats.diskTotal}
                <span className="hidden sm:inline"> GB</span>
                <span className="sm:hidden">G</span>
              </span>
            </span>
            <span className="text-[11px] sm:text-xs ink-3 inline-flex items-center gap-0.5 shrink-0">
              Disks <ArrowRight className="w-3 h-3" />
            </span>
          </div>
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-full rounded-full bg-[#cf9260] transition-all duration-500"
              style={{ width: `${Math.min(100, stats.diskPct ?? 0)}%` }}
            />
          </div>
        </button>

        {/* 4. Services */}
        <button
          type="button"
          onClick={() => setServicesDrawerOpen(true)}
          title={`Inspect ${stats.reachableCount}/${stats.totalApps} reachable services`}
          className="px-3.5 py-3 sm:px-5 sm:py-4 flex flex-col justify-between gap-2 text-left hover:bg-white/[0.03] active:bg-white/[0.05] transition cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between w-full gap-1 text-xs ink-3">
            <span className="inline-flex items-center gap-1.5 font-medium truncate">
              <Activity className="w-3.5 h-3.5 text-[#a1a6e3] shrink-0" />
              Services
            </span>
            <span className="font-mono tabular-nums shrink-0">
              {stats.avgLatency !== null ? `${stats.avgLatency}ms` : '—'}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-1.5 w-full min-w-0">
            <span className="text-xl sm:text-2xl font-semibold tracking-tight ink-1 tabular-nums whitespace-nowrap">
              {stats.checkedCount > 0 ? stats.reachableCount : '—'}
              <span className="text-[11px] sm:text-xs font-normal ink-3">/{stats.totalApps}</span>
            </span>
            <span
              className={`text-[11px] sm:text-xs inline-flex items-center gap-0.5 truncate ${
                stats.downCount > 0
                  ? 'text-rose-300'
                  : stats.degradedCount > 0
                    ? 'text-amber-300'
                    : 'ink-3'
              }`}
            >
              <span className="truncate">
                {stats.downCount > 0
                  ? `${stats.downCount} down`
                  : stats.degradedCount > 0
                    ? `${stats.degradedCount} degraded`
                    : 'All healthy'}
              </span>
              <ArrowRight className="w-3 h-3 shrink-0" />
            </span>
          </div>
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-full rounded-full bg-[#9298dc] transition-all duration-500"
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

        {/* Unified Cluster Attention Triage + Tailmesh Link Strip */}
        <div
          aria-label="Cluster attention"
          className="col-span-2 lg:col-span-4 border-t border-white/[0.07] px-3.5 sm:px-5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
            {attentionItems.length > 0 ? (
              <>
                <span className="text-[11px] font-medium uppercase tracking-wider ink-3 mr-0.5 w-full sm:w-auto">
                  Cluster Attention
                </span>
                {attentionItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleAttentionClick(item)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition hover:brightness-110 active:scale-[0.98] cursor-pointer ${
                      item.tone === 'critical' ? 'pill-err' : 'pill-warn'
                    }`}
                  >
                    {renderAttentionIcon(item.kind)}
                    <span>{privacy.redactText(item.label)}</span>
                    <ArrowRight className="w-3 h-3 opacity-75" />
                  </button>
                ))}
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 ink-3">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>
                  All {servers.length} {servers.length === 1 ? 'node' : 'nodes'}, {stats.totalApps}{' '}
                  {stats.totalApps === 1 ? 'service' : 'services'}, and {stats.totalContainers}{' '}
                  {stats.totalContainers === 1 ? 'container' : 'containers'} healthy
                </span>
              </span>
            )}
          </div>

          {stats.meshTotal > 0 && onOpenTailmesh && (
            <button
              type="button"
              onClick={onOpenTailmesh}
              title={`Tailnet peers online (${stats.meshOnline} of ${stats.meshTotal}, including self)`}
              className="inline-flex items-center gap-1.5 self-start lg:self-auto font-mono text-xs ink-2 hover:ink-1 cursor-pointer transition shrink-0 py-0.5"
            >
              <Network className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                Tailnet {stats.meshOnline}/{stats.meshTotal} online
              </span>
              <ArrowRight className="w-3 h-3 ink-3" />
            </button>
          )}
        </div>
      </section>

      <DetailSideCard
        open={servicesDrawerOpen}
        onClose={() => setServicesDrawerOpen(false)}
        title="Service Reachability"
        subtitle={`${stats.reachableCount}/${stats.totalApps} reachable · ${stats.healthyCount} healthy · ${stats.basicCount} basic · ${stats.degradedCount} degraded · ${stats.downCount} down`}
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
          { label: 'Unreachable / Offline', items: stats.downList, dot: 'bg-rose-400' },
          { label: 'Degraded · Telemetry Error', items: stats.degradedList, dot: 'bg-amber-400' },
          { label: 'Healthy · Basic Probe (No API)', items: stats.basicList, dot: 'bg-emerald-400' },
          { label: 'Healthy · Full Telemetry', items: stats.healthyList, dot: 'bg-emerald-400' },
          { label: 'Pending First Check', items: stats.pendingList, dot: 'bg-zinc-500' },
        ]
          .filter((g) => g.items.length > 0)
          .map((group) => (
            <section key={group.label} className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold ink-2">
                <span>{group.label}</span>
                <span className="font-mono ink-3">{group.items.length}</span>
              </div>
              <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
                {group.items.map((app) => {
                  const h = appHealth[app.id];
                  return (
                    <a
                      key={app.id}
                      {...privacy.linkProps(app.url)}
                      title={privacy.enabled ? privacy.redactUrl(app.url) : app.url}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-white/[0.035] transition"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${group.dot}`} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold ink-1">{app.name}</div>
                          <div className="truncate text-xs ink-3">
                            {privacy.redactHostName(app.serverId, app.serverId)} ·{' '}
                            {privacy.redactText(h?.reason || 'Pending check')}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-xs font-mono ink-2">
                        {(h?.probeSource === 'docker-fallback' || h?.probeSource === 'docker') && (
                          <span
                            title={privacy.redactText(h.reason || 'via Docker · HTTP blocked by ACL')}
                            className="surface-chip rounded-full px-1.5 py-0.5 text-[10px] ink-2"
                          >
                            via Docker
                          </span>
                        )}
                        {h?.latencyMs !== undefined && h.reachable && h.probeSource !== 'docker-fallback' && h.probeSource !== 'docker' && (
                          <span>{h.latencyMs}ms</span>
                        )}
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
  hosts?: Record<string, HostTelemetry>;
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  integrations?: IntegrationsConfig;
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
  hosts = {},
  appHealth,
  appInsights,
  integrations,
  onNavigateApps,
}) => {
  const privacy = usePrivacy();
  const [hostFilter, setHostFilter] = useState<string>('all');

  const controlLinks = useMemo(() => {
    const links: Array<{ id: string; label: string; url: string; icon: string; dotClass: string }> = [];
    for (const s of servers) {
      const url = s.externalLinks?.consoleUrl || s.externalLinks?.casaosUrl;
      if (!url) continue;
      const label = s.externalLinks?.consoleLabel || (s.externalLinks?.casaosUrl ? 'CasaOS' : `${s.name} Console`);
      links.push({
        id: `console-${s.id}`,
        label: `${label} · ${privacy.redactHostName(s.id, s.name)}`,
        url,
        icon: s.externalLinks?.consoleIcon || 'layout-grid',
        dotClass: hosts[s.id]?.online ? 'bg-emerald-400' : 'bg-rose-400',
      });
    }
    if (integrations) {
      const globals: Array<{ id: string; label: string; url?: string; icon: string }> = [
        { id: 'beszel', label: 'Beszel', url: integrations.beszelUrl, icon: 'activity' },
        { id: 'dozzle', label: 'Dozzle', url: integrations.dozzleUrl, icon: 'scroll-text' },
        { id: 'uptime-kuma', label: 'Kuma', url: integrations.uptimeKumaUrl, icon: 'heart-pulse' },
        { id: 'portainer', label: 'Portainer', url: integrations.portainerUrl, icon: 'container' },
        { id: 'wud', label: 'WUD', url: integrations.wudUrl, icon: 'refresh-cw' },
        { id: 'ntfy', label: 'ntfy', url: integrations.ntfyUrl, icon: 'bell' },
      ];
      for (const g of globals) {
        if (!g.url) continue;
        const app = apps.find((a) => a.id === g.id || a.url === g.url);
        const h = app ? appHealth[app.id] : undefined;
        const dotClass =
          h?.reachable === true
            ? 'bg-emerald-400'
            : h?.reachable === false
              ? 'bg-rose-400'
              : 'bg-zinc-500';
        links.push({ id: `int-${g.id}`, label: g.label, url: g.url, icon: g.icon, dotClass });
      }
    }
    return links;
  }, [servers, hosts, integrations, apps, appHealth, privacy]);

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
    <section className="@container space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-0.5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold tracking-tight ink-1">
            Key Services
          </h2>
          {activeServerTabs.length > 1 && (
            <div className="surface-chip flex items-center gap-0.5 rounded-full p-0.5 text-xs">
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
          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ink-2 hover:ink-1 hover:bg-white/[0.05] transition cursor-pointer"
        >
          View all {apps.length} <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-1 @md:grid-cols-2 @[48.75rem]:grid-cols-4 gap-3">
        {spotlightApps.map((app) => {
          const accent = ACCENT_STYLES[app.accent] || ACCENT_STYLES.sky;
          const insight = appInsights[app.id];
          const health = appHealth[app.id];
          const status = getServiceHealthPresentation(
            app,
            health,
            insight,
            undefined,
            hosts[app.serverId]?.online,
          );

          return (
            <a
              key={app.id}
              {...privacy.linkProps(app.url)}
              title={`${privacy.redactText(app.description)} · ${status.label}: ${privacy.redactText(status.reason)}${
                health?.latencyMs !== undefined &&
                health.probeSource !== 'docker-fallback' &&
                health.probeSource !== 'docker'
                  ? ` · ${health.latencyMs}ms`
                  : ''
              }`}
              className="liquid-glass group flex flex-col justify-between rounded-2xl p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-white/20"
            >
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${accent.badge}`}>
                    <AppIcon name={app.icon} className="w-4 h-4" />
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate text-[13px] font-semibold ink-1">
                      {privacy.redactText(app.name)}
                    </span>
                    <ExternalLink className="w-3 h-3 ink-3 opacity-0 group-hover:opacity-100 transition shrink-0" />
                  </div>
                </div>

                <span
                  title={`${status.label}: ${privacy.redactText(status.reason)}`}
                  className={`h-2 w-2 shrink-0 rounded-full ${status.dotClass}`}
                />
              </div>

              {insight && insight.status === 'ok' && insight.metrics.length > 0 ? (
                <div className="mt-3.5 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-2.5">
                  {insight.metrics.slice(0, 2).map((m) => (
                    <div key={m.label} className="min-w-0">
                      <span className="block truncate text-[11px] ink-3">{m.label}</span>
                      <span className="block truncate font-mono text-xs font-semibold ink-1 mt-0.5 tabular-nums">
                        {privacy.redactText(m.value)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-3.5 border-t border-white/[0.06] pt-2.5 text-xs ink-2 truncate">
                  {privacy.redactText(status.summary)}
                </div>
              )}
            </a>
          );
        })}
      </div>

      {controlLinks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-xs font-medium ink-3 mr-1">Control Planes</span>
          {controlLinks.map((item) => (
            <a
              key={item.id}
              {...privacy.linkProps(item.url)}
              title={privacy.redactUrl(item.url)}
              className="surface-chip inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium ink-2 hover:ink-1 transition"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${item.dotClass}`} />
              <AppIcon name={item.icon} className="w-3.5 h-3.5 opacity-80" />
              <span>{item.label}</span>
              <ExternalLink className="w-3 h-3 ink-3" />
            </a>
          ))}
        </div>
      )}
    </section>
  );
};
