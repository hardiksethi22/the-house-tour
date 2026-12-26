import React from 'react';
import { ArrowUpRight, FolderOpen, Network, ShieldCheck, Stethoscope, Terminal } from 'lucide-react';
import type { HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { DetailSideCard } from './DetailSideCard';
import { formatGb, formatGbUsage, normalizeDisplayMountPath } from '../utils/format';
import {
  formatAutoUpdateUtc,
  formatConnectionPathLabel,
  formatRelativeTimestamp,
  getAutoUpdateBadge,
} from '../utils/health';
import { hasLiveHostMetrics as hasLiveHostMetricsFor, formatPercent, isHostProbeFailure } from '../utils/hostMetrics';
import { usePrivacy } from '../utils/privacy';

export interface HostDetailDrawerProps {
  open: boolean;
  server: SanitizedServerConfig | null | undefined;
  telemetry?: HostTelemetry;
  readOnly?: boolean;
  hostFsPrefix?: string;
  onClose: () => void;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onBrowseFiles: (server: SanitizedServerConfig) => void;
  onInspectDisks?: (serverId: string) => void;
  onDiagnoseHost?: (serverId: string) => void;
  onViewSecurityFindings?: (serverId: string) => void;
  onShowInTailmesh?: (serverId: string) => void;
}

/**
 * Shared slide-over inspector for host telemetry, mesh address, errors, and mounted disks.
 */
export const HostDetailDrawer: React.FC<HostDetailDrawerProps> = ({
  open,
  server,
  telemetry,
  readOnly = false,
  hostFsPrefix,
  onClose,
  onOpenTerminal,
  onBrowseFiles,
  onInspectDisks,
  onDiagnoseHost,
  onViewSecurityFindings,
  onShowInTailmesh,
}) => {
  const privacy = usePrivacy();

  if (!server) {
    return (
      <DetailSideCard open={false} onClose={onClose} title="">
        {null}
      </DetailSideCard>
    );
  }

  const online = telemetry?.online ?? false;
  const tailnetUp = Boolean(telemetry?.tailnetOnline);
  const probeUnavailable = isHostProbeFailure(telemetry);
  const hasLiveHostMetrics = hasLiveHostMetricsFor(telemetry);
  const displayName = privacy.redactHostName(server.id, server.name);
  const displayIp = privacy.redactIp(server.tailscaleIp);
  const disks = telemetry?.disks || [];
  const routeBadge = formatConnectionPathLabel(telemetry?.connectionPath, server.sshJumpHost);
  const lastSeenRel = formatRelativeTimestamp(telemetry?.lastSeen);
  const edge = telemetry?.android;
  const healthChecks = telemetry?.healthChecks || [];

  const statusLabel =
    online && !probeUnavailable
      ? 'Online'
      : online || tailnetUp
        ? 'Tailnet Up'
        : 'Offline';

  const statusDotClass =
    online && !probeUnavailable
      ? 'bg-emerald-400'
      : online || tailnetUp
        ? 'bg-amber-400'
        : 'bg-rose-400';

  return (
    <DetailSideCard
      open={open}
      onClose={onClose}
      title={displayName}
      subtitle={`${server.role} · ${server.os} (${server.arch})`}
      footer={
        <>
          {!readOnly && server.sshEnabled && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenTerminal(server);
              }}
              className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5" /> Open SSH
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              onBrowseFiles(server);
            }}
            className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" /> Browse Files
          </button>
          {onInspectDisks && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onInspectDisks(server.id);
              }}
              className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
            >
              Disks & Stack <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
          {onViewSecurityFindings && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onViewSecurityFindings(server.id);
              }}
              className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> Security Findings
            </button>
          )}
          {onShowInTailmesh && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onShowInTailmesh(server.id);
              }}
              className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
            >
              <Network className="w-3.5 h-3.5" /> Show in Tailmesh
            </button>
          )}
          {onDiagnoseHost && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onDiagnoseHost(server.id);
              }}
              className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
            >
              <Stethoscope className="w-3.5 h-3.5" /> Diagnose
            </button>
          )}
        </>
      }
    >
      <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <span className="ink-3">Status & Uptime</span>
          <span className="inline-flex items-center gap-1.5 font-mono font-medium ink-1 text-right">
            <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`} />
            {statusLabel} · {telemetry?.uptime || server.os}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <span className="ink-3">CPU & Load</span>
          <span className="font-mono font-medium ink-1 text-right tabular-nums">
            {hasLiveHostMetrics && telemetry ? formatPercent(telemetry.cpuPercent) : '—'} · {server.specs.cores} cores
            {telemetry?.loadAvg ? ` (${telemetry.loadAvg.map((v) => v.toFixed(2)).join(' ')})` : ''}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <span className="ink-3">Memory & Swap</span>
          <span className="font-mono font-medium ink-1 text-right tabular-nums">
            {hasLiveHostMetrics && telemetry
              ? `${formatGb(telemetry.memoryUsedGb)} / ${formatGb(telemetry.memoryTotalGb)} GiB`
              : `${server.specs.memoryGb} GiB`}
            {telemetry?.swapTotalGb ? ` · Swap ${formatGbUsage(telemetry.swapUsedGb ?? 0, telemetry.swapTotalGb)}` : ''}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <span className="ink-3">Thermal & Power</span>
          <span className="font-mono font-medium ink-1 text-right tabular-nums">
            {telemetry?.temperatureC !== undefined ? `${telemetry.temperatureC}°C` : 'n/a'}
            {telemetry?.batteryPercent !== undefined
              ? ` · ${telemetry.batteryPercent}% (${telemetry.batteryStatus || 'Batt'})`
              : server.metricsMode === 'ssh-termux'
                ? ' · Battery n/a'
                : ' · AC'}
            {(telemetry?.batteryVoltageMv ?? edge?.batteryVoltageMv)
              ? ` · ${((telemetry?.batteryVoltageMv ?? edge?.batteryVoltageMv ?? 0) / 1000).toFixed(2)}V`
              : ''}
          </span>
        </div>
        {(telemetry?.batteryHealthPercent !== undefined ||
          telemetry?.batteryHealthLabel ||
          edge?.batteryHealth ||
          (telemetry?.batteryCycles !== undefined && telemetry.batteryCycles > 0)) && (
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Battery Health</span>
            <span
              className={`font-mono font-medium text-right tabular-nums ${
                (telemetry?.batteryHealthPercent !== undefined && telemetry.batteryHealthPercent < 50) ||
                /dead|failure|overheat/i.test(telemetry?.batteryHealthLabel || edge?.batteryHealth || '')
                  ? 'text-rose-400'
                  : telemetry?.batteryHealthPercent !== undefined && telemetry.batteryHealthPercent < 70
                    ? 'text-amber-400'
                    : 'ink-1'
              }`}
            >
              {[
                telemetry?.batteryHealthPercent !== undefined ? `${telemetry.batteryHealthPercent}%` : null,
                telemetry?.batteryHealthLabel || edge?.batteryHealth || null,
                telemetry?.batteryCycles !== undefined && telemetry.batteryCycles > 0
                  ? `${telemetry.batteryCycles} cycles`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        )}
        {routeBadge && (
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Transport & Seen</span>
            <span className="font-mono font-medium ink-1 text-right tabular-nums">
              {privacy.redactText(routeBadge.label)}
              {lastSeenRel ? ` · ${lastSeenRel}` : ''}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <span className="ink-3">Tailscale Mesh</span>
          <span className="font-mono font-medium ink-1 text-right tabular-nums">
            {displayIp}
            {telemetry?.tailnetEndpoint ? ` · ${privacy.redactText(telemetry.tailnetEndpoint)}` : ''}
          </span>
        </div>
        {(server.dockerEnabled || (telemetry?.containersTotal ?? 0) > 0) && (
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Containers</span>
            <span className="font-mono font-medium ink-1 text-right tabular-nums">
              {telemetry?.containersRunning ?? 0}/{telemetry?.containersTotal ?? 0} running
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <span className="ink-3">Processor</span>
          <span className="font-mono ink-2 text-right truncate max-w-[230px]" title={server.specs.cpuModel}>
            {server.specs.cpuModel}
          </span>
        </div>
      </div>

      {telemetry?.error && (!online || probeUnavailable) && (
        <div
          className={`rounded-xl border p-3 text-xs font-mono break-words ${
            tailnetUp || online ? 'pill-warn' : 'pill-err'
          }`}
        >
          {privacy.redactText(telemetry.error)}
        </div>
      )}

      {edge && (
        <section className="space-y-2">
          <h3 className="text-xs font-medium ink-3 px-0.5">
            Edge Node Health & Rolling Storage
          </h3>
          <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
            <div className="flex flex-wrap items-center gap-1.5 px-4 py-2.5">
              {edge.syncthingRunning !== undefined && (
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${edge.syncthingRunning ? 'pill-ok' : 'pill-err'}`}>
                  Syncthing {edge.syncthingRunning ? 'Active' : 'Stopped'}
                </span>
              )}
              {edge.beszelAgentRunning !== undefined && (
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${edge.beszelAgentRunning ? 'pill-ok' : 'pill-err'}`}>
                  Beszel {edge.beszelAgentRunning ? 'Active' : 'Stopped'}
                </span>
              )}
              {edge.wakeLockActive !== undefined && (
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${edge.wakeLockActive ? 'pill-ok' : 'pill-warn'}`}>
                  Wake-Lock {edge.wakeLockActive ? 'Held' : 'Inactive'}
                </span>
              )}
              {edge.rootGranted !== undefined && (
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${edge.rootGranted ? 'pill-ok' : 'pill-warn'}`}>
                  Root {edge.rootGranted ? 'Magisk' : 'Limited'}
                </span>
              )}
            </div>
            {edge.storage && (
              <>
                <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <span className="ink-3">30d Archive Staging</span>
                  <span className="font-mono font-medium ink-1 tabular-nums">
                    {edge.storage.stagedFilesCount ?? 0} files · {edge.storage.stagedSizeMb ?? 0} MB
                  </span>
                </div>
                {edge.storage.oldestFile && (
                  <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <span className="ink-3">Oldest Staged File</span>
                    <span className="font-mono ink-2 truncate max-w-[230px]">
                      {privacy.redactText(edge.storage.oldestFile)}
                    </span>
                  </div>
                )}
                {(edge.storage.daysUntilCleanup !== undefined || edge.storage.nextCleanupIn) && (
                  <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <span className="ink-3">Retention Schedule</span>
                    <span className="font-mono ink-1 tabular-nums">
                      {edge.storage.daysUntilCleanup !== undefined
                        ? `${edge.storage.daysUntilCleanup}d remaining`
                        : ''}
                      {edge.storage.nextCleanupIn ? ` · Next: ${edge.storage.nextCleanupIn}` : ''}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}

      {telemetry?.autoUpdate && (() => {
        const au = telemetry.autoUpdate;
        const badge = getAutoUpdateBadge(au);
        const lastRel = formatRelativeTimestamp(au.lastRunAt);
        const nextUtc = formatAutoUpdateUtc(au.nextRunAt);
        return (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <h3 className="text-xs font-medium ink-3">Weekly Docker Auto-Update</h3>
              <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${badge.pillClass}`}>
                {badge.label}
              </span>
            </div>
            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden text-xs">
              <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                <span className="ink-3">Schedule</span>
                <span className="font-mono ink-1 text-right">
                  {au.schedule}
                  {au.scheduler ? ` (${au.scheduler})` : ''}
                </span>
              </div>
              {nextUtc && (
                <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <span className="ink-3">Next Run</span>
                  <span className="font-mono ink-1 tabular-nums">{nextUtc}</span>
                </div>
              )}
              {au.lastRunAt && (
                <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <span className="ink-3">Last Run</span>
                  <span className="font-mono ink-1 tabular-nums">
                    {lastRel || formatAutoUpdateUtc(au.lastRunAt)}
                    {au.durationSec !== undefined ? ` · ${au.durationSec}s` : ''}
                  </span>
                </div>
              )}
              <div className="px-4 py-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                  <span className="surface-chip rounded-lg px-2 py-0.5 ink-1">{au.checkedCount} checked</span>
                  <span className="surface-chip rounded-lg px-2 py-0.5 ink-1">{au.updatedCount} updated</span>
                  <span className="surface-chip rounded-lg px-2 py-0.5 ink-2">{au.skippedPinnedCount} pinned</span>
                  {(au.skippedStoppedCount ?? 0) > 0 && (
                    <span className="surface-chip rounded-lg px-2 py-0.5 ink-2">
                      {au.skippedStoppedCount} stopped
                    </span>
                  )}
                  {au.errorCount > 0 && (
                    <span className="pill-err rounded-lg border px-2 py-0.5">{au.errorCount} errors</span>
                  )}
                  {au.prunedSpace && (
                    <span className="surface-chip rounded-lg px-2 py-0.5 ink-3">Pruned {au.prunedSpace}</span>
                  )}
                </div>
                {au.updated.length > 0 && (
                  <p className="text-[11px] ink-2">
                    Updated: <span className="font-mono ink-1">{au.updated.map((u) => u.name).join(', ')}</span>
                  </p>
                )}
                {au.skippedStopped && au.skippedStopped.length > 0 && (
                  <p className="text-[11px] ink-3">
                    Stopped skipped:{' '}
                    <span className="font-mono">{privacy.redactText(au.skippedStopped.join(', '))}</span>
                  </p>
                )}
                {au.pinned.length > 0 && (
                  <p className="text-[11px] ink-3">
                    Pinned skipped:{' '}
                    <span className="font-mono">{privacy.redactText(au.pinned.map((p) => p.name).join(', '))}</span>
                  </p>
                )}
                {au.errors.map((err, i) => (
                  <p key={`${err.name}-${i}`} className="text-[11px] text-rose-300 font-mono break-all">
                    {err.name}: {privacy.redactText(err.error)}
                  </p>
                ))}
              </div>
              {au.recentRuns && au.recentRuns.length > 0 && (
                <div className="px-4 py-2.5 space-y-1.5">
                  <span className="text-[11px] ink-3 block">Recent Runs</span>
                  <div className="space-y-1">
                    {au.recentRuns.slice(0, 4).map((run, idx) => (
                      <div key={`${run.runAt}-${idx}`} className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <span className="ink-2 truncate">
                          {formatAutoUpdateUtc(run.runAt) || run.runAt}
                          {run.updatedNames.length > 0 ? ` · ${run.updatedNames.join(', ')}` : ''}
                        </span>
                        <span className="ink-3 shrink-0">
                          {run.status}
                          {run.durationSec !== undefined ? ` · ${run.durationSec}s` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        );
      })()}

      {healthChecks.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-medium ink-3 px-0.5">
            Host Health Checks ({healthChecks.length})
          </h3>
          <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden text-xs">
            {healthChecks.map((hc) => (
              <div key={hc.id} className="px-4 py-2.5 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold ink-1 truncate">{hc.name}</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${
                      hc.status === 'healthy'
                        ? 'pill-ok'
                        : hc.status === 'degraded'
                          ? 'pill-warn'
                          : hc.status === 'offline'
                            ? 'pill-err'
                            : 'surface-chip ink-3'
                    }`}
                  >
                    {hc.status}
                  </span>
                </div>
                <p className="ink-2 font-mono text-[11px]">{privacy.redactText(hc.summary)}</p>
                {hc.detail && <p className="ink-3 text-[11px]">{privacy.redactText(hc.detail)}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      {disks.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-medium ink-3 px-0.5">
            Mounted Storage ({disks.length})
          </h3>
          <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
            {disks.map((d) => {
              const displayMount = privacy.redactPath(
                normalizeDisplayMountPath(d.mountpoint, hostFsPrefix),
              );
              return (
                <div key={d.mountpoint} className="px-4 py-2.5 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold ink-1 truncate">{displayMount}</span>
                    <span className="font-mono ink-2 tabular-nums shrink-0">
                      {formatGbUsage(d.usedGb, d.totalGb, ' GB')} ({formatPercent(d.usedPercent)})
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 ink-3">
                    <span className="truncate font-mono">{privacy.redactText(d.filesystem)}</span>
                    <span
                      className={`shrink-0 font-mono ${
                        d.health === 'critical'
                          ? 'text-rose-400 font-medium'
                          : d.health === 'warning'
                            ? 'text-amber-400 font-medium'
                            : ''
                      }`}
                    >
                      {[
                        d.smartStatus || (d.isNetworkMount ? 'NFS' : d.health),
                        d.smartTempC !== undefined ? `${d.smartTempC}°C` : null,
                        d.smartPowerOnHours !== undefined ? `${d.smartPowerOnHours.toLocaleString()}h` : null,
                        d.smartReallocatedSectors !== undefined && d.smartReallocatedSectors > 0
                          ? `${d.smartReallocatedSectors} realloc`
                          : null,
                        d.smartPendingSectors !== undefined && d.smartPendingSectors > 0
                          ? `${d.smartPendingSectors} pending`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </DetailSideCard>
  );
};
