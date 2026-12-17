import React, { useId, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  FolderOpen,
  Terminal,
} from 'lucide-react';
import type { HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { AnimeMascot } from './AnimeMascots';
import { ACCENT_STYLES, AppIcon } from './AppIcon';
import { HostDetailDrawer } from './HostDetailDrawer';
import { copyToClipboard } from '../utils/clipboard';
import { formatConnectionPathLabel, formatRelativeTimestamp } from '../utils/health';
import { hasLiveHostMetrics as hasLiveHostMetricsFor, isHostProbeFailure } from '../utils/hostMetrics';
import { formatGbUsage } from '../utils/format';
import { usePrivacy } from '../utils/privacy';

interface ServerCardProps {
  server: SanitizedServerConfig;
  telemetry?: HostTelemetry;
  cpuHistory: number[];
  showMascots: boolean;
  compact?: boolean;
  readOnly?: boolean;
  hostFsPrefix?: string;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onBrowseFiles: (server: SanitizedServerConfig) => void;
  onInspectDisks: (serverId: string) => void;
  onDiagnoseHost?: (serverId: string) => void;
  onViewSecurityFindings?: (serverId: string) => void;
  onShowInTailmesh?: (serverId: string) => void;
}

const RadialGauge: React.FC<{
  label: string;
  percent: number | null;
  stroke: string;
  sublabel: string;
  size?: number;
}> = ({ label, percent, stroke, sublabel, size = 52 }) => {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const r = (size - 8) / 2;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ - (clamped / 100) * circ;

  return (
    <div className="flex flex-col items-center justify-center py-1">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--ring-track, rgba(255,255,255,0.08))"
            strokeWidth="4"
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 700ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        </svg>
        <span className="absolute font-mono text-xs font-semibold ink-1 tabular-nums">
          {percent === null ? '—' : `${Math.round(clamped)}%`}
        </span>
      </div>
      <span className="mt-1.5 text-[11px] font-medium ink-2">{label}</span>
      <span className="text-[11px] font-mono ink-3 truncate max-w-full tabular-nums">{sublabel}</span>
    </div>
  );
};

function buildSmoothPath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const curr = coords[i];
    const next = coords[i + 1];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}, ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  const last = coords[coords.length - 1];
  d += ` T ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

const AreaSparkline: React.FC<{ values: number[]; stroke: string }> = ({ values, stroke }) => {
  const gradId = useId();
  if (values.length === 0) return <div className="h-6 w-full" aria-hidden="true" />;
  // A single sample draws a level line at that value instead of a misleading 0% baseline.
  const pts = values.length >= 2 ? values : [values[0], values[0]];
  const w = 240;
  const h = 26;
  const coords = pts.map((v, i) => ({
    x: (i / Math.max(1, pts.length - 1)) * w,
    y: h - (Math.max(0, Math.min(100, v)) / 100) * (h - 5) - 2.5,
  }));
  const linePath = buildSmoothPath(coords);
  const areaPath = `${linePath} L ${w} ${h} L 0 ${h} Z`;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="h-6 w-full overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const ServerCard: React.FC<ServerCardProps> = ({
  server,
  telemetry,
  cpuHistory,
  showMascots,
  compact = false,
  readOnly = false,
  hostFsPrefix,
  onOpenTerminal,
  onBrowseFiles,
  onInspectDisks,
  onDiagnoseHost,
  onViewSecurityFindings,
  onShowInTailmesh,
}) => {
  const privacy = usePrivacy();
  const [copied, setCopied] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const accent = ACCENT_STYLES[server.accent] || ACCENT_STYLES.sky;
  const online = telemetry?.online ?? false;
  const tailnetUp = Boolean(telemetry?.tailnetOnline);
  const probeUnavailable = isHostProbeFailure(telemetry);
  const hasLiveHostMetrics = hasLiveHostMetricsFor(telemetry);
  const worstDisk = telemetry?.disks?.find((d) => d.health !== 'healthy') || telemetry?.disks?.[0];
  const routeBadge = formatConnectionPathLabel(telemetry?.connectionPath, server.sshJumpHost);
  const lastSeenRel = !online ? formatRelativeTimestamp(telemetry?.lastSeen) : null;
  const edgeStorage = telemetry?.android?.storage;
  const healthChecks = telemetry?.healthChecks || [];
  const unhealthyChecks = healthChecks.filter((c) => c.status === 'degraded' || c.status === 'offline');
  const displayName = privacy.redactHostName(server.id, server.name);
  const displayIp = privacy.redactIp(server.tailscaleIp);

  const copyIp = async () => {
    const ok = await copyToClipboard(displayIp, { toastLabel: `Copied ${displayIp}` });
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };

  const ramSublabel =
    hasLiveHostMetrics && telemetry
      ? formatGbUsage(telemetry.memoryUsedGb, telemetry.memoryTotalGb)
      : `${server.specs.memoryGb}G`;

  const diskSublabel =
    telemetry?.diskTotalGb !== undefined
      ? formatGbUsage(telemetry.diskUsedGb, telemetry.diskTotalGb)
      : `${server.specs.diskGb ?? '—'}G`;

  const metaItems: Array<{ text: string; toneClass?: string }> = [
    {
      text: server.dockerEnabled
        ? `${telemetry?.containersRunning ?? 0}/${telemetry?.containersTotal ?? 0} containers`
        : 'bare host',
    },
  ];
  if (telemetry?.temperatureC !== undefined) {
    metaItems.push({
      text: `${telemetry.temperatureC}°C`,
      toneClass:
        telemetry.temperatureC >= 42 && (server.platform === 'android' || server.platform === 'edge-android' || server.metricsMode === 'ssh-termux')
          ? 'text-rose-400 font-medium'
          : telemetry.temperatureC >= 38 && (server.platform === 'android' || server.platform === 'edge-android' || server.metricsMode === 'ssh-termux')
            ? 'text-amber-400 font-medium'
            : undefined,
    });
  }
  if (telemetry?.batteryPercent !== undefined) {
    const statusShort = telemetry.batteryStatus ? ` ${telemetry.batteryStatus}` : '';
    metaItems.push({ text: `${telemetry.batteryPercent}%${statusShort}` });
  }
  if (telemetry?.android?.syncthingRunning !== undefined) {
    metaItems.push({
      text: telemetry.android.syncthingRunning ? 'Sync ON' : 'Sync OFF',
      toneClass: telemetry.android.syncthingRunning ? 'text-emerald-400' : 'text-rose-400',
    });
  }
  if (healthChecks.length > 0) {
    metaItems.push({
      text:
        unhealthyChecks.length === 0
          ? `${healthChecks.length}/${healthChecks.length} checks`
          : `${unhealthyChecks.length} check warn`,
      toneClass: unhealthyChecks.length > 0 ? 'text-amber-400 font-medium' : 'text-emerald-400',
    });
  }
  if (worstDisk && worstDisk.health !== 'healthy') {
    metaItems.push({
      text: `${worstDisk.usedPercent}% disk`,
      toneClass: worstDisk.health === 'critical' ? 'text-rose-400 font-medium' : 'text-amber-400 font-medium',
    });
  }

  return (
    <>
      <article
        onClick={() => setDetailsOpen(true)}
        className={`liquid-glass card-interactive rounded-2xl ${
          compact ? 'p-4' : 'p-4 sm:p-5'
        } flex flex-col justify-between cursor-pointer`}
      >
        <div>
          {/* Clean Header */}
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-center gap-3 min-w-0">
              {showMascots && (
                <div className="shrink-0 rounded-xl bg-white/[0.04] border border-white/[0.06] p-1">
                  <AnimeMascot kind={server.mascot} online={online} className={compact ? 'w-7 h-7' : 'w-8 h-8'} />
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    title={
                      online && !probeUnavailable
                        ? telemetry?.source === 'demo'
                          ? 'Demo mode'
                          : 'Online'
                        : online && probeUnavailable
                          ? privacy.redactText(telemetry?.error || 'Host probe unavailable')
                          : tailnetUp
                            ? `Tailnet active${telemetry?.tailnetEndpoint ? ` (${privacy.redactText(telemetry.tailnetEndpoint)})` : ''} · SSH unavailable`
                            : 'Offline'
                    }
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      online && !probeUnavailable
                        ? 'bg-emerald-400'
                        : online || tailnetUp
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-rose-400'
                    }`}
                  />
                  <h2 className="truncate text-[15px] font-semibold tracking-tight ink-1">
                    {displayName}
                  </h2>
                  {routeBadge && (
                    <span
                      title={`Connection route: ${privacy.redactText(routeBadge.label)}`}
                      className={`hidden sm:inline-flex rounded-full border px-1.5 py-0 text-[10px] font-medium shrink-0 ${
                        routeBadge.isFallback ? 'badge-amber' : 'surface-chip ink-3'
                      }`}
                    >
                      {privacy.redactText(routeBadge.label)}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-xs ink-3">
                  {!online && tailnetUp
                    ? `Tailnet ${telemetry?.tailnetEndpoint ? privacy.redactText(telemetry.tailnetEndpoint).toLowerCase() : 'active'}${lastSeenRel ? ` · seen ${lastSeenRel}` : ''}`
                    : !online && lastSeenRel
                      ? `Offline · last seen ${lastSeenRel}`
                      : `${telemetry?.uptime || server.os} · ${server.role}`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void copyIp();
              }}
              title="Copy Tailscale IP"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 font-mono text-[11px] ink-3 hover:bg-white/[0.06] hover:ink-1 transition cursor-pointer shrink-0"
            >
              <span>{displayIp}</span>
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3 opacity-55" />}
            </button>
          </div>

          {/* Open Radial Activity Rings (zero inner wrapper boxes) */}
          <div className={`grid grid-cols-3 gap-2 ${compact ? 'mt-3.5' : 'mt-5'}`}>
            <RadialGauge
              label="CPU"
              percent={hasLiveHostMetrics && telemetry ? telemetry.cpuPercent : null}
              stroke={accent.stroke}
              sublabel={`${server.specs.cores}c`}
              size={compact ? 48 : 54}
            />
            <RadialGauge
              label="RAM"
              percent={hasLiveHostMetrics && telemetry ? telemetry.memoryPercent : null}
              stroke={accent.stroke}
              sublabel={ramSublabel}
              size={compact ? 48 : 54}
            />
            <RadialGauge
              label="Disk"
              percent={telemetry?.diskPercent ?? null}
              stroke={
                worstDisk?.health === 'critical'
                  ? '#f28b96'
                  : worstDisk?.health === 'warning'
                    ? '#f0c265'
                    : accent.stroke
              }
              sublabel={diskSublabel}
              size={compact ? 48 : 54}
            />
          </div>

          {/* Clean Hairline Trend + Summary Meta */}
          <div className="mt-3.5 border-t border-white/[0.06] pt-2.5 space-y-2">
            <AreaSparkline values={cpuHistory} stroke={accent.stroke} />
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs ink-3 tabular-nums">
              {metaItems.map((m, idx) => (
                <React.Fragment key={m.text}>
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span className={m.toneClass || 'ink-2'}>{m.text}</span>
                </React.Fragment>
              ))}
            </div>
          </div>

          {edgeStorage && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl surface-chip px-2.5 py-1.5 text-[11px] ink-2">
              <span className="truncate font-mono">
                {edgeStorage.stagedFilesCount ?? 0} staged · {edgeStorage.stagedSizeMb ?? 0} MB
              </span>
              <span className="shrink-0 font-mono ink-3">
                {edgeStorage.daysUntilCleanup !== undefined
                  ? `Purge ${edgeStorage.daysUntilCleanup}d`
                  : edgeStorage.cleanupStatus || 'Archive OK'}
              </span>
            </div>
          )}

          {telemetry?.error && (!online || probeUnavailable) && (
            <div
              title={privacy.redactText(telemetry.error)}
              className={`mt-2.5 truncate rounded-xl border px-2.5 py-1.5 text-xs ${
                online || tailnetUp ? 'pill-warn' : 'pill-err'
              }`}
            >
              {privacy.redactText(telemetry.error)}
            </div>
          )}
        </div>

        {/* Unified Ghost Footer Actions */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-3 flex flex-wrap items-center gap-1 pt-2 border-t border-white/[0.06]"
        >
          {!readOnly && server.sshEnabled && (
            <button
              type="button"
              onClick={() => onOpenTerminal(server)}
              title="Open SSH shell"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ink-2 hover:bg-white/[0.06] hover:ink-1 active:bg-white/[0.09] cursor-pointer transition whitespace-nowrap"
            >
              <Terminal className="w-3.5 h-3.5" />
              SSH
            </button>
          )}
          <button
            type="button"
            onClick={() => onBrowseFiles(server)}
            title="Browse files via SSH / local FS"
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ink-2 hover:bg-white/[0.06] hover:ink-1 active:bg-white/[0.09] cursor-pointer transition whitespace-nowrap"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Files
          </button>
          {(server.externalLinks?.consoleUrl || server.externalLinks?.casaosUrl) && (
            <a
              {...privacy.linkProps(server.externalLinks.consoleUrl || server.externalLinks.casaosUrl)}
              title={`Open ${
                server.externalLinks.consoleLabel || (server.externalLinks.casaosUrl ? 'CasaOS' : 'Console')
              } on ${displayName}`}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ink-2 hover:bg-white/[0.06] hover:ink-1 active:bg-white/[0.09] transition whitespace-nowrap"
            >
              <AppIcon name={server.externalLinks.consoleIcon || 'layout-grid'} className="w-3.5 h-3.5" />
              {server.externalLinks.consoleLabel || (server.externalLinks.casaosUrl ? 'CasaOS' : 'Console')}
            </a>
          )}
          <button
            type="button"
            onClick={() => setDetailsOpen(true)}
            title="Inspect full host telemetry, swap & disks"
            className="ml-auto inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ink-2 hover:ink-1 hover:bg-white/[0.06] active:bg-white/[0.09] transition cursor-pointer whitespace-nowrap"
          >
            Inspect <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </article>

      <HostDetailDrawer
        open={detailsOpen}
        server={server}
        telemetry={telemetry}
        readOnly={readOnly}
        hostFsPrefix={hostFsPrefix}
        onClose={() => setDetailsOpen(false)}
        onOpenTerminal={onOpenTerminal}
        onBrowseFiles={onBrowseFiles}
        onInspectDisks={onInspectDisks}
        onDiagnoseHost={onDiagnoseHost}
        onViewSecurityFindings={onViewSecurityFindings}
        onShowInTailmesh={onShowInTailmesh}
      />
    </>
  );
};
