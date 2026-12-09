import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Clock, History, Minus, Plus } from 'lucide-react';
import type { AuditHistoryEntry } from '../../../../shared/types';
import { usePrivacy } from '../../utils/privacy';

interface AuditHistoryPanelProps {
  history: AuditHistoryEntry[];
}

export const AuditHistoryPanel: React.FC<AuditHistoryPanelProps> = ({ history }) => {
  const privacy = usePrivacy();
  const [expandedRunId, setExpandedRunId] = useState<string | null>(history[0]?.runId ?? null);

  if (history.length === 0) {
    return (
      <section className="liquid-glass rounded-3xl p-4 sm:p-5">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider ink-3">
          <History className="w-3.5 h-3.5" />
          Audit History & Drift
        </div>
        <p className="mt-2 text-xs ink-3">
          Run your first security audit to start tracking posture drift over time.
        </p>
      </section>
    );
  }

  return (
    <section className="liquid-glass rounded-3xl p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider ink-3">
          <History className="w-3.5 h-3.5" />
          Audit History & Drift ({history.length})
        </div>
        <span className="font-mono text-[11px] ink-3">Latest first</span>
      </div>

      <div className="space-y-2">
        {history.map((entry) => {
          const total = Math.max(1, entry.counts.total);
          const critPct = (entry.counts.crit / total) * 100;
          const warnPct = (entry.counts.warn / total) * 100;
          const passPct = ((entry.counts.pass + entry.counts.accepted) / total) * 100;
          const expanded = expandedRunId === entry.runId;
          const hasDiffDetails =
            Boolean(entry.diff?.resolvedTitles?.length || entry.diff?.newTitles?.length || entry.diff?.resolvedIds.length || entry.diff?.newIds.length);

          return (
            <div key={entry.runId} className="liquid-glass-subtle rounded-2xl overflow-hidden">
              <button
                type="button"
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
                      <span className="surface-chip rounded px-1.5 py-0.5 font-mono text-[10px] ink-3">
                        {entry.mode} · {entry.durationMs}ms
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

                  <div className="flex items-center gap-1.5 font-mono text-[10.5px]">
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
                          <div className="text-[10.5px] font-semibold uppercase tracking-wider">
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
                          <div className="text-[10.5px] font-semibold uppercase tracking-wider">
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
    </section>
  );
};
