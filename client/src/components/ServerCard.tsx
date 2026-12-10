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
import { DetailSideCard } from './DetailSideCard';
import { normalizeDisplayMountPath } from '../utils/format';
import { copyToClipboard } from '../utils/clipboard';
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
  const pts = values.length >= 2 ? values : [0, 0];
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
    const ok = await copyToClipboard(displayIp, { toastLabel: `Copied ${displayIp}` });
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };

  const ramSublabel =
    hasLiveHostMetrics && telemetry
      ? `${telemetry.memoryUsedGb.toFixed(1)}/${telemetry.memoryTotalGb}G`
      : `${server.specs.memoryGb}G`;

  const diskSublabel =
    telemetry?.diskTotalGb !== undefined
      ? `${telemetry.diskUsedGb}/${telemetry.diskTotalGb}G`
      : `${server.specs.diskGb ?? '—'}G`;

  const metaItems: Array<{ text: string; toneClass?: string }> = [
    {
      text: server.dockerEnabled
        ? `${telemetry?.containersRunning ?? 0}/${telemetry?.containersTotal ?? 0} containers`
        : 'bare host',
    },
  ];
  if (telemetry?.temperatureC !== undefined) {
    metaItems.push({ text: `${telemetry.temperatureC}°C` });
  }
  if (telemetry?.batteryPercent !== undefined) {
    metaItems.push({ text: `${telemetry.batteryPercent}% batt` });
  }
  if (worstDisk && worstDisk.health !== 'healthy') {
    metaItems.push({
      text: `${worstDisk.usedPercent}% disk`,
      toneClass: worstDisk.health === 'critical' ? 'text-rose-300 font-medium' : 'text-amber-300 font-medium',
    });
  }

  return (
    <>
      <article
        onClick={() => setDetailsOpen(true)}
        className={`liquid-glass rounded-2xl ${
          compact ? 'p-4' : 'p-5'
        } flex flex-col justify-between transition-all duration-200 hover:-translate-y-0.5 hover:border-white/20 cursor-pointer`}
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
                          ? telemetry?.error || 'Host probe unavailable'
                          : tailnetUp
                            ? `Tailnet active${telemetry?.tailnetEndpoint ? ` (${telemetry.tailnetEndpoint})` : ''} · SSH unavailable`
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
                </div>
                <p className="mt-0.5 truncate text-xs ink-3">
                  {!online && tailnetUp
                    ? `Tailnet ${telemetry?.tailnetEndpoint ? telemetry.tailnetEndpoint.toLowerCase() : 'active'}`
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
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-mono text-[11px] ink-3 hover:bg-white/[0.06] hover:ink-1 transition cursor-pointer shrink-0"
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

          {telemetry?.error && (
            <div
              title={privacy.redactText(telemetry.error)}
              className={`mt-2.5 truncate rounded-xl border px-2.5 py-1.5 text-xs ${
                online ? 'pill-warn' : 'pill-err'
              }`}
            >
              {privacy.redactText(telemetry.error)}
            </div>
          )}
        </div>

        {/* Quiet Ghost Footer Actions */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-3 flex flex-wrap items-center gap-1 pt-2.5 border-t border-white/[0.06]"
        >
          {!readOnly && server.sshEnabled && (
            <button
              type="button"
              onClick={() => onOpenTerminal(server)}
              title="Open SSH shell"
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ink-2 hover:bg-white/[0.06] hover:ink-1 cursor-pointer transition"
            >
              <Terminal className="w-3.5 h-3.5" />
              SSH
            </button>
          )}
          <button
            type="button"
            onClick={() => onBrowseFiles(server)}
            title="Browse files via SSH / local FS"
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ink-2 hover:bg-white/[0.06] hover:ink-1 cursor-pointer transition"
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
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-[#9dc3f2] hover:bg-white/[0.06] transition"
            >
              <AppIcon name={server.externalLinks.consoleIcon || 'layout-grid'} className="w-3.5 h-3.5" />
              {server.externalLinks.consoleLabel || (server.externalLinks.casaosUrl ? 'CasaOS' : 'Console')}
            </a>
          )}
          <button
            type="button"
            onClick={() => setDetailsOpen(true)}
            title="Inspect full host telemetry, swap & disks"
            className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium ink-3 hover:ink-1 hover:bg-white/[0.06] transition cursor-pointer"
          >
            Inspect <ArrowUpRight className="w-3.5 h-3.5" />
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
        <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] text-xs overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Status & Uptime</span>
            <span className="font-mono font-medium ink-1">
              {online ? 'Online' : tailnetUp ? 'Tailnet Up' : 'Offline'} · {telemetry?.uptime || server.os}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">CPU & Load</span>
            <span className="font-mono font-medium ink-1 text-right">
              {telemetry ? `${telemetry.cpuPercent}%` : '—'} · {server.specs.cores} cores
              {telemetry?.loadAvg ? ` (${telemetry.loadAvg.map((v) => v.toFixed(2)).join(' ')})` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Memory & Swap</span>
            <span className="font-mono font-medium ink-1 text-right">
              {telemetry ? `${telemetry.memoryUsedGb} / ${telemetry.memoryTotalGb} GiB` : `${server.specs.memoryGb} GiB`}
              {telemetry?.swapTotalGb ? ` · Swap ${telemetry.swapUsedGb ?? 0}/${telemetry.swapTotalGb}G` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Thermal & Power</span>
            <span className="font-mono font-medium ink-1 text-right">
              {telemetry?.temperatureC !== undefined ? `${telemetry.temperatureC}°C` : 'n/a'}
              {telemetry?.batteryPercent !== undefined
                ? ` · ${telemetry.batteryPercent}% (${telemetry.batteryStatus || 'Batt'})`
                : ' · AC'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Tailscale Mesh</span>
            <span className="font-mono font-medium ink-1 text-right">
              {displayIp}
              {telemetry?.tailnetEndpoint ? ` · ${privacy.redactText(telemetry.tailnetEndpoint)}` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="ink-3">Processor</span>
            <span className="font-mono ink-2 text-right">{server.specs.cpuModel}</span>
          </div>
        </div>

        {telemetry?.error && !online && (
          <div className={`rounded-xl border p-3 text-xs font-mono ${tailnetUp ? 'pill-warn' : 'pill-err'}`}>
            {privacy.redactText(telemetry.error)}
          </div>
        )}

        {(telemetry?.disks || []).length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs font-medium ink-3 px-0.5">
              Mounted Storage ({telemetry!.disks!.length})
            </h3>
            <div className="liquid-glass-subtle rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
              {telemetry!.disks!.map((d) => (
                <div key={d.mountpoint} className="px-4 py-2.5 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold ink-1">
                      {privacy.redactPath(normalizeDisplayMountPath(d.mountpoint, hostFsPrefix))}
                    </span>
                    <span className="font-mono ink-2 tabular-nums">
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
