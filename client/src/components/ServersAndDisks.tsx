import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Battery,
  BatteryCharging,
  Box,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Network,
  Power,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Stethoscope,
  Terminal,
  Thermometer,
} from 'lucide-react';
import { isContainerMappedToApp } from '../../../shared/autoApps';
import type { AppConfig, ContainerInfo, HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { AppIcon } from './AppIcon';
import { DetailSideCard } from './DetailSideCard';
import { HostDetailDrawer } from './HostDetailDrawer';
import { formatGbUsage, formatImageUpdateLabel, formatMemoryMb, normalizeDisplayMountPath } from '../utils/format';
import {
  formatAutoUpdateUtc,
  formatConnectionPathLabel,
  formatRelativeTimestamp,
  getAutoUpdateBadge,
  getMediaStackStates,
} from '../utils/health';
import { hasLiveHostMetrics as hasLiveHostMetricsFor, formatPercent, isHostProbeFailure } from '../utils/hostMetrics';
import { copyToClipboard } from '../utils/clipboard';
import { usePrivacy } from '../utils/privacy';

interface ServersAndDisksProps {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  apps?: AppConfig[];
  selectedHostFilter: string | null;
  activeTab: 'nodes' | 'containers';
  readOnly?: boolean;
  hostFsPrefix?: string;
  dozzleUrl?: string;
  wudUrl?: string;
  onChangeTab: (tab: 'nodes' | 'containers') => void;
  onSelectHostFilter: (hostId: string | null) => void;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onBrowseFiles: (serverId: string, path?: string) => void;
  onCheckUpdates: () => Promise<void>;
  onControlStack?: (serverId: string, stack: string, action: 'stop' | 'start') => Promise<void>;
  onDiagnoseHost?: (serverId: string) => void;
  onViewSecurityFindings?: (serverId: string) => void;
  onShowInTailmesh?: (serverId: string) => void;
}

export const ServersAndDisks: React.FC<ServersAndDisksProps> = ({
  servers,
  hosts,
  containers,
  apps = [],
  selectedHostFilter,
  activeTab,
  readOnly = false,
  hostFsPrefix,
  dozzleUrl,
  wudUrl,
  onChangeTab,
  onSelectHostFilter,
  onOpenLogs,
  onOpenTerminal,
  onBrowseFiles,
  onCheckUpdates,
  onControlStack,
  onDiagnoseHost,
  onViewSecurityFindings,
  onShowInTailmesh,
}) => {
  const privacy = usePrivacy();
  const [query, setQuery] = useState('');
  const [onlyUpgrades, setOnlyUpgrades] = useState(false);
  const [hideAppLinked, setHideAppLinked] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [inspectServerId, setInspectServerId] = useState<string | null>(null);
  const [inspectContainer, setInspectContainer] = useState<ContainerInfo | null>(null);
  const [togglingStackKey, setTogglingStackKey] = useState<string | null>(null);
  const [stackControlError, setStackControlError] = useState<string | null>(null);

  const mediaStackStates = useMemo(
    () =>
      getMediaStackStates(containers).filter(
        (st) => !selectedHostFilter || st.serverId === selectedHostFilter,
      ),
    [containers, selectedHostFilter],
  );

  const handleControlStack = async (serverId: string, stack: string, action: 'stop' | 'start') => {
    if (!onControlStack) return;
    const key = `${serverId}:${stack}`;
    setTogglingStackKey(key);
    setStackControlError(null);
    try {
      await onControlStack(serverId, stack, action);
    } catch (err) {
      setStackControlError(err instanceof Error ? err.message : 'Failed to toggle stack');
    } finally {
      setTogglingStackKey(null);
    }
  };

  const upgradeableContainers = useMemo(
    () =>
      containers.filter(
        (c) =>
          c.imageUpdate?.status === 'update-available' &&
          (!selectedHostFilter || c.serverId === selectedHostFilter),
      ),
    [containers, selectedHostFilter],
  );

  const filteredContainers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return containers.filter((c) => {
      if (selectedHostFilter && c.serverId !== selectedHostFilter) return false;
      if (onlyUpgrades && c.imageUpdate?.status !== 'update-available') return false;
      if (hideAppLinked && isContainerMappedToApp(c, apps)) return false;
      if (
        q &&
        !c.name.toLowerCase().includes(q) &&
        !c.image.toLowerCase().includes(q) &&
        !(c.project || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [containers, apps, selectedHostFilter, onlyUpgrades, hideAppLinked, query]);

  const stackGroups = useMemo(() => {
    const groups = new Map<string, { id: string; stack: string; serverId: string; items: ContainerInfo[] }>();
    for (const c of filteredContainers) {
      const stack = c.project || 'standalone';
      const key = `${c.serverId}:${stack}`;
      const existing = groups.get(key);
      if (existing) {
        existing.items.push(c);
      } else {
        groups.set(key, { id: key, stack, serverId: c.serverId, items: [c] });
      }
    }
    return Array.from(groups.values());
  }, [filteredContainers]);

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    try {
      await onCheckUpdates();
    } finally {
      setCheckingUpdates(false);
    }
  };

  const copyPullCmd = async (c: ContainerInfo) => {
    const cmd = `docker pull ${c.image}`;
    const ok = await copyToClipboard(cmd, { toastLabel: `Copied ${cmd}` });
    if (ok) {
      setCopiedId(c.id);
      setTimeout(() => setCopiedId(null), 1500);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-tabs Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="surface-chip inline-flex items-center gap-1 rounded-2xl p-1">
          <button
            type="button"
            onClick={() => onChangeTab('nodes')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
              activeTab === 'nodes' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            Storage & Disks
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('containers')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
              activeTab === 'containers' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
            }`}
          >
            <Box className="w-3.5 h-3.5" />
            Containers ({containers.length})
            {upgradeableContainers.length > 0 && (
              <span className="pill-warn rounded-full border px-2 py-0.5 font-mono text-[11px] leading-none">
                {upgradeableContainers.length}
              </span>
            )}
          </button>
        </div>

        {selectedHostFilter && (
          <button
            type="button"
            onClick={() => onSelectHostFilter(null)}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
          >
            Host: <span className="font-mono">{selectedHostFilter}</span>
            <span aria-hidden="true" className="ink-3">×</span>
          </button>
        )}
      </div>

      {/* SUB-TAB 1: STORAGE & DISKS */}
      {activeTab === 'nodes' && (
        <section key="nodes" className="@container liquid-glass animate-panel-in rounded-3xl p-4 sm:p-5 space-y-3.5">
          {servers.map((srv) => {
            const telemetry = hosts[srv.id];
            const disks = telemetry?.disks || [];
            const localDisks = disks.filter((d) => !d.isNetworkMount);
            const totalLocalCap = localDisks.reduce((acc, d) => acc + d.totalGb, 0);
            const totalLocalUsed = localDisks.reduce((acc, d) => acc + d.usedGb, 0);
            const storagePercent =
              totalLocalCap > 0 ? Math.round((totalLocalUsed / totalLocalCap) * 100) : telemetry?.diskPercent;
            const smartSummary =
              localDisks.find((d) => d.smartStatus === 'FAILED')?.smartStatus ||
              localDisks.find((d) => d.smartStatus === 'PASSED')?.smartStatus;
            const tailnetUp = Boolean(telemetry?.tailnetOnline);
            const probeUnavailable = isHostProbeFailure(telemetry);
            const hasLiveHostMetrics = hasLiveHostMetricsFor(telemetry);
            const isFiltered = selectedHostFilter === srv.id;

            const cpuBarColor =
              (telemetry?.cpuPercent ?? 0) >= 85
                ? 'bg-rose-400'
                : (telemetry?.cpuPercent ?? 0) >= 65
                  ? 'bg-amber-400'
                  : 'bg-sky-400';

            const memBarColor =
              (telemetry?.memoryPercent ?? 0) >= 88
                ? 'bg-rose-400'
                : (telemetry?.memoryPercent ?? 0) >= 75
                  ? 'bg-amber-400'
                  : 'bg-emerald-400';

            const routeBadge = formatConnectionPathLabel(telemetry?.connectionPath, srv.sshJumpHost);
            const lastSeenRel = !telemetry?.online ? formatRelativeTimestamp(telemetry?.lastSeen) : null;
            const tempTone =
              telemetry?.temperatureC === undefined
                ? 'ink-2'
                : telemetry.temperatureC >= 80
                  ? 'text-rose-400'
                  : telemetry.temperatureC >= 65
                    ? 'text-amber-300'
                    : 'text-emerald-300';

            return (
              <div
                key={srv.id}
                onClick={() => onSelectHostFilter(isFiltered ? null : srv.id)}
                className={`liquid-glass-subtle rounded-2xl p-4 space-y-3 transition cursor-pointer ${
                  isFiltered ? 'ring-1 ring-white/45 border-white/35' : 'hover:border-white/20'
                }`}
              >
                {/* Host Storage & Health Header */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span
                      title={
                        hasLiveHostMetrics
                          ? 'Online'
                          : telemetry?.online && probeUnavailable
                            ? privacy.redactText(telemetry?.error || 'Host probe unavailable')
                            : tailnetUp
                              ? 'Tailnet online · SSH unavailable'
                              : 'Offline'
                      }
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        hasLiveHostMetrics
                          ? 'bg-emerald-400'
                          : telemetry?.online || tailnetUp
                            ? 'bg-amber-400 animate-pulse'
                            : 'bg-rose-400'
                      }`}
                    />
                    <Server className="w-4 h-4 ink-2 shrink-0" />
                    <span className="text-sm font-semibold ink-1">
                      {privacy.redactHostName(srv.id, srv.name)}
                    </span>
                    <span
                      className="surface-chip rounded-lg px-2 py-0.5 font-mono text-[11px] ink-2"
                      title={privacy.redactHostName(srv.id, srv.hostname)}
                    >
                      {privacy.redactIp(srv.tailscaleIp)}
                    </span>
                    <span className="hidden sm:inline text-[11px] ink-3 truncate">
                      {srv.os} · {srv.arch}
                    </span>
                    {routeBadge && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          routeBadge.isFallback ? 'badge-amber' : 'surface-chip ink-3'
                        }`}
                      >
                        {privacy.redactText(routeBadge.label)}
                      </span>
                    )}
                    {lastSeenRel && (
                      <span className="font-mono text-[10.5px] ink-3">
                        seen {lastSeenRel}
                      </span>
                    )}
                    {telemetry?.batteryPercent !== undefined && (
                      <span
                        title={`Battery: ${telemetry.batteryPercent}% (${telemetry.batteryStatus || 'Status'})`}
                        className="pill-ok inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px]"
                      >
                        {telemetry.batteryStatus?.toLowerCase().includes('discharg') ? (
                          <Battery className="w-3 h-3" />
                        ) : (
                          <BatteryCharging className="w-3 h-3" />
                        )}
                        {telemetry.batteryPercent}%{telemetry.batteryStatus ? ` · ${telemetry.batteryStatus}` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {(srv.externalLinks?.consoleUrl || srv.externalLinks?.casaosUrl) && (
                      <a
                        {...privacy.linkProps(
                          srv.externalLinks.consoleUrl || srv.externalLinks.casaosUrl,
                          (e) => e.stopPropagation(),
                        )}
                        className="badge-sky inline-flex min-h-[32px] items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap hover:brightness-110 transition"
                        title={`Open ${
                          srv.externalLinks.consoleLabel || (srv.externalLinks.casaosUrl ? 'CasaOS' : 'Console')
                        } on ${privacy.redactHostName(srv.id, srv.name)}`}
                      >
                        <AppIcon name={srv.externalLinks.consoleIcon || 'layout-grid'} className="w-3 h-3 shrink-0" />
                        {srv.externalLinks.consoleLabel || (srv.externalLinks.casaosUrl ? 'CasaOS' : 'Console')}
                        <ExternalLink className="w-2.5 h-2.5 opacity-75 shrink-0" />
                      </a>
                    )}
                    {onDiagnoseHost && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDiagnoseHost(srv.id);
                        }}
                        className="surface-chip inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ink-1 cursor-pointer whitespace-nowrap"
                        title={`Run diagnostics on ${privacy.redactHostName(srv.id, srv.name)}`}
                      >
                        <Stethoscope className="w-3 h-3 ink-2 shrink-0" /> Doctor
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onBrowseFiles(srv.id);
                      }}
                      className="surface-chip inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ink-1 cursor-pointer whitespace-nowrap"
                      title={`Browse files on ${privacy.redactHostName(srv.id, srv.name)}`}
                    >
                      <FolderOpen className="w-3 h-3 ink-2 shrink-0" /> Files
                    </button>
                    {srv.sshEnabled && !readOnly && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenTerminal(srv);
                        }}
                        className="liquid-pill inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer whitespace-nowrap"
                        title={`SSH into ${privacy.redactHostName(srv.id, srv.name)}`}
                      >
                        <Terminal className="w-3 h-3 ink-2 shrink-0" /> SSH
                      </button>
                    )}
                  </div>
                </div>

                {/* Clean 4-Metric Telemetry Strip (readable sizing; click card for full specs) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="surface-chip rounded-xl px-3 py-2.5 space-y-1">
                    <div className="flex items-center justify-between text-xs ink-3">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Cpu className="w-3.5 h-3.5" /> Compute
                      </span>
                      <span className="font-mono">{srv.specs.cores}C</span>
                    </div>
                    <div className="font-mono text-sm font-semibold ink-1 tabular-nums">
                      {hasLiveHostMetrics && telemetry ? formatPercent(telemetry.cpuPercent) : '—'}
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className={`h-full rounded-full ${cpuBarColor} transition-all duration-500`}
                        style={{
                          width: `${hasLiveHostMetrics && telemetry ? Math.min(100, telemetry.cpuPercent) : 0}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="surface-chip rounded-xl px-3 py-2.5 space-y-1">
                    <div className="flex items-center justify-between text-xs ink-3">
                      <span className="font-medium">Memory</span>
                      <span className="font-mono tabular-nums">
                        {hasLiveHostMetrics && telemetry ? formatPercent(telemetry.memoryPercent) : `${srv.specs.memoryGb}G`}
                      </span>
                    </div>
                    <div className="font-mono text-sm font-semibold ink-1 tabular-nums">
                      {hasLiveHostMetrics && telemetry
                        ? formatGbUsage(telemetry.memoryUsedGb, telemetry.memoryTotalGb)
                        : '—'}
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className={`h-full rounded-full ${memBarColor} transition-all duration-500`}
                        style={{
                          width: `${hasLiveHostMetrics && telemetry ? Math.min(100, telemetry.memoryPercent) : 0}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="surface-chip rounded-xl px-3 py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between text-xs ink-3">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Thermometer className="w-3.5 h-3.5" /> Thermal & Batt
                      </span>
                    </div>
                    <div className={`font-mono text-sm font-semibold tabular-nums ${tempTone}`}>
                      {telemetry?.temperatureC !== undefined ? `${telemetry.temperatureC}°C` : 'Temp n/a'}
                    </div>
                    <div className="truncate font-mono text-xs ink-3">
                      {telemetry?.batteryPercent !== undefined
                        ? `${telemetry.batteryPercent}% ${telemetry.batteryStatus || 'Batt'}`
                        : telemetry?.uptime || 'Mains'}
                    </div>
                  </div>

                  <div className="surface-chip rounded-xl px-3 py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between text-xs ink-3">
                      <span className="font-medium">Storage</span>
                      {smartSummary && (
                        <span
                          className={`font-mono font-medium ${smartSummary === 'FAILED' ? 'text-rose-400' : 'text-emerald-400'}`}
                        >
                          {smartSummary === 'PASSED' ? 'SMART OK' : 'FAIL'}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-sm font-semibold ink-1 tabular-nums">
                      {totalLocalCap > 0
                        ? formatGbUsage(totalLocalUsed, totalLocalCap, ' GB')
                        : telemetry?.diskTotalGb !== undefined
                          ? formatGbUsage(telemetry.diskUsedGb, telemetry.diskTotalGb, ' GB')
                          : `${disks.length} mounts`}
                    </div>
                    <div className="flex items-center justify-between gap-2 font-mono text-xs ink-3">
                      <span className="truncate">
                        {srv.dockerEnabled
                          ? `${telemetry?.containersRunning ?? 0}/${telemetry?.containersTotal ?? 0} ct`
                          : storagePercent !== undefined
                            ? `${storagePercent}% used`
                            : 'Host'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInspectServerId(srv.id);
                        }}
                        className="ink-1 hover:underline cursor-pointer shrink-0 font-sans font-medium"
                      >
                        Details
                      </button>
                    </div>
                  </div>
                </div>

                {telemetry?.error && !telemetry.online && (
                  <p
                    className={`truncate rounded-xl border px-3 py-1.5 text-xs font-mono ${
                      tailnetUp ? 'pill-warn' : 'pill-err'
                    }`}
                    title={privacy.redactText(telemetry.error)}
                  >
                    {tailnetUp ? 'Tailnet active · ' : ''}
                    {privacy.redactText(telemetry.error)}
                  </p>
                )}

                {/* Edge Archive Storage & Host Health Checks Strip */}
                {(telemetry?.android?.storage || (telemetry?.healthChecks && telemetry.healthChecks.length > 0)) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {telemetry?.android?.storage && (
                      <span className="surface-chip rounded-full px-2.5 py-0.5 text-[11px] font-mono ink-2">
                        Archive: {telemetry.android.storage.stagedFilesCount ?? 0} files (
                        {telemetry.android.storage.stagedSizeMb ?? 0} MB)
                        {telemetry.android.storage.daysUntilCleanup !== undefined
                          ? ` · Purge ${telemetry.android.storage.daysUntilCleanup}d`
                          : ''}
                      </span>
                    )}
                    {(telemetry?.healthChecks || []).map((hc) => (
                      <span
                        key={hc.id}
                        title={privacy.redactText(hc.summary)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          hc.status === 'healthy'
                            ? 'pill-ok'
                            : hc.status === 'degraded'
                              ? 'pill-warn'
                              : hc.status === 'offline'
                                ? 'pill-err'
                                : 'surface-chip ink-3'
                        }`}
                      >
                        {hc.name}
                      </span>
                    ))}
                  </div>
                )}

                {/* Disks & Network Mounts Grid */}
                {disks.length === 0 ? (
                  <p className="text-xs ink-3">
                    {telemetry?.online ? 'No mounted block disks reported' : 'Host offline — storage data unavailable'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 @md:grid-cols-2 @[51.25rem]:grid-cols-3 gap-2.5">
                    {disks.map((disk) => {
                      const healthClass =
                        disk.health === 'critical'
                          ? 'pill-err'
                          : disk.health === 'warning'
                            ? 'pill-warn'
                            : 'pill-ok';

                      const barGrad =
                        disk.health === 'critical'
                          ? 'from-rose-600 to-rose-400'
                          : disk.health === 'warning'
                            ? 'from-amber-600 to-amber-400'
                            : 'from-emerald-600 to-emerald-400';

                      return (
                        <div
                          key={`${srv.id}-${disk.mountpoint}`}
                          title={`${privacy.redactText(disk.filesystem)} (${disk.fsType || 'block'})`}
                          className="surface-chip rounded-xl p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {disk.isNetworkMount ? (
                                <Network className="w-3.5 h-3.5 ink-2 shrink-0" />
                              ) : (
                                <HardDrive className="w-3.5 h-3.5 ink-2 shrink-0" />
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onBrowseFiles(srv.id, disk.mountpoint);
                                }}
                                title={`Browse ${privacy.redactPath(normalizeDisplayMountPath(disk.mountpoint, hostFsPrefix))} in Files`}
                                className="truncate font-mono text-xs font-semibold ink-1 hover:underline cursor-pointer text-left"
                              >
                                {privacy.redactPath(normalizeDisplayMountPath(disk.mountpoint, hostFsPrefix))}
                              </button>
                            </div>

                            <span
                              title={`Disk health: ${disk.smartStatus || disk.health}`}
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border ${healthClass}`}
                            >
                              {disk.health === 'healthy' ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <AlertTriangle className="w-3 h-3" />
                              )}
                              {disk.smartStatus === 'PASSED'
                                ? 'SMART OK'
                                : disk.smartStatus === 'FAILED'
                                  ? 'SMART FAIL'
                                  : disk.isNetworkMount
                                    ? 'NFS4'
                                    : disk.health}
                            </span>
                          </div>

                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className={`h-full rounded-full bg-gradient-to-r ${barGrad} transition-all duration-500`}
                              style={{ width: `${Math.min(100, disk.usedPercent)}%` }}
                            />
                          </div>

                          <div className="flex items-center justify-between gap-2 text-xs font-mono ink-3">
                            <span className="truncate">{privacy.redactText(disk.filesystem)}</span>
                            <span className="shrink-0 ink-2">
                              {formatGbUsage(disk.usedGb, disk.totalGb, ' GB')} ({formatPercent(disk.usedPercent)})
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* SUB-TAB 2: CONTAINERS & UPDATES */}
      {activeTab === 'containers' && (
        <section key="containers" className="@container liquid-glass animate-panel-in rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="surface-chip flex flex-nowrap items-center gap-1 rounded-2xl p-1 max-w-full overflow-x-auto scrollbar-none">
                <button
                  type="button"
                  onClick={() => onSelectHostFilter(null)}
                  className={`rounded-xl px-2.5 py-1.5 min-h-[30px] text-xs font-medium cursor-pointer shrink-0 whitespace-nowrap ${
                    selectedHostFilter === null ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                  }`}
                >
                  All
                </button>
                {servers
                  .filter((s) => s.dockerEnabled)
                  .map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onSelectHostFilter(selectedHostFilter === s.id ? null : s.id)}
                      className={`rounded-xl px-2.5 py-1.5 min-h-[30px] text-xs font-medium cursor-pointer shrink-0 whitespace-nowrap ${
                        selectedHostFilter === s.id ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                      }`}
                    >
                      {privacy.redactHostName(s.id, s.name)}
                    </button>
                  ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setOnlyUpgrades((u) => !u)}
                  className={`inline-flex min-h-[32px] items-center gap-1 rounded-full px-3 py-1 text-xs font-medium cursor-pointer transition border shrink-0 whitespace-nowrap ${
                    onlyUpgrades ? 'pill-warn' : 'badge-amber hover:brightness-110'
                  }`}
                >
                  <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
                  Updates ({upgradeableContainers.length})
                </button>
                {apps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHideAppLinked((h) => !h)}
                    title="Hide containers that already have cards in Apps"
                    className={`inline-flex min-h-[32px] items-center gap-1 rounded-full px-3 py-1 text-xs font-medium cursor-pointer transition border shrink-0 whitespace-nowrap ${
                      hideAppLinked
                        ? 'liquid-pill ink-1 border-[var(--surface-border-strong)]'
                        : 'surface-chip ink-2 hover:ink-1'
                    }`}
                  >
                    Infra Only
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full">
              <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter runtimes..."
                  aria-label="Filter containers"
                  className="surface-chip w-full rounded-2xl pl-8 pr-3 py-2 text-xs ink-1 placeholder:text-zinc-500 focus:outline-none focus:border-white/30"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleCheckUpdates()}
                disabled={checkingUpdates}
                title="Check registries / WUD for newer container tags"
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ink-2 ${checkingUpdates ? 'animate-spin' : ''}`} />
                Check
              </button>

              {wudUrl && (
                <a
                  {...privacy.linkProps(wudUrl)}
                  title={privacy.enabled ? privacy.redactUrl(wudUrl) : wudUrl}
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  WUD <ExternalLink className="w-3 h-3" />
                </a>
              )}

              {dozzleUrl && (
                <a
                  {...privacy.linkProps(dozzleUrl)}
                  title={privacy.enabled ? privacy.redactUrl(dozzleUrl) : dozzleUrl}
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  Dozzle <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {/* Media Stack Kill Switch */}
          {onControlStack && mediaStackStates.length > 0 && (
            <div className="surface-chip rounded-2xl border border-white/[0.08] p-3 space-y-2">
              {mediaStackStates.map((st) => {
                const key = `${st.serverId}:${st.stack}`;
                const busy = togglingStackKey === key;
                const action = st.killed ? 'start' : 'stop';
                const hostLabel =
                  servers.find((s) => s.id === st.serverId)?.name || st.serverId;
                return (
                  <div
                    key={`ks-${key}`}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold ink-1">
                        <Power className={`w-3.5 h-3.5 shrink-0 ${st.killed ? 'ink-3' : 'text-emerald-400'}`} />
                        <span>Media Stack Kill Switch</span>
                        <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10.5px] ink-3">
                          {privacy.redactHostName(st.serverId, hostLabel)}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                            st.killed ? 'surface-chip ink-3' : 'pill-ok'
                          }`}
                        >
                          {st.killed
                            ? `Standby · 0/${st.total} running`
                            : `Active · ${st.running}/${st.total} running`}
                        </span>
                      </div>
                      <p className="text-[11px] ink-3">
                        {st.killed
                          ? 'Jellyfin, *arr services, qBittorrent, Seerr, and WARP are stopped (0 CPU/RAM).'
                          : 'Stops Jellyfin, Radarr, Sonarr, Prowlarr, qBittorrent, Seerr & WARP without losing config.'}
                      </p>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {containers
                          .filter((c) => c.serverId === st.serverId && c.project === st.stack)
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map((c) => (
                            <span
                              key={`ks-svc-${c.id}`}
                              className="liquid-glass-subtle inline-flex items-center gap-1 rounded-lg border border-white/[0.06] px-2 py-0.5 font-mono text-[10.5px] ink-2"
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  c.state === 'running' ? 'bg-emerald-400' : 'bg-zinc-500'
                                }`}
                              />
                              {c.name === 'warp' ? 'WARP' : c.name}
                            </span>
                          ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy || readOnly}
                      onClick={() => void handleControlStack(st.serverId, st.stack, action)}
                      title={readOnly ? 'Disabled while READ_ONLY=true' : undefined}
                      className={`inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium cursor-pointer transition disabled:opacity-50 shrink-0 whitespace-nowrap ${
                        st.killed ? 'pill-ok hover:brightness-110' : 'pill-err hover:brightness-110'
                      }`}
                    >
                      {busy ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Power className="w-3.5 h-3.5 shrink-0" />
                      )}
                      {busy
                        ? st.killed
                          ? 'Starting Stack…'
                          : 'Stopping Stack…'
                        : st.killed
                          ? `Start Media Stack (${st.total})`
                          : `Kill Media Stack (${st.total})`}
                    </button>
                  </div>
                );
              })}
              {stackControlError && (
                <p className="text-xs text-rose-300 font-mono">{privacy.redactText(stackControlError)}</p>
              )}
            </div>
          )}

          {/* Weekly Auto-Update Schedule Strip */}
          {(() => {
            const auServers = servers.filter(
              (s) =>
                s.dockerEnabled &&
                hosts[s.id]?.autoUpdate &&
                (!selectedHostFilter || s.id === selectedHostFilter),
            );
            if (auServers.length === 0) return null;
            return (
              <div className="surface-chip rounded-2xl border border-white/[0.08] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold ink-1">
                    <RefreshCw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    Weekly Docker Auto-Update
                  </div>
                  <span className="text-[11px] ink-3">
                    Floating tags auto-pulled · pinned versions skipped
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {auServers.map((s) => {
                    const au = hosts[s.id]!.autoUpdate!;
                    const badge = getAutoUpdateBadge(au);
                    const lastRel = formatRelativeTimestamp(au.lastRunAt);
                    const nextUtc = formatAutoUpdateUtc(au.nextRunAt);
                    return (
                      <div
                        key={`au-${s.id}`}
                        className="liquid-glass-subtle rounded-xl border border-white/[0.06] px-3 py-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-xs font-semibold ink-1 truncate">
                              {privacy.redactHostName(s.id, s.name)}
                            </span>
                            {au.scheduler && (
                              <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-3 shrink-0">
                                {au.scheduler}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${badge.pillClass}`}>
                              {badge.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => setInspectServerId(s.id)}
                              className="surface-chip rounded-full px-2 py-0.5 text-[10.5px] font-medium ink-2 hover:ink-1 cursor-pointer"
                            >
                              Details
                            </button>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono ink-2">
                          <span>{au.schedule}</span>
                          {au.lastRunAt && (
                            <span className="ink-3">
                              Last: {lastRel || formatAutoUpdateUtc(au.lastRunAt)}
                            </span>
                          )}
                          {nextUtc && <span className="ink-3">Next: {nextUtc}</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] ink-3">
                          <span>
                            {au.checkedCount} checked · {au.updatedCount} updated · {au.skippedPinnedCount} pinned
                          </span>
                          {au.updated.length > 0 && (
                            <span className="font-mono ink-2 truncate">
                              ({au.updated.map((u) => u.name).join(', ')})
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Pending Upgrades Strip */}
          {upgradeableContainers.length > 0 && (
            <div className="pill-warn rounded-2xl border p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <ArrowUpCircle className="w-4 h-4" />
                  {upgradeableContainers.length} image update{upgradeableContainers.length === 1 ? '' : 's'} ready
                </div>
                <span className="text-[10.5px] opacity-80">Click badge to copy pull command</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {upgradeableContainers.map((c) => {
                  const upd = c.imageUpdate!;
                  const label = formatImageUpdateLabel(upd, 'tag');
                  return (
                    <button
                      key={`up-${c.id}`}
                      type="button"
                      onClick={() => void copyPullCmd(c)}
                      title={`Copy: docker pull ${privacy.redactText(c.image)}`}
                      className="surface-chip inline-flex max-w-full items-center gap-1.5 overflow-hidden rounded-xl px-2.5 py-1 text-[11px] ink-1 cursor-pointer"
                    >
                      <span className="font-semibold shrink-0">{c.name}</span>
                      <span className="min-w-0 truncate font-mono text-[10.5px] text-amber-300 font-medium">{label}</span>
                      {copiedId === c.id ? (
                        <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-60 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {filteredContainers.length === 0 ? (
            <div className="surface-chip rounded-2xl p-8 text-center text-xs ink-3 space-y-2.5">
              <p>No containers match the current filters.</p>
              {(selectedHostFilter || onlyUpgrades || hideAppLinked || query.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    onSelectHostFilter(null);
                    setOnlyUpgrades(false);
                    setHideAppLinked(false);
                    setQuery('');
                  }}
                  className="liquid-pill rounded-full px-3 py-1 text-xs font-medium cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3 lg:max-h-[calc(100vh-290px)] lg:overflow-y-auto pr-0.5">
              {stackGroups.map((group) => (
                <div key={group.id} className="surface-chip overflow-hidden rounded-2xl border border-white/[0.07]">
                  <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <Box className="w-3.5 h-3.5 ink-3 shrink-0" />
                      <span className="truncate font-mono text-xs font-semibold uppercase tracking-wider ink-2">
                        {group.stack}
                      </span>
                      <span className="surface-chip rounded-md px-2 py-0.5 font-mono text-[11px] ink-3 shrink-0">
                        {privacy.redactHostName(group.serverId, group.serverId)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {group.stack === 'media-stack' && onControlStack && (() => {
                        const runningCount = group.items.filter((i) => i.state === 'running').length;
                        const isStopped = runningCount === 0 && group.items.every((i) => i.state === 'exited');
                        const key = `${group.serverId}:${group.stack}`;
                        const busy = togglingStackKey === key;
                        return (
                          <button
                            type="button"
                            disabled={busy || readOnly}
                            onClick={() => void handleControlStack(group.serverId, group.stack, isStopped ? 'start' : 'stop')}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium cursor-pointer disabled:opacity-50 ${
                              isStopped ? 'pill-ok' : 'pill-err'
                            }`}
                          >
                            <Power className="w-3 h-3" />
                            {busy ? '…' : isStopped ? 'Start' : 'Kill'}
                          </button>
                        );
                      })()}
                      <span className="font-mono text-xs ink-3 shrink-0">
                        {group.items.filter((i) => i.state === 'running').length}/{group.items.length} running
                      </span>
                    </div>
                  </div>

                  <div className="divide-y divide-white/[0.06]">
                    {group.items.map((c) => {
                      const running = c.state === 'running';
                      const upd = c.imageUpdate;
                      const mappedApp = isContainerMappedToApp(c, apps);

                      return (
                        <div
                          key={c.id}
                          onClick={() => setInspectContainer(c)}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3.5 py-2.5 hover:bg-white/[0.03] transition cursor-pointer"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  running ? 'bg-emerald-400' : 'bg-rose-400'
                                }`}
                              />
                              <span className="truncate text-sm font-semibold ink-1">{c.name}</span>
                              {mappedApp && (
                                <span
                                  className="surface-chip rounded-full px-2 py-0.5 text-[11px] font-mono ink-2"
                                  title="Managed web app card is in Apps"
                                >
                                  app
                                </span>
                              )}
                              {upd?.status === 'update-available' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void copyPullCmd(c);
                                  }}
                                  title={`Copy: docker pull ${privacy.redactText(c.image)}`}
                                  className="pill-warn inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border cursor-pointer shrink-0"
                                >
                                  <ArrowUpCircle className="w-3 h-3" />
                                  {copiedId === c.id ? 'copied pull' : 'update'}
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 font-mono text-xs ink-3 pl-4">
                              <span className="truncate max-w-[260px] sm:max-w-sm">
                                {privacy.redactText(c.image)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-3 pl-4 sm:pl-0 shrink-0">
                            <div className="flex items-center gap-2.5 font-mono text-xs ink-2 w-44 sm:w-48">
                              <div className="flex items-center gap-1.5 flex-1">
                                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full bg-zinc-300 transition-all duration-500"
                                    style={{ width: `${Math.min(100, c.cpuPercent ?? 0)}%` }}
                                  />
                                </div>
                                <span className="tabular-nums w-10 text-right">{formatPercent(c.cpuPercent)}</span>
                              </div>
                              <span className="tabular-nums ink-3 shrink-0 w-16 text-right">
                                {formatMemoryMb(c.memoryUsedMb)}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenLogs(c.serverId, c.name);
                              }}
                              title="Stream container logs"
                              className="surface-chip inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
                            >
                              <ScrollText className="w-3.5 h-3.5" />
                              Logs
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {/* Host Health Side Card */}
      {(() => {
        const srv = inspectServerId ? servers.find((s) => s.id === inspectServerId) : undefined;
        return (
          <HostDetailDrawer
            open={Boolean(srv)}
            server={srv}
            telemetry={srv ? hosts[srv.id] : undefined}
            readOnly={readOnly}
            hostFsPrefix={hostFsPrefix}
            onClose={() => setInspectServerId(null)}
            onOpenTerminal={onOpenTerminal}
            onBrowseFiles={(s) => onBrowseFiles(s.id)}
            onDiagnoseHost={onDiagnoseHost}
            onViewSecurityFindings={onViewSecurityFindings}
            onShowInTailmesh={onShowInTailmesh}
          />
        );
      })()}

      {/* Container Runtime Side Card */}
      <DetailSideCard
        open={Boolean(inspectContainer)}
        onClose={() => setInspectContainer(null)}
        title={inspectContainer?.name || ''}
        subtitle={
          inspectContainer
            ? `${privacy.redactHostName(inspectContainer.serverId, inspectContainer.serverId)} · ${
                inspectContainer.project || 'standalone'
              }`
            : ''
        }
        footer={
          inspectContainer && (
            <>
              <button
                type="button"
                onClick={() => {
                  onOpenLogs(inspectContainer.serverId, inspectContainer.name);
                  setInspectContainer(null);
                }}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
              >
                <ScrollText className="w-3.5 h-3.5" /> Stream Logs
              </button>
              <button
                type="button"
                onClick={() => void copyPullCmd(inspectContainer)}
                className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
              >
                {copiedId === inspectContainer.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied Pull
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" /> Copy Pull Command
                  </>
                )}
              </button>
            </>
          )
        }
      >
        {inspectContainer && (
          <div className="space-y-3 text-xs">
            <div className="surface-chip rounded-xl p-3.5 space-y-2">
              <div className="flex justify-between gap-2">
                <span className="ink-3">State</span>
                <span className="font-mono ink-1">{inspectContainer.status}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="ink-3">CPU / RAM</span>
                <span className="font-mono ink-1">
                  {formatPercent(inspectContainer.cpuPercent)} · {formatMemoryMb(inspectContainer.memoryUsedMb)}
                </span>
              </div>
              <div className="space-y-1 pt-1 border-t border-white/[0.07]">
                <span className="ink-3 block">Image</span>
                <p className="break-all font-mono ink-1">{privacy.redactText(inspectContainer.image)}</p>
              </div>
            </div>

            {inspectContainer.ports.length > 0 && (
              <div className="surface-chip rounded-xl p-3.5 space-y-1.5">
                <span className="text-[11px] uppercase tracking-wider ink-3 block">Ports</span>
                <div className="flex flex-wrap gap-1.5">
                  {inspectContainer.ports.map((p) => (
                    <span key={p} className="surface-chip rounded-md px-2 py-0.5 font-mono ink-1">
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {inspectContainer.mounts.length > 0 && (
              <div className="surface-chip rounded-xl p-3.5 space-y-1.5">
                <span className="text-[11px] uppercase tracking-wider ink-3 block">Volume Mounts</span>
                <div className="space-y-1 font-mono text-[11px] ink-2">
                  {inspectContainer.mounts.slice(0, 8).map((m) => (
                    <p key={m} className="truncate">{privacy.redactText(m)}</p>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </DetailSideCard>
    </div>
  );
};
