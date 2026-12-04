import React, { useId, useState } from 'react';
import {
  ArrowUpRight,
  BatteryCharging,
  Box,
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  Terminal,
  Thermometer,
} from 'lucide-react';
import type { HostTelemetry, SanitizedServerConfig } from '../../../shared/types';
import { AnimeMascot } from './AnimeMascots';
import { ACCENT_STYLES } from './AppIcon';

interface ServerCardProps {
  server: SanitizedServerConfig;
  telemetry?: HostTelemetry;
  cpuHistory: number[];
  showMascots: boolean;
  compact?: boolean;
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
  onOpenTerminal,
  onBrowseFiles,
  onInspectDisks,
}) => {
  const [copied, setCopied] = useState(false);
  const accent = ACCENT_STYLES[server.accent] || ACCENT_STYLES.sky;
  const online = telemetry?.online ?? false;
  const worstDisk = telemetry?.disks?.find((d) => d.health !== 'healthy') || telemetry?.disks?.[0];

  const copyIp = async () => {
    try {
      await navigator.clipboard.writeText(server.tailscaleIp);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore
    }
  };

  const memDetail = telemetry
    ? `${telemetry.memoryUsedGb} / ${telemetry.memoryTotalGb} GiB (${telemetry.memoryPercent}%)`
    : `${server.specs.memoryGb} GiB`;
  const diskDetail =
    telemetry?.diskTotalGb !== undefined
      ? `${telemetry.diskUsedGb} / ${telemetry.diskTotalGb} GB (${telemetry.diskPercent}%)`
      : 'No primary disk reported';

  return (
    <article
      className={`liquid-glass rounded-3xl ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      } flex flex-col justify-between transition-all duration-200 hover:-translate-y-0.5 hover:border-white/15`}
    >
      <div>
        {/* Minimal Header: Visual Mascot + Name + Status Dot + InfoTip */}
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
                  title={online ? (telemetry?.source === 'demo' ? 'Demo mode' : 'Online') : 'Offline'}
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    online ? 'bg-emerald-400' : 'bg-rose-400'
                  }`}
                />
                <h2 className="truncate text-sm sm:text-base font-semibold tracking-tight ink-1">
                  {server.name}
                </h2>
                <span
                  className="hidden sm:inline font-mono text-[10.5px] ink-3"
                  title={`${server.role} · ${server.specs.cpuModel} · ${server.os}`}
                >
                  {server.specs.cores}C · {server.specs.memoryGb}G
                </span>
              </div>

              <div className="mt-1 flex items-center gap-1.5 text-[11px] ink-3">
                <button
                  type="button"
                  onClick={copyIp}
                  title="Copy Tailscale IP"
                  className="inline-flex items-center gap-1 font-mono hover:ink-1 transition cursor-pointer"
                >
                  {server.tailscaleIp}
                  {copied ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5 opacity-60" />}
                </button>
                <span>·</span>
                <span className="truncate">{telemetry?.uptime || server.os}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Visual Radial Rings (CPU, RAM, Disk) */}
        <div className={`grid grid-cols-3 gap-2 ${compact ? 'mt-3' : 'mt-4'}`}>
          <RadialGauge
            label="CPU"
            percent={telemetry ? telemetry.cpuPercent : null}
            stroke={accent.stroke}
            detail={telemetry ? `${telemetry.cpuPercent}% (${server.specs.cores} cores)` : 'Unavailable'}
            size={compact ? 48 : 54}
          />
          <RadialGauge
            label="RAM"
            percent={telemetry ? telemetry.memoryPercent : null}
            stroke={accent.stroke}
            detail={memDetail}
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
            detail={diskDetail}
            size={compact ? 48 : 54}
          />
        </div>

        {/* Live CPU Trend Area Graphic */}
        <div className="surface-chip mt-2.5 rounded-2xl px-3 py-2" title="Live CPU utilization trend">
          <div className="mb-1 flex items-center justify-between text-[10px] ink-3">
            <span className="uppercase tracking-wider">CPU Trend</span>
            <span className="font-mono ink-2">{telemetry ? `${telemetry.cpuPercent}%` : '—'}</span>
          </div>
          <AreaSparkline values={cpuHistory} stroke={accent.stroke} />
        </div>

        {/* Compact Icon Telemetry Badges */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            title={
              server.dockerEnabled
                ? `${telemetry?.containersRunning ?? 0} running / ${telemetry?.containersTotal ?? 0} total containers`
                : 'No Docker runtime'
            }
            className="surface-chip inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10.5px] ink-2"
          >
            <Box className="w-3 h-3 opacity-75" />
            {server.dockerEnabled
              ? `${telemetry?.containersRunning ?? 0}/${telemetry?.containersTotal ?? 0}`
              : '—'}
          </span>

          {worstDisk && (
            <span
              title={`Disk health: ${worstDisk.smartStatus || worstDisk.health}`}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 border text-[10.5px] ${
                worstDisk.health === 'critical'
                  ? 'pill-err'
                  : worstDisk.health === 'warning'
                    ? 'pill-warn'
                    : 'pill-ok'
              }`}
            >
              <HardDrive className="w-3 h-3" />
              {worstDisk.health === 'healthy' ? 'OK' : worstDisk.health}
            </span>
          )}

          {telemetry?.temperatureC !== undefined && (
            <span
              title="System temperature"
              className="surface-chip inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10.5px] ink-2"
            >
              <Thermometer className="w-3 h-3 text-amber-400" />
              {telemetry.temperatureC}°
            </span>
          )}

          {telemetry?.batteryPercent !== undefined && (
            <span
              title={`Battery (${telemetry.batteryStatus || 'Status'})`}
              className="pill-ok inline-flex items-center gap-1 rounded-full px-2 py-0.5 border font-mono text-[10.5px]"
            >
              <BatteryCharging className="w-3 h-3" />
              {telemetry.batteryPercent}%
            </span>
          )}
        </div>

        {telemetry?.error && !online && (
          <p className="mt-2 truncate rounded-xl pill-err px-2.5 py-1 text-[10.5px] border" title={telemetry.error}>
            {telemetry.error}
          </p>
        )}
      </div>

      {/* Minimal Action Row */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-white/10">
        {server.sshEnabled && (
          <button
            type="button"
            onClick={() => onOpenTerminal(server)}
            title="Open SSH shell"
            className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer"
          >
            <Terminal className="w-3 h-3 ink-2" />
            SSH
          </button>
        )}
        <button
          type="button"
          onClick={() => onBrowseFiles(server)}
          title="Browse files via SSH / local FS"
          className="surface-chip inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ink-1 cursor-pointer"
        >
          <FolderOpen className="w-3 h-3 ink-2" />
          Files
        </button>
        {server.externalLinks?.casaosUrl && (
          <a
            href={server.externalLinks.casaosUrl}
            target="_blank"
            rel="noreferrer"
            title={`Open CasaOS on ${server.name} (${server.externalLinks.casaosUrl})`}
            className="badge-sky inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium hover:brightness-110 transition"
          >
            <LayoutGrid className="w-3 h-3" />
            CasaOS
            <ExternalLink className="w-2.5 h-2.5 opacity-75" />
          </a>
        )}
        <button
          type="button"
          onClick={() => onInspectDisks(server.id)}
          title="Inspect disks and containers"
          className="ml-auto inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] ink-2 hover:ink-1 transition cursor-pointer"
        >
          Details <ArrowUpRight className="w-3 h-3" />
        </button>
      </div>
    </article>
  );
};
