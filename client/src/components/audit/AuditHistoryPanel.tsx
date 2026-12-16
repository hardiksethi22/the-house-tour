import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Clock, History, Minus, Plus } from 'lucide-react';
import type { AuditHistoryEntry } from '../../../../shared/types';
import { usePrivacy } from '../../utils/privacy';

interface AuditHistoryPanelProps {
  history: AuditHistoryEntry[];
}

export const AuditHistoryPanel: React.FC<AuditHistoryPanelProps> = ({ history }) => {
  const privacy = usePrivacy();
  const [panelOpen, setPanelOpen] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(history[0]?.runId ?? null);

  if (history.length === 0) {
    return (
      <section className="liquid-glass rounded-3xl px-4 py-3 sm:px-5 sm:py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider ink-3">
            <History className="w-3.5 h-3.5" />
            Audit History & Drift (0)
          </div>
          <p className="text-xs ink-3">
            Run your first security audit to start tracking posture drift over time.
          </p>
        </div>
      </section>
    );
  }

  const latest = history[0];
  const latestDiff = latest.diff;
  const resolvedCount = latestDiff
    ? latestDiff.resolvedIds.length || latestDiff.resolvedTitles?.length || 0
    : 0;
  const newCount = latestDiff
    ? latestDiff.newIds.length || latestDiff.newTitles?.length || 0
    : 0;

  return (
    <section className="liquid-glass rounded-3xl overflow-hidden">
      <button
        type="button"
        aria-expanded={panelOpen}
        onClick={() => setPanelOpen((v) => !v)}
        className="flex w-full flex-col lg:flex-row lg:items-center justify-between gap-2 px-4 py-3 sm:px-5 sm:py-3.5 text-left hover:bg-white/[0.025] transition cursor-pointer"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {panelOpen ? (
            <ChevronDown className="w-4 h-4 ink-3 shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 ink-3 shrink-0" />
          )}
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ink-2">
            <History className="w-3.5 h-3.5" />
            Audit History & Drift ({history.length})
          </span>
          <span className="font-mono text-[11px] ink-3">
            · Latest {new Date(latest.finishedAt).toLocaleString()}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] pl-6 lg:pl-0">
          <span className="surface-chip inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 tabular-nums">
            <span className={latest.counts.crit > 0 ? 'text-rose-300 font-semibold' : 'ink-3'}>
              {latest.counts.crit}C
            </span>
            <span className="ink-3">·</span>
            <span className={latest.counts.warn > 0 ? 'text-amber-300' : 'ink-3'}>
              {latest.counts.warn}W
            </span>
            <span className="ink-3">·</span>
            <span className="text-emerald-300">{latest.counts.pass}P</span>
            {latest.counts.accepted > 0 && (
              <>
                <span className="ink-3">·</span>
                <span className="ink-2">{latest.counts.accepted}A</span>
              </>
            )}
          </span>

          {latestDiff && (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {latestDiff.deltaCrit !== 0 && (
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    latestDiff.deltaCrit < 0 ? 'pill-ok' : 'pill-err'
                  }`}
                >
                  ΔCrit {latestDiff.deltaCrit > 0 ? `+${latestDiff.deltaCrit}` : latestDiff.deltaCrit}
                </span>
              )}
              {latestDiff.deltaWarn !== 0 && (
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    latestDiff.deltaWarn < 0 ? 'pill-ok' : 'pill-warn'
                  }`}
                >
                  ΔWarn {latestDiff.deltaWarn > 0 ? `+${latestDiff.deltaWarn}` : latestDiff.deltaWarn}
                </span>
              )}
              {resolvedCount > 0 && (
                <span className="pill-ok rounded-full border px-2 py-0.5">
                  -{resolvedCount} resolved
                </span>
              )}
              {newCount > 0 && (
                <span className="pill-err rounded-full border px-2 py-0.5">
                  +{newCount} new
                </span>
              )}
              {latestDiff.deltaCrit === 0 &&
                latestDiff.deltaWarn === 0 &&
                resolvedCount === 0 &&
                newCount === 0 && (
                  <span className="surface-chip rounded-full px-2 py-0.5 ink-3">
                    No drift
                  </span>
                )}
            </span>
          )}
        </div>
      </button>

      {panelOpen && (
        <div className="border-t border-[var(--surface-border)] p-4 sm:p-5 pt-3 space-y-2">
          {history.map((entry) => {
            const total = Math.max(1, entry.counts.total);
            const critPct = (entry.counts.crit / total) * 100;
            const warnPct = (entry.counts.warn / total) * 100;
            const passPct = ((entry.counts.pass + entry.counts.accepted) / total) * 100;
            const expanded = expandedRunId === entry.runId;
            const hasDiffDetails = Boolean(
              entry.diff?.resolvedTitles?.length ||
                entry.diff?.newTitles?.length ||
                entry.diff?.resolvedIds.length ||
                entry.diff?.newIds.length,
            );

            return (
              <div key={entry.runId} className="liquid-glass-subtle rounded-2xl overflow-hidden">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpandedRunId((cur) => (cur === entry.runId ? null : entry.runId))}
                  className="flex w-full flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-white/[0.02] transition cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {expanded ? (
                      <ChevronDown className="w-3.5 h-3.5 ink-3 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 ink-3 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold ink-1">
                          {new Date(entry.finishedAt).toLocaleString()}
                        </span>
                        <span className="font-mono text-[11px] ink-3">
                          · {entry.mode} · {entry.durationMs}ms
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 sm:justify-end">
                    {/* Stacked Mini Bar */}
                    <div
                      className="flex h-2 w-28 overflow-hidden rounded-full bg-white/[0.08]"
                      title={`Critical ${entry.counts.crit} · Warn ${entry.counts.warn} · Pass/Accepted ${entry.counts.pass + entry.counts.accepted}`}
                    >
                      {critPct > 0 && <div className="bg-rose-500 h-full" style={{ width: `${critPct}%` }} />}
                      {warnPct > 0 && <div className="bg-amber-400 h-full" style={{ width: `${warnPct}%` }} />}
                      {passPct > 0 && <div className="bg-emerald-400 h-full" style={{ width: `${passPct}%` }} />}
                    </div>

                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span className={entry.counts.crit > 0 ? 'text-rose-300 font-semibold' : 'ink-3'}>
                        {entry.counts.crit}C
                      </span>
                      <span className={entry.counts.warn > 0 ? 'text-amber-300' : 'ink-3'}>
                        {entry.counts.warn}W
                      </span>
                      <span className="text-emerald-300">{entry.counts.pass}P</span>
                      {entry.counts.accepted > 0 && (
                        <span className="ink-2">{entry.counts.accepted}A</span>
                      )}
                    </div>
                  </div>
                </button>

                {expanded && (
                  <div className="border-t border-white/[0.06] px-3.5 py-2.5 text-xs space-y-2 bg-black/20">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] ink-3">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        Run ID: {entry.runId}
                      </span>
                      {entry.diff && (
                        <>
                          <span>·</span>
                          <span className={entry.diff.deltaCrit < 0 ? 'text-emerald-300' : entry.diff.deltaCrit > 0 ? 'text-rose-300' : 'ink-3'}>
                            ΔCrit: {entry.diff.deltaCrit > 0 ? `+${entry.diff.deltaCrit}` : entry.diff.deltaCrit}
                          </span>
                          <span className={entry.diff.deltaWarn < 0 ? 'text-emerald-300' : entry.diff.deltaWarn > 0 ? 'text-amber-300' : 'ink-3'}>
                            ΔWarn: {entry.diff.deltaWarn > 0 ? `+${entry.diff.deltaWarn}` : entry.diff.deltaWarn}
                          </span>
                        </>
                      )}
                    </div>

                    {!hasDiffDetails ? (
                      <p className="text-[11px] ink-3">No finding changes recorded against previous run.</p>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {(entry.diff?.resolvedTitles?.length || entry.diff?.resolvedIds.length) ? (
                          <div className="pill-ok rounded-xl border p-2.5 space-y-1">
                            <div className="text-[11px] font-semibold uppercase tracking-wider">
                              Resolved ({entry.diff?.resolvedIds.length || entry.diff?.resolvedTitles?.length})
                            </div>
                            {(entry.diff?.resolvedTitles || []).map((r) => (
                              <div key={r.id} className="flex items-start gap-1.5 text-[11px]">
                                <Minus className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>
                                  <strong className="font-mono">{privacy.redactHostName(undefined, r.nodeLabel)}</strong>:{' '}
                                  {privacy.redactText(r.title)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {(entry.diff?.newTitles?.length || entry.diff?.newIds.length) ? (
                          <div className="pill-err rounded-xl border p-2.5 space-y-1">
                            <div className="text-[11px] font-semibold uppercase tracking-wider">
                              Newly Introduced ({entry.diff?.newIds.length || entry.diff?.newTitles?.length})
                            </div>
                            {(entry.diff?.newTitles || []).map((n) => (
                              <div key={n.id} className="flex items-start gap-1.5 text-[11px]">
                                <Plus className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>
                                  <strong className="font-mono">{privacy.redactHostName(undefined, n.nodeLabel)}</strong>:{' '}
                                  {privacy.redactText(n.title)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
