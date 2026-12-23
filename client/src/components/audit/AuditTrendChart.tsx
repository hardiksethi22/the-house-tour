import { useId, useMemo, useState } from 'react';
import type { AuditHistoryEntry } from '../../../../shared/types';

/**
 * Failure-only posture trend. Passed checks are the quiet remainder up to
 * `total`, so a hardening run visibly shrinks toward the baseline.
 */
const W = 640;
const H = 176;
const PAD = { top: 16, right: 14, bottom: 30, left: 34 };

function shortRunId(runId: string): string {
  const match = /(\d+)$/.exec(runId);
  return match ? `#${match[1]}` : runId.length > 9 ? `…${runId.slice(-8)}` : runId;
}

export function AuditTrendChart({ history }: { history: AuditHistoryEntry[] }) {
  const gradientId = useId();
  const [hovered, setHovered] = useState<number | null>(null);

  // API returns newest-first; the trend reads left to right.
  const runs = useMemo(() => [...history].reverse().slice(-12), [history]);

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const plotBottom = PAD.top + plotH;
  const band = plotW / Math.max(1, runs.length);
  const barW = Math.max(8, Math.min(34, band * 0.5));

  if (runs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--surface-border-strong)] px-4 py-6 text-center text-[11.5px] ink-3">
        No completed runs yet. Re-check a node to start the trend.
      </div>
    );
  }

  const maxTotal = Math.max(1, ...runs.map((r) => r.counts.total));
  const xOf = (i: number) => PAD.left + band * i + band / 2;
  const yOf = (v: number) => plotBottom - (v / maxTotal) * plotH;
  const ticks = Array.from({ length: Math.min(maxTotal, 4) + 1 }, (_, i) =>
    Math.round((maxTotal / Math.min(maxTotal, 4)) * i),
  );
  const uniqueTicks = Array.from(new Set(ticks));
  const active = hovered !== null ? runs[hovered] : null;
  const latest = runs[runs.length - 1];

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full overflow-visible select-none"
        role="group"
        aria-label={`Posture trend across ${runs.length} audit ${runs.length === 1 ? 'run' : 'runs'}. Latest: ${latest.counts.crit} critical, ${latest.counts.warn} warning, ${latest.counts.info} info, ${latest.counts.pass} passed of ${latest.counts.total} checks.`}
        onMouseLeave={() => setHovered(null)}
      >
        <defs>
          <linearGradient id={`${gradientId}-warn`} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="var(--audit-warn)" stopOpacity="0.55" />
            <stop offset="100%" stopColor="var(--audit-warn)" stopOpacity="1" />
          </linearGradient>
          <linearGradient id={`${gradientId}-pass`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--audit-ok)" stopOpacity="0.34" />
            <stop offset="100%" stopColor="var(--audit-ok)" stopOpacity="0.1" />
          </linearGradient>
        </defs>

        {/* Horizontal guides + y axis ticks */}
        {uniqueTicks.map((t) => {
          const y = yOf(t);
          return (
            <g key={t}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={y}
                y2={y}
                stroke="var(--audit-track)"
                strokeWidth="1"
                strokeDasharray={t === 0 ? undefined : '3 4'}
              />
              <text
                x={PAD.left - 8}
                y={y + 3.5}
                textAnchor="end"
                className="font-mono"
                fontSize="10"
                fill="var(--audit-axis)"
              >
                {t}
              </text>
            </g>
          );
        })}

        {runs.map((run, i) => {
          const x = xOf(i);
          const c = run.counts;
          const failing = c.crit + c.warn + c.info;
          const passed = Math.max(0, c.total - failing);
          const isActive = hovered === i;
          const isLatest = i === runs.length - 1;
          const passY = yOf(passed);
          const critTop = yOf(passed + c.warn + c.info + c.crit);
          const warnTop = yOf(passed + c.warn + c.info);

          return (
            <g key={run.runId}>
              {/* Passed remainder */}
              <rect
                x={x - barW / 2}
                y={passY}
                width={barW}
                height={Math.max(0, plotBottom - passY)}
                rx="3"
                fill={`url(#${gradientId}-pass)`}
              />
              {/* Info (amber in the historical palette) */}
              {c.info > 0 && (
                <rect
                  x={x - barW / 2}
                  y={yOf(passed + c.info)}
                  width={barW}
                  height={Math.max(0, passY - yOf(passed + c.info))}
                  fill="var(--audit-info)"
                  opacity={isActive ? 1 : 0.82}
                />
              )}
              {/* Warnings */}
              {c.warn > 0 && (
                <rect
                  x={x - barW / 2}
                  y={warnTop}
                  width={barW}
                  height={Math.max(0, yOf(passed + c.info) - warnTop)}
                  fill={`url(#${gradientId}-warn)`}
                  opacity={isActive ? 1 : 0.9}
                />
              )}
              {/* Critical */}
              {c.crit > 0 && (
                <rect
                  x={x - barW / 2}
                  y={critTop}
                  width={barW}
                  height={Math.max(0, warnTop - critTop)}
                  rx="2"
                  fill="var(--audit-crit)"
                  opacity={isActive ? 1 : 0.9}
                />
              )}

              {/* Latest marker halo */}
              {isLatest && (
                <rect
                  x={x - barW / 2 - 3}
                  y={Math.min(critTop, passY) - 3}
                  width={barW + 6}
                  height={plotBottom - Math.min(critTop, passY) + 5}
                  rx="6"
                  fill="none"
                  stroke="var(--audit-axis)"
                  strokeOpacity="0.45"
                  strokeDasharray="3 3"
                />
              )}

              {/* Axis label */}
              <text
                x={x}
                y={H - 10}
                textAnchor="middle"
                className="font-mono"
                fontSize="10.5"
                fontWeight={isLatest ? 700 : 500}
                fill={isActive || isLatest ? 'var(--ink-2)' : 'var(--audit-axis)'}
              >
                {shortRunId(run.runId)}
              </text>

              {/* Column hit area (keyboard + pointer) */}
              <rect
                x={PAD.left + band * i}
                y={PAD.top}
                width={band}
                height={plotH + PAD.bottom}
                fill="transparent"
                tabIndex={0}
                role="img"
                aria-label={`${shortRunId(run.runId)}: ${c.crit} critical, ${c.warn} warn, ${c.info} info, ${c.pass} passed, total ${c.total}`}
                className="chart-interactive cursor-default outline-none"
                onMouseEnter={() => setHovered(i)}
                onFocus={() => setHovered(i)}
                onBlur={() => setHovered(null)}
              />
            </g>
          );
        })}

        {/* Failing-count line for a quick drift read */}
        <polyline
          fill="none"
          stroke="var(--audit-accent)"
          strokeWidth="1.75"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={runs
            .map((r, i) => `${xOf(i)},${yOf(r.counts.crit + r.counts.warn + r.counts.info)}`)
            .join(' ')}
        />
        {runs.map((r, i) => (
          <circle
            key={`dot-${r.runId}`}
            cx={xOf(i)}
            cy={yOf(r.counts.crit + r.counts.warn + r.counts.info)}
            r={hovered === i ? 4 : 2.75}
            fill="var(--audit-accent)"
            stroke="var(--audit-dot-ring)"
            strokeWidth="1.5"
          />
        ))}
      </svg>

      {/* Tooltip anchored to the active column */}
      {active && hovered !== null && (
        <div
          className="chart-tooltip hidden sm:block z-20 w-max max-w-[220px] rounded-xl px-3 py-2 text-left"
          style={{
            left: `${(xOf(hovered) / W) * 100}%`,
            top: `${Math.max(8, (Math.min(yOf(active.counts.total), yOf(active.counts.crit + active.counts.warn + active.counts.info)) / H) * 100 - 2)}%`,
          }}
          role="status"
        >
          <div className="font-mono text-[11px] font-semibold ink-1">{active.runId}</div>
          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[10.5px] ink-2">
            <span>Critical {active.counts.crit}</span>
            <span>Warn {active.counts.warn}</span>
            <span>Pass {active.counts.pass}</span>
            <span>Info {active.counts.info}</span>
          </div>
          {active.diff && (active.diff.deltaCrit !== 0 || active.diff.deltaPass !== 0) && (
            <div className="mt-1 border-t border-[var(--surface-border)] pt-1 font-mono text-[10px] ink-2">
              {active.diff.deltaCrit !== 0 &&
                `ΔCrit ${active.diff.deltaCrit > 0 ? '+' : ''}${active.diff.deltaCrit} · `}
              {(active.diff.deltaPass ?? 0) !== 0 &&
                `ΔPass ${(active.diff.deltaPass ?? 0) > 0 ? '+' : ''}${active.diff.deltaPass}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
