import React, { useId, useState } from 'react';
import {
  ArrowUpRight,
  Battery,
  BatteryCharging,
  Box,
  Check,
  Copy,
  FolderOpen,
  HardDrive,
  Terminal,
  Thermometer,
} from 'lucide-react';
import type { HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { AnimeMascot } from './AnimeMascots';
import { ACCENT_STYLES, AppIcon } from './AppIcon';
import { DetailSideCard } from './DetailSideCard';
import { usePrivacy } from '../utils/privacy';

interface ServerCardProps {
  server: SanitizedServerConfig;
  telemetry?: HostTelemetry;
  cpuHistory: number[];
  showMascots: boolean;
  compact?: boolean;
  readOnly?: boolean;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onBrowseFiles: (server: SanitizedServerConfig) => void;
  onInspectDisks: (serverId: string) => void;
}

const RadialGauge: React.FC<{
  label: string;
  percent: number | null;
  stroke: string;
  detail: string;
  size?: number;
}> = ({ label, percent, stroke, detail, size = 54 }) => {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const r = (size - 8) / 2;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ - (clamped / 100) * circ;

  return (
    <div
      className="surface-chip flex flex-col items-center justify-center rounded-2xl py-2.5 px-2"
      title={`${label}: ${detail}`}
    >
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="4.5"
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 700ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        </svg>
        <span className="absolute font-mono text-[11px] font-semibold ink-1">
          {percent === null ? '—' : `${Math.round(clamped)}%`}
        </span>
      </div>
      <span className="mt-1 text-[10px] font-medium uppercase tracking-wider ink-3">{label}</span>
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
  const pts = values.length >= 2 ? values : [0, 0];
  const w = 220;
  const h = 30;
  const coords = pts.map((v, i) => ({
    x: (i / Math.max(1, pts.length - 1)) * w,
    y: h - (Math.max(0, Math.min(100, v)) / 100) * (h - 6) - 3,
  }));
  const linePath = buildSmoothPath(coords);
  const areaPath = `${linePath} L ${w} ${h} L 0 ${h} Z`;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="h-7 w-full overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.26" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth="1.75"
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
  onOpenTerminal,
  onBrowseFiles,
  onInspectDisks,
}) => {
  const privacy = usePrivacy();
  const [copied, setCopied] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const accent = ACCENT_STYLES[server.accent] || ACCENT_STYLES.sky;
  const online = telemetry?.online ?? false;
  const tailnetUp = Boolean(telemetry?.tailnetOnline);
  const probeUnavailable = Boolean(
    telemetry?.error && telemetry.memoryUsedGb === 0 && !telemetry.loadAvg,
  );
  const hasLiveHostMetrics = Boolean(telemetry && !probeUnavailable);
  const worstDisk = telemetry?.disks?.find((d) => d.health !== 'healthy') || telemetry?.disks?.[0];
  const displayName = privacy.redactHostName(server.id, server.name);
  const displayIp = privacy.redactIp(server.tailscaleIp);

  const copyIp = async () => {
    try {
      await navigator.clipboard.writeText(displayIp);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore
    }
  };

  const memDetail = hasLiveHostMetrics && telemetry
    ? `${telemetry.memoryUsedGb} / ${telemetry.memoryTotalGb} GiB (${telemetry.memoryPercent}%)${
        telemetry.swapTotalGb ? ` · Swap ${telemetry.swapUsedGb ?? 0}/${telemetry.swapTotalGb} GiB` : ''
      }`
    : telemetry?.error
      ? 'Host probe unavailable'
      : `${server.specs.memoryGb} GiB`;
  const diskDetail =
    telemetry?.diskTotalGb !== undefined
      ? `${telemetry.diskUsedGb} / ${telemetry.diskTotalGb} GB (${telemetry.diskPercent}%)`
      : 'No primary disk reported';

  return (
    <>
      <article
        onClick={() => setDetailsOpen(true)}
        className={`liquid-glass rounded-3xl ${
          compact ? 'p-3.5' : 'p-4 sm:p-5'
        } flex flex-col justify-between transition-all duration-200 hover:-translate-y-0.5 hover:border-white/20 cursor-pointer`}
      >
        <div>
          {/* Clean Header: Mascot + Name + Status Dot */}
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              {showMascots && (
                <div className="shrink-0 rounded-2xl surface-chip p-1.5">
                  <AnimeMascot kind={server.mascot} online={online} className={compact ? 'w-8 h-8' : 'w-10 h-10'} />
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
                          ? telemetry?.error || 'Host probe unavailable'
                          : tailnetUp
                            ? `Tailnet active${telemetry?.tailnetEndpoint ? ` (${telemetry.tailnetEndpoint})` : ''} · SSH telemetry unavailable`
                            : 'Offline'
                    }
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      online && !probeUnavailable
                        ? 'bg-emerald-400'
                        : online || tailnetUp
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-rose-400'
                    }`}
                  />
                  <h2 className="truncate text-sm sm:text-base font-semibold tracking-tight ink-1">
                    {displayName}
                  </h2>
                </div>

                <div className="mt-1 flex items-center gap-1.5 text-xs ink-3">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void copyIp();
                    }}
                    title="Copy Tailscale IP"
                    className="inline-flex items-center gap-1 font-mono hover:ink-1 transition cursor-pointer"
                  >
                    {displayIp}
                    {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3 opacity-60" />}
                  </button>
                  <span>·</span>
                  <span className={`truncate ${!online && tailnetUp ? 'text-amber-300/90' : ''}`}>
                    {!online && tailnetUp
                      ? `Tailnet ${telemetry?.tailnetEndpoint ? telemetry.tailnetEndpoint.toLowerCase() : 'active'}`
                      : telemetry?.uptime || server.os}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Visual Radial Rings (CPU, RAM, Disk) */}
          <div className={`grid grid-cols-3 gap-2 ${compact ? 'mt-3' : 'mt-4'}`}>
            <RadialGauge
              label="CPU"
              percent={hasLiveHostMetrics && telemetry ? telemetry.cpuPercent : null}
              stroke={accent.stroke}
              detail={
                hasLiveHostMetrics && telemetry
                  ? `${telemetry.cpuPercent}% (${server.specs.cores} cores)`
                  : telemetry?.error
                    ? 'Host probe unavailable'
                    : 'Unavailable'
              }
              size={compact ? 50 : 56}
            />
            <RadialGauge
              label="RAM"
              percent={hasLiveHostMetrics && telemetry ? telemetry.memoryPercent : null}
              stroke={accent.stroke}
              detail={memDetail}
              size={compact ? 50 : 56}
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
              detail={diskDetail}
              size={compact ? 50 : 56}
            />
          </div>

          {/* Live CPU Trend Area Graphic */}
          <div className="surface-chip mt-2.5 rounded-2xl px-3 py-2">
            <div className="mb-1 flex items-center justify-between text-[11px] ink-3">
              <span className="uppercase tracking-wider">CPU Trend</span>
              <span className="font-mono ink-2">
                {hasLiveHostMetrics && telemetry ? `${telemetry.cpuPercent}%` : '—'}
              </span>
            </div>
            <AreaSparkline values={cpuHistory} stroke={accent.stroke} />
          </div>

          {telemetry?.error && (
            <div
              title={privacy.redactText(telemetry.error)}
              className={`mt-2 truncate rounded-xl border px-2.5 py-1 text-[11px] ${
                online ? 'pill-warn' : 'pill-err'
              }`}
            >
              {privacy.redactText(telemetry.error)}
            </div>
          )}

          {/* Concise Bottom Summary Strip (deep metrics live in Side Card) */}
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
            <span className="surface-chip inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono ink-2">
              <Box className="w-3 h-3 opacity-75" />
              {server.dockerEnabled
                ? `${telemetry?.containersRunning ?? 0}/${telemetry?.containersTotal ?? 0}`
                : 'host'}
            </span>

            {telemetry?.temperatureC !== undefined && (
              <span className="surface-chip inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono ink-2">
                <Thermometer className="w-3 h-3 text-amber-400" />
                {telemetry.temperatureC}°
              </span>
            )}

            {telemetry?.batteryPercent !== undefined && (
              <span className="pill-ok inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 border font-mono">
                {telemetry.batteryStatus?.toLowerCase().includes('discharg') ? (
                  <Battery className="w-3 h-3" />
                ) : (
                  <BatteryCharging className="w-3 h-3" />
                )}
                {telemetry.batteryPercent}%
              </span>
            )}

            {worstDisk && worstDisk.health !== 'healthy' && (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 border font-medium ${
                  worstDisk.health === 'critical' ? 'pill-err' : 'pill-warn'
                }`}
              >
                <HardDrive className="w-3 h-3" />
                {worstDisk.usedPercent}%
              </span>
            )}
          </div>
        </div>

        {/* Clean Action Row */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-3 flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-white/10"
        >
          {!readOnly && server.sshEnabled && (
            <button
              type="button"
              onClick={() => onOpenTerminal(server)}
              title="Open SSH shell"
              className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5 ink-2" />
              SSH
            </button>
          )}
          <button
            type="button"
            onClick={() => onBrowseFiles(server)}
            title="Browse files via SSH / local FS"
            className="surface-chip inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ink-1 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 ink-2" />
            Files
          </button>
          {(server.externalLinks?.consoleUrl || server.externalLinks?.casaosUrl) && (
            <a
              {...privacy.linkProps(server.externalLinks.consoleUrl || server.externalLinks.casaosUrl)}
              title={`Open ${
                server.externalLinks.consoleLabel || (server.externalLinks.casaosUrl ? 'CasaOS' : 'Console')
              } on ${displayName}`}
              className="badge-sky inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium hover:brightness-110 transition"
            >
              <AppIcon name={server.externalLinks.consoleIcon || 'layout-grid'} className="w-3.5 h-3.5" />
              {server.externalLinks.consoleLabel || (server.externalLinks.casaosUrl ? 'CasaOS' : 'Console')}
            </a>
          )}
          <button
            type="button"
            onClick={() => setDetailsOpen(true)}
            title="Inspect full host telemetry, swap, battery & disks"
            className="ml-auto inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs ink-2 hover:ink-1 transition cursor-pointer"
          >
            Health <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </article>

      <DetailSideCard
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        title={displayName}
        subtitle={`${server.role} · ${server.os} (${server.arch})`}
        footer={
          <>
            {!readOnly && server.sshEnabled && (
              <button
                type="button"
                onClick={() => {
                  setDetailsOpen(false);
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
                setDetailsOpen(false);
                onBrowseFiles(server);
              }}
              className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" /> Browse Files
            </button>
            <button
              type="button"
              onClick={() => {
                setDetailsOpen(false);
                onInspectDisks(server.id);
              }}
              className="ml-auto surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
            >
              Disks & Stack <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="surface-chip rounded-xl p-3 space-y-1">
            <span className="text-[11px] uppercase tracking-wider ink-3">Status</span>
            <p className="font-semibold ink-1">
              {online ? 'Online' : tailnetUp ? 'Tailnet Up · SSH Issue' : 'Offline'}
            </p>
            <p className="font-mono ink-2">{telemetry?.uptime || server.os}</p>
          </div>
          <div className="surface-chip rounded-xl p-3 space-y-1">
            <span className="text-[11px] uppercase tracking-wider ink-3">CPU & Load</span>
            <p className="font-mono font-semibold ink-1">
              {telemetry ? `${telemetry.cpuPercent}%` : '—'} · {server.specs.cores} cores
            </p>
            <p className="truncate font-mono ink-2">
              {telemetry?.loadAvg ? `load ${telemetry.loadAvg.map((v) => v.toFixed(2)).join(' ')}` : server.specs.cpuModel}
            </p>
          </div>
          <div className="surface-chip rounded-xl p-3 space-y-1">
            <span className="text-[11px] uppercase tracking-wider ink-3">Memory & Swap</span>
            <p className="font-mono font-semibold ink-1">
              {telemetry ? `${telemetry.memoryUsedGb} / ${telemetry.memoryTotalGb} GiB` : `${server.specs.memoryGb} GiB`}
            </p>
            <p className="font-mono ink-2">
              {telemetry?.swapTotalGb ? `Swap ${telemetry.swapUsedGb ?? 0} / ${telemetry.swapTotalGb} GiB` : 'No swap reported'}
            </p>
          </div>
          <div className="surface-chip rounded-xl p-3 space-y-1">
            <span className="text-[11px] uppercase tracking-wider ink-3">Thermal & Power</span>
            <p className="font-mono font-semibold ink-1">
              {telemetry?.temperatureC !== undefined ? `${telemetry.temperatureC}°C` : 'Temp n/a'}
            </p>
            <p className="font-mono ink-2">
              {telemetry?.batteryPercent !== undefined
                ? `${telemetry.batteryPercent}% (${telemetry.batteryStatus || 'Battery'})`
                : 'Mains / Server'}
            </p>
          </div>
        </div>

        <div className="surface-chip rounded-xl p-3.5 space-y-1.5 text-xs">
          <div className="flex justify-between gap-2">
            <span className="ink-3">Tailscale IP</span>
            <span className="font-mono ink-1">{displayIp}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="ink-3">Mesh Route</span>
            <span className="font-mono ink-1">
              {telemetry?.tailnetEndpoint
                ? privacy.redactText(telemetry.tailnetEndpoint)
                : tailnetUp
                  ? 'Active'
                  : 'Unknown'}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="ink-3">Processor</span>
            <span className="font-mono ink-1 text-right">{server.specs.cpuModel}</span>
          </div>
        </div>

        {telemetry?.error && !online && (
          <div className={`rounded-xl border p-3 text-xs font-mono ${tailnetUp ? 'pill-warn' : 'pill-err'}`}>
            {privacy.redactText(telemetry.error)}
          </div>
        )}

        {(telemetry?.disks || []).length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider ink-3">
              Mounted Storage ({telemetry!.disks!.length})
            </h3>
            <div className="space-y-2">
              {telemetry!.disks!.map((d) => (
                <div key={d.mountpoint} className="surface-chip rounded-xl p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold ink-1">{privacy.redactPath(d.mountpoint)}</span>
                    <span className="font-mono ink-2">
                      {d.usedGb}/{d.totalGb} GB ({d.usedPercent}%)
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 ink-3">
                    <span className="truncate font-mono">{privacy.redactText(d.filesystem)}</span>
                    <span>{d.smartStatus || (d.isNetworkMount ? 'NFS' : d.health)}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </DetailSideCard>
    </>
  );
};
