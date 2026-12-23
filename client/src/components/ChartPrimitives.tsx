import React, { useId, useState } from 'react';

/**
 * Shared, dependency-free SVG chart primitives for the homelab dashboard.
 * Kept dependency-free so the dashboard stays fast to load and easy to theme
 * across dark & light Liquid Glass palettes.
 */

const DEFAULT_STROKE = '#6b9bd2';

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

interface RadialGaugeProps {
  label?: string;
  percent: number | null;
  stroke: string;
  sublabel?: string;
  size?: number;
  valueLabel?: string;
}

/** Single-value activity ring with a centered tabular readout. */
export const RadialGauge: React.FC<RadialGaugeProps> = ({
  label,
  percent,
  stroke,
  sublabel,
  size = 52,
  valueLabel,
}) => {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const r = (size - 8) / 2;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ - (clamped / 100) * circ;
  const value = valueLabel ?? (percent === null ? '—' : `${Math.round(clamped)}%`);

  return (
    <div className="flex flex-col items-center justify-center py-0.5">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--ring-track, rgba(255,255,255,0.08))"
            strokeWidth="4.2"
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth="4.2"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        </svg>
        <span className="absolute font-mono text-[11px] font-semibold ink-1 tabular-nums">
          {value}
        </span>
      </div>
      {label && <span className="mt-1.5 text-[11px] font-medium ink-2">{label}</span>}
      {sublabel && <span className="text-[11px] font-mono ink-3 truncate max-w-full tabular-nums">{sublabel}</span>}
    </div>
  );
};

interface AreaSparklineProps {
  values: number[];
  stroke: string;
  height?: number;
  unit?: string;
  interactive?: boolean;
  label?: string;
}

/** Smooth interactive area sparkline with hover crosshair & tooltip readout. */
export const AreaSparkline: React.FC<AreaSparklineProps> = ({
  values,
  stroke,
  height = 28,
  unit = '%',
  interactive = true,
  label,
}) => {
  const gradId = useId().replace(/:/g, '-');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (values.length === 0) {
    return <div style={{ height }} className="w-full" aria-hidden="true" />;
  }

  const pts = values.length >= 2 ? values : [values[0], values[0]];
  const w = 240;
  const h = height;
  const maxVal = Math.max(100, ...pts);
  const coords = pts.map((v, i) => ({
    x: (i / Math.max(1, pts.length - 1)) * w,
    y: h - (Math.max(0, Math.min(maxVal, v)) / maxVal) * (h - 6) - 3,
  }));
  const linePath = buildSmoothPath(coords);
  const areaPath = `${linePath} L ${w} ${h} L 0 ${h} Z`;
  const activePt = hoverIdx !== null ? coords[hoverIdx] : null;
  const activeVal = hoverIdx !== null ? pts[hoverIdx] : null;

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!interactive || pts.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    setHoverIdx(Math.round(relX * (pts.length - 1)));
  };

  return (
    <div
      className={`relative w-full ${interactive ? 'chart-interactive' : ''}`}
      style={{ height }}
      onMouseMove={handleMove}
      onMouseLeave={() => setHoverIdx(null)}
    >
      <svg
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className="block h-full w-full overflow-visible"
        aria-label={label}
        aria-hidden={!label}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#${gradId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={stroke}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {activePt && (
          <line
            x1={activePt.x}
            x2={activePt.x}
            y1={0}
            y2={h}
            stroke={stroke}
            strokeOpacity="0.45"
            strokeWidth="1"
            strokeDasharray="2 2"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {activePt && activeVal !== null && (
        <>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white/80"
            style={{
              left: `${(activePt.x / w) * 100}%`,
              top: `${(activePt.y / h) * 100}%`,
              backgroundColor: stroke,
            }}
          />
          <span
            className="chart-tooltip font-mono tabular-nums"
            style={{
              left: `${Math.min(88, Math.max(12, (activePt.x / w) * 100))}%`,
              top: '-6px',
            }}
          >
            {Number.isInteger(activeVal) ? activeVal : activeVal.toFixed(1)}
            {unit}
          </span>
        </>
      )}
    </div>
  );
};

export interface MultiSeriesLine {
  id: string;
  label: string;
  stroke: string;
  values: number[];
}

/** Interactive multi-series telemetry chart for the Overview resource panel. */
export const MultiAreaChart: React.FC<{
  series: MultiSeriesLine[];
  height?: number;
  unit?: string;
  /** When true, scale Y-axis to the data peak instead of capping at 100 (for counts like DNS queries). */
  autoScale?: boolean;
}> = ({ series, height = 104, unit = '%', autoScale = false }) => {
  const uid = useId().replace(/:/g, '-');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const maxLen = Math.max(2, ...series.map((s) => s.values.length));
  const w = 480;
  const h = height;
  const padT = 8;
  const padB = 8;
  const plotH = h - padT - padB;
  const rawPeak = Math.max(1, ...series.flatMap((s) => s.values));
  const ceil = autoScale
    ? rawPeak >= 1000
      ? Math.ceil((rawPeak * 1.1) / 500) * 500
      : rawPeak >= 100
        ? Math.ceil((rawPeak * 1.1) / 50) * 50
        : Math.max(10, Math.ceil((rawPeak * 1.15) / 5) * 5)
    : Math.min(100, Math.ceil(Math.max(25, rawPeak) / 25) * 25 || 100);

  const normalized = series.map((s) => {
    const padded =
      s.values.length >= 2
        ? s.values
        : s.values.length === 1
          ? [s.values[0], s.values[0]]
          : [0, 0];
    const coords = padded.map((v, i) => ({
      x: (i / Math.max(1, padded.length - 1)) * w,
      y: padT + plotH - (Math.max(0, Math.min(ceil, v)) / ceil) * plotH,
      v,
    }));
    const linePath = buildSmoothPath(coords);
    return {
      ...s,
      coords,
      linePath,
      areaPath: `${linePath} L ${w} ${padT + plotH} L 0 ${padT + plotH} Z`,
    };
  });

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    setHoverIdx(Math.round(relX * (maxLen - 1)));
  };

  const formatVal = (v: number) =>
    autoScale ? Math.round(v).toLocaleString() : v.toFixed(1);

  return (
    <div className="space-y-2">
      <div
        className="chart-interactive relative w-full"
        style={{ height }}
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block h-full w-full overflow-visible">
          <defs>
            {normalized.map((s) => (
              <linearGradient key={s.id} id={`${uid}-${s.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.stroke} stopOpacity="0.22" />
                <stop offset="100%" stopColor={s.stroke} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          {[0, 0.5, 1].map((frac) => {
            const y = padT + plotH * frac;
            return (
              <line
                key={frac}
                x1={0}
                x2={w}
                y1={y}
                y2={y}
                className="chart-grid-line"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
          {normalized.map((s) => (
            <g key={s.id}>
              <path d={s.areaPath} fill={`url(#${uid}-${s.id})`} />
              <path
                d={s.linePath}
                fill="none"
                stroke={s.stroke}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
          {hoverIdx !== null && (
            <line
              x1={(hoverIdx / Math.max(1, maxLen - 1)) * w}
              x2={(hoverIdx / Math.max(1, maxLen - 1)) * w}
              y1={padT}
              y2={padT + plotH}
              stroke="var(--ink-3)"
              strokeOpacity="0.45"
              strokeWidth="1"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {hoverIdx !== null && (
          <div
            className="chart-tooltip flex items-center gap-2.5 font-mono tabular-nums"
            style={{
              left: `${Math.min(82, Math.max(18, (hoverIdx / Math.max(1, maxLen - 1)) * 100))}%`,
              top: '-4px',
            }}
          >
            {normalized.map((s) => {
              const idx = Math.min(s.coords.length - 1, Math.round((hoverIdx / Math.max(1, maxLen - 1)) * (s.coords.length - 1)));
              const val = s.coords[idx]?.v ?? 0;
              return (
                <span key={s.id} className="inline-flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: s.stroke }} />
                  <span>{s.label}</span>
                  <strong className="font-semibold">{formatVal(val)}{unit}</strong>
                </span>
              );
            })}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] ink-3">
        <div className="flex flex-wrap items-center gap-3">
          {series.map((s) => {
            const latest = s.values[s.values.length - 1];
            return (
              <span key={s.id} className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.stroke }} />
                <span className="ink-2 font-medium">{s.label}</span>
                <span className="font-mono tabular-nums ink-1">
                  {latest !== undefined ? `${formatVal(latest)}${unit}` : '—'}
                </span>
              </span>
            );
          })}
        </div>
        <span className="font-mono tabular-nums">0–{formatVal(ceil)}{unit}</span>
      </div>
    </div>
  );
};

interface DonutRingProps {
  percent: number | null;
  stroke: string;
  size?: number;
  value?: React.ReactNode;
  label?: string;
}

/** Small donut ring with centered readout. */
export const DonutRing: React.FC<DonutRingProps> = ({ percent, stroke, size = 44, value, label }) => {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const r = (size - 8) / 2;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ - (clamped / 100) * circ;

  return (
    <div className="flex flex-col items-center justify-center">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" aria-label={label} aria-hidden={!label}>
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
            style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        </svg>
        {value !== undefined ? (
          <span className="absolute font-mono text-[11px] font-semibold ink-1 tabular-nums">
            {value}
          </span>
        ) : null}
      </div>
      {label && (
        <span className="mt-1 text-[11px] ink-3 truncate max-w-[90%]">{label}</span>
      )}
    </div>
  );
};

export { DEFAULT_STROKE };
