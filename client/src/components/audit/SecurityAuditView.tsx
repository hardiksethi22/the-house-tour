import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  Info,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import type {
  AuditCategory,
  AuditFinding,
  AuditHistoryEntry,
  AuditLayerId,
  AuditRunRequest,
  AuditRunResult,
  AuditSeverity,
  SanitizedHomelabConfig,
} from '../../../../shared/types';
import { computeAuditPosture } from '../../../../shared/audit';
import { copyToClipboard } from '../../utils/clipboard';
import { DetailSideCard } from '../DetailSideCard';
import { usePrivacy } from '../../utils/privacy';
import {
  buildStaticDemoAuditHistory,
  buildStaticDemoAuditLatest,
  runStaticDemoAudit,
} from '../../utils/staticDemo';
import { AuditHistoryPanel } from './AuditHistoryPanel';

type SeverityFilter = 'all' | 'crit' | 'warn' | 'pass' | 'info' | 'accepted';

interface SecurityAuditViewProps {
  config: SanitizedHomelabConfig;
  demoMode: boolean;
  staticMode: boolean;
  initialNodeFilter?: string | null;
  onAuditUpdated?: (result: AuditRunResult | null) => void;
  runTriggerRef?: React.MutableRefObject<((req?: AuditRunRequest) => Promise<void>) | null>;
}

const CATEGORY_SHORT: Record<AuditCategory, string> = {
  firewall: 'FW',
  ssh: 'SSH',
  listeners: 'Ports',
  docker: 'Docker',
  'mesh-isolation': 'Isolation',
  'public-exposure': 'Public',
  cloud: 'Cloud',
};

const NODE_DOT_CATEGORIES: AuditCategory[] = ['firewall', 'ssh', 'listeners', 'docker', 'mesh-isolation'];

function severityBadgeClass(sev: AuditSeverity, isAccepted?: boolean): string {
  if (isAccepted) return 'badge-lavender';
  switch (sev) {
    case 'crit':
      return 'pill-err';
    case 'warn':
      return 'pill-warn';
    case 'pass':
      return 'pill-ok';
    case 'info':
    default:
      return 'badge-sky';
  }
}

function dotColorClass(sev?: AuditSeverity): string {
  if (!sev) return 'bg-zinc-600';
  if (sev === 'crit') return 'bg-rose-400';
  if (sev === 'warn') return 'bg-amber-400';
  if (sev === 'pass') return 'bg-emerald-400';
  return 'bg-sky-400';
}

export const SecurityAuditView: React.FC<SecurityAuditViewProps> = ({
  config,
  demoMode,
  staticMode,
  initialNodeFilter,
  onAuditUpdated,
  runTriggerRef,
}) => {
  const privacy = usePrivacy();
  const [auditResult, setAuditResult] = useState<AuditRunResult | null>(null);
  const [history, setHistory] = useState<AuditHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [severityTab, setSeverityTab] = useState<SeverityFilter>('all');
  const [nodeFilter, setNodeFilter] = useState<string>(() => initialNodeFilter || 'all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [layerFilter, setLayerFilter] = useState<AuditLayerId | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Slide-over DetailSideCard Finding & Ack Form
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [ackFormOpen, setAckFormOpen] = useState(false);
  const [ackReason, setAckReason] = useState('');
  const [ackExpiry, setAckExpiry] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Static demo persisted acks
  const [staticAcks, setStaticAcks] = useState<Record<string, { reason: string; expiresAt?: string }>>({});

  useEffect(() => {
    if (initialNodeFilter) {
      setNodeFilter(initialNodeFilter);
    }
  }, [initialNodeFilter]);

  const copyText = async (key: string, text: string) => {
    const ok = await copyToClipboard(text, { toastLabel: 'Copied command to clipboard' });
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    }
  };

  const fetchInitial = useCallback(async () => {
    if (staticMode) {
      const latest = buildStaticDemoAuditLatest(config, staticAcks);
      setAuditResult(latest);
      setHistory(buildStaticDemoAuditHistory(config));
      onAuditUpdated?.(latest);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const qs = demoMode ? '?demo=1' : '';
      const [latestRes, histRes] = await Promise.all([
        fetch(`/api/audit${qs}`),
        fetch(`/api/audit/history${qs}`),
      ]);
      if (!latestRes.ok) throw new Error(`Audit load failed (${latestRes.status})`);
      const latest = (await latestRes.json()) as AuditRunResult | null;
      const hist = histRes.ok ? ((await histRes.json()) as AuditHistoryEntry[]) : [];
      setAuditResult(latest);
      setHistory(hist);
      onAuditUpdated?.(latest);
      setError(null);
    } catch (err) {
      if (demoMode) {
        const latest = buildStaticDemoAuditLatest(config, staticAcks);
        setAuditResult(latest);
        setHistory(buildStaticDemoAuditHistory(config));
        onAuditUpdated?.(latest);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [config, demoMode, staticMode, staticAcks, onAuditUpdated]);

  useEffect(() => {
    void fetchInitial();
  }, [fetchInitial]);

  const runAudit = useCallback(
    async (req?: AuditRunRequest) => {
      if (running) return;
      const singleNode = req?.nodeIds?.length === 1 ? req.nodeIds[0] : null;
      setRunning(true);
      setRunningNodeId(singleNode);
      setError(null);
      setProgressText(
        singleNode
          ? `Probing ${singleNode} (firewall, SSH, listeners, Docker)...`
          : 'Running multi-node read-only posture checks & perimeter probes...',
      );
      try {
        let nextResult: AuditRunResult;
        if (staticMode) {
          await new Promise((r) => setTimeout(r, 450));
          nextResult = runStaticDemoAudit(config, req, staticAcks);
          setHistory((prev) => [
            {
              runId: nextResult.runId,
              startedAt: nextResult.startedAt,
              finishedAt: nextResult.finishedAt,
              durationMs: nextResult.durationMs,
              mode: nextResult.mode,
              counts: nextResult.counts,
              diff: nextResult.diff,
            },
            ...prev,
          ]);
        } else {
          const qs = demoMode ? '?demo=1' : '';
          const res = await fetch(`/api/audit/run${qs}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(req ?? {}),
          });
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(body.error || `Audit failed (${res.status})`);
          }
          nextResult = (await res.json()) as AuditRunResult;
          const histRes = await fetch(`/api/audit/history${qs}`);
          if (histRes.ok) {
            setHistory((await histRes.json()) as AuditHistoryEntry[]);
          }
        }
        setAuditResult(nextResult);
        onAuditUpdated?.(nextResult);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setRunning(false);
        setRunningNodeId(null);
        setProgressText(null);
      }
    },
    [running, staticMode, config, staticAcks, demoMode, onAuditUpdated],
  );

  const acceptRisk = useCallback(
    async (findingId: string, reason: string, expiresAt?: string) => {
      if (config.readOnly || !reason.trim()) return;
      if (staticMode) {
        const nextAcks = {
          ...staticAcks,
          [findingId]: { reason: reason.trim(), expiresAt: expiresAt || undefined },
        };
        setStaticAcks(nextAcks);
        const updated = buildStaticDemoAuditLatest(config, nextAcks);
        setAuditResult(updated);
        onAuditUpdated?.(updated);
        setAckFormOpen(false);
        setAckReason('');
        setAckExpiry('');
        return;
      }
      const qs = demoMode ? '?demo=1' : '';
      const res = await fetch(`/api/audit/ack${qs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ findingId, reason: reason.trim(), expiresAt: expiresAt || undefined }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `Failed to acknowledge finding (${res.status})`);
        return;
      }
      const data = (await res.json()) as { result?: AuditRunResult };
      if (data.result) {
        setAuditResult(data.result);
        onAuditUpdated?.(data.result);
      }
      setAckFormOpen(false);
      setAckReason('');
      setAckExpiry('');
    },
    [config, staticMode, staticAcks, demoMode, onAuditUpdated],
  );

  const restoreRisk = useCallback(
    async (findingId: string) => {
      if (config.readOnly) return;
      if (staticMode) {
        const nextAcks = { ...staticAcks };
        delete nextAcks[findingId];
        setStaticAcks(nextAcks);
        const updated = buildStaticDemoAuditLatest(config, nextAcks);
        setAuditResult(updated);
        onAuditUpdated?.(updated);
        return;
      }
      const qs = demoMode ? '?demo=1' : '';
      const res = await fetch(`/api/audit/ack/${encodeURIComponent(findingId)}${qs}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `Failed to restore finding (${res.status})`);
        return;
      }
      const data = (await res.json()) as { result?: AuditRunResult };
      if (data.result) {
        setAuditResult(data.result);
        onAuditUpdated?.(data.result);
      }
    },
    [config, staticMode, staticAcks, demoMode, onAuditUpdated],
  );

  useEffect(() => {
    if (runTriggerRef) runTriggerRef.current = runAudit;
    return () => {
      if (runTriggerRef) runTriggerRef.current = null;
    };
  }, [runTriggerRef, runAudit]);

  const exportJson = () => {
    if (!auditResult) return;
    const payload = privacy.enabled ? privacy.redactObject(auditResult) : auditResult;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `security-audit-${auditResult.runId}${privacy.enabled ? '-redacted' : ''}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredFindings = useMemo(() => {
    if (!auditResult) return [];
    const q = searchQuery.trim().toLowerCase();
    return auditResult.findings.filter((f) => {
      if (severityTab === 'accepted') {
        if (!f.acceptedRisk) return false;
      } else if (severityTab !== 'all') {
        if (f.acceptedRisk || f.severity !== severityTab) return false;
      }
      if (nodeFilter !== 'all' && f.nodeId !== nodeFilter) return false;
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (layerFilter && f.layer !== layerFilter) return false;
      if (q) {
        const hay = `${f.title} ${f.summary} ${f.nodeLabel} ${f.category} ${f.evidence || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [auditResult, severityTab, nodeFilter, categoryFilter, layerFilter, searchQuery]);

  const activeFinding: AuditFinding | null = useMemo(() => {
    if (!selectedFindingId || !auditResult) return null;
    return auditResult.findings.find((f) => f.id === selectedFindingId) ?? null;
  }, [selectedFindingId, auditResult]);

  const counts = auditResult?.counts ?? { crit: 0, warn: 0, pass: 0, info: 0, accepted: 0, total: 0 };
  const posture = useMemo(() => computeAuditPosture(auditResult), [auditResult]);

  return (
    <div className="space-y-4">
      {/* 1. Posture Summary Header */}
      <section className="liquid-glass rounded-3xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight ink-1">
                Read-Only Security Posture & Drift Audit
              </h2>
              {auditResult && (
                <span
                  title={posture.hint}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    posture.tone === 'err'
                      ? 'pill-err'
                      : posture.tone === 'warn'
                        ? 'pill-warn'
                        : posture.tone === 'ok'
                          ? 'pill-ok'
                          : 'surface-chip ink-2'
                  }`}
                >
                  {posture.tone === 'err' ? (
                    <ShieldAlert className="w-3.5 h-3.5" />
                  ) : posture.tone === 'warn' ? (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  {posture.label}
                </span>
              )}
              {auditResult?.diff && (
                <div className="flex items-center gap-1.5 font-mono text-[11px]">
                  {auditResult.diff.deltaCrit !== 0 && (
                    <span
                      className={`rounded-full border px-2 py-0.5 ${
                        auditResult.diff.deltaCrit < 0 ? 'pill-ok' : 'pill-err'
                      }`}
                    >
                      {auditResult.diff.deltaCrit > 0 ? `+${auditResult.diff.deltaCrit}` : auditResult.diff.deltaCrit} Critical
                    </span>
                  )}
                  {(auditResult.diff.deltaPass ?? 0) !== 0 && (
                    <span className="pill-ok rounded-full border px-2 py-0.5">
                      {(auditResult.diff.deltaPass ?? 0) > 0
                        ? `+${auditResult.diff.deltaPass}`
                        : auditResult.diff.deltaPass}{' '}
                      Passed
                    </span>
                  )}
                </div>
              )}
            </div>
            <p className="text-xs ink-2">
              Multi-node read-only verification for host firewalls, OpenSSH precedence, listeners, Docker isolation, tailnet ACL boundaries, and public exposure.
            </p>
            {posture.hint && (
              <p className="text-[11px] font-mono text-amber-300/90">
                {posture.hint}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void runAudit()}
              disabled={running || config.securityAudit?.enabled === false}
              className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
              {running ? 'Running Audit...' : 'Run Full Audit'}
            </button>

            <button
              type="button"
              onClick={exportJson}
              disabled={!auditResult}
              title={privacy.enabled ? 'Export redacted JSON report' : 'Export JSON report'}
              className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium ink-1 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Export JSON
            </button>
          </div>
        </div>

        {/* Live progress indicator */}
        {progressText && (
          <div className="surface-chip rounded-2xl px-3.5 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs ink-1">
              <span>{progressText}</span>
              <span className="font-mono text-[11px] ink-3">strictly read-only</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div className="h-full w-2/3 animate-pulse rounded-full bg-emerald-400/75" />
            </div>
          </div>
        )}

        {error && (
          <div className="pill-err rounded-2xl border px-3.5 py-2 text-xs">
            {privacy.redactText(error)}
          </div>
        )}

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() => setSeverityTab('crit')}
            className={`liquid-glass-subtle rounded-2xl p-3 text-left transition cursor-pointer ${
              severityTab === 'crit' ? 'border-rose-400/45' : 'hover:border-white/20'
            }`}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">Critical</div>
            <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${counts.crit > 0 ? 'text-rose-300' : 'ink-1'}`}>
              {counts.crit}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSeverityTab('warn')}
            className={`liquid-glass-subtle rounded-2xl p-3 text-left transition cursor-pointer ${
              severityTab === 'warn' ? 'border-amber-400/45' : 'hover:border-white/20'
            }`}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">Warnings</div>
            <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${counts.warn > 0 ? 'text-amber-300' : 'ink-1'}`}>
              {counts.warn}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSeverityTab('pass')}
            className={`liquid-glass-subtle rounded-2xl p-3 text-left transition cursor-pointer ${
              severityTab === 'pass' ? 'border-emerald-400/45' : 'hover:border-white/20'
            }`}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">Passed</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-300">
              {counts.pass}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSeverityTab('accepted')}
            className={`liquid-glass-subtle rounded-2xl p-3 text-left transition cursor-pointer ${
              severityTab === 'accepted' ? 'border-indigo-400/45' : 'hover:border-white/20'
            }`}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">Accepted Risks</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums ink-1">
              {counts.accepted}
            </div>
          </button>
        </div>
      </section>

      {/* 2. 4-Layer Perimeter Strip */}
      {auditResult && (
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {auditResult.layers.map((layer, idx) => {
            const active = layerFilter === layer.id;
            const badgeClass =
              layer.status === 'verified'
                ? 'pill-ok'
                : layer.status === 'warning'
                  ? 'pill-warn'
                  : layer.status === 'exposed'
                    ? 'pill-err'
                    : 'surface-chip ink-3';
            const badgeLabel =
              layer.status === 'verified'
                ? 'Verified'
                : layer.status === 'warning'
                  ? 'Warning'
                  : layer.status === 'exposed'
                    ? 'Exposed'
                    : 'Unchecked';

            return (
              <button
                key={layer.id}
                type="button"
                onClick={() => setLayerFilter((cur) => (cur === layer.id ? null : layer.id))}
                className={`liquid-glass relative rounded-2xl p-3.5 text-left transition cursor-pointer ${
                  active ? 'ring-1 ring-white/50 border-white/40' : 'hover:border-white/20'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold ink-1">{layer.label}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}>
                    {badgeLabel}
                  </span>
                </div>
                <p className="mt-1 text-[11px] ink-3">{layer.subtitle}</p>
                <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] ink-2">
                  <span>
                    {layer.passCount}P · {layer.warnCount}W · {layer.critCount}C
                  </span>
                  {idx < 3 && <ArrowRight className="hidden xl:block w-3 h-3 ink-3" />}
                </div>
              </button>
            );
          })}
        </section>
      )}

      {/* 3. Node Security Scorecards Grid */}
      {auditResult && auditResult.nodeSummaries.length > 0 && (
        <section className="@container">
          <div className="grid grid-cols-1 @md:grid-cols-2 @[53.75rem]:grid-cols-4 gap-3">
            {auditResult.nodeSummaries.map((ns) => {
              const active = nodeFilter === ns.nodeId;
              const isCloudPlane = ns.nodeId === 'cloud-control-plane';
              const cats = isCloudPlane ? (['cloud'] as AuditCategory[]) : NODE_DOT_CATEGORIES;

              return (
                <div
                  key={ns.nodeId}
                  onClick={() => setNodeFilter((cur) => (cur === ns.nodeId ? 'all' : ns.nodeId))}
                  className={`liquid-glass rounded-2xl p-3.5 space-y-2.5 cursor-pointer transition ${
                    active ? 'ring-1 ring-white/50 border-white/40' : 'hover:border-white/20'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            ns.counts.crit > 0
                              ? 'bg-rose-400'
                              : ns.counts.warn > 0
                                ? 'bg-amber-400'
                                : 'bg-emerald-400'
                          }`}
                        />
                        <span className="truncate text-xs font-semibold ink-1">
                          {privacy.redactHostName(ns.nodeId, ns.nodeLabel)}
                        </span>
                      </div>
                      {ns.role && (
                        <p className="truncate text-[11px] ink-3 mt-0.5">{ns.role}</p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={running}
                      onClick={(e) => {
                        e.stopPropagation();
                        void runAudit({ nodeIds: [ns.nodeId] });
                      }}
                      title={`Re-check ${privacy.redactHostName(ns.nodeId, ns.nodeLabel)}`}
                      className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium ink-3 hover:bg-white/[0.07] hover:ink-1 transition cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${runningNodeId === ns.nodeId ? 'animate-spin' : ''}`} />
                      Re-check
                    </button>
                  </div>

                  {/* Category Dots */}
                  <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                    {cats.map((cat) => (
                      <span
                        key={cat}
                        className="inline-flex items-center gap-1.5 font-mono text-[11px] ink-2"
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${dotColorClass(ns.categories[cat])}`} />
                        {CATEGORY_SHORT[cat]}
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center justify-between border-t border-white/[0.07] pt-2 font-mono text-[11px] ink-3">
                    <span>
                      {ns.counts.crit} Crit · {ns.counts.warn} Warn · {ns.counts.pass} Pass
                    </span>
                    {ns.counts.accepted > 0 && <span>{ns.counts.accepted} Ack</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Findings Explorer */}
      <section className="liquid-glass rounded-3xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Severity Tabs */}
          <div className="surface-chip flex flex-nowrap sm:inline-flex sm:flex-wrap items-center gap-1 rounded-2xl p-1 max-w-full overflow-x-auto scrollbar-none">
            {(
              [
                { id: 'all', label: `All (${counts.total})` },
                { id: 'crit', label: `CRIT (${counts.crit})` },
                { id: 'warn', label: `WARN (${counts.warn})` },
                { id: 'pass', label: `PASS (${counts.pass})` },
                { id: 'info', label: `INFO (${counts.info})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSeverityTab(t.id)}
                className={`rounded-xl px-2.5 py-1.5 min-h-[30px] text-xs font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                  severityTab === t.id ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                }`}
              >
                {t.label}
              </button>
            ))}
            <span className="mx-0.5 h-4 w-px bg-[var(--surface-border-strong)] shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setSeverityTab('accepted')}
              title="Accepted risks are tracked separately from active CRIT/WARN/PASS/INFO counts"
              className={`rounded-xl px-2.5 py-1.5 min-h-[30px] text-xs font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                severityTab === 'accepted' ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
              }`}
            >
              Accepted ({counts.accepted})
            </button>
          </div>

          {/* Node, Category, Search */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            {layerFilter && (
              <button
                type="button"
                onClick={() => setLayerFilter(null)}
                className="col-span-2 badge-sky inline-flex items-center justify-center sm:justify-start gap-1 rounded-full border px-2.5 py-1 text-[11px] cursor-pointer"
              >
                Layer: {layerFilter} ×
              </button>
            )}

            <select
              value={nodeFilter}
              onChange={(e) => setNodeFilter(e.target.value)}
              aria-label="Filter by node"
              className="surface-chip w-full sm:w-auto min-h-[34px] rounded-xl px-2.5 py-1.5 text-xs ink-1 focus:outline-none"
            >
              <option value="all">All nodes</option>
              {(auditResult?.nodeSummaries || []).map((ns) => (
                <option key={ns.nodeId} value={ns.nodeId}>
                  {privacy.redactHostName(ns.nodeId, ns.nodeLabel)}
                </option>
              ))}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="surface-chip w-full sm:w-auto min-h-[34px] rounded-xl px-2.5 py-1.5 text-xs ink-1 focus:outline-none"
            >
              <option value="all">All categories</option>
              {Object.entries(CATEGORY_SHORT).map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl} ({k})
                </option>
              ))}
            </select>

            <div className="col-span-2 surface-chip flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 min-h-[34px]">
              <Search className="w-3.5 h-3.5 ink-3 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search findings..."
                aria-label="Search findings"
                className="w-full sm:w-44 bg-transparent text-xs ink-1 placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {!auditResult ? (
          <div className="surface-chip rounded-2xl p-8 text-center text-xs ink-3 space-y-2">
            <p>{loading ? 'Loading cached audit report...' : 'No security audit has been run yet.'}</p>
            {!loading && (
              <button
                type="button"
                onClick={() => void runAudit()}
                className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" /> Run First Read-Only Audit
              </button>
            )}
          </div>
        ) : filteredFindings.length === 0 ? (
          <div className="surface-chip rounded-2xl p-6 text-center text-xs ink-3">
            No findings match the current filter.
          </div>
        ) : (
          <div className="space-y-2">
            {filteredFindings.map((finding) => {
              const isSelected = selectedFindingId === finding.id;

              return (
                <button
                  key={finding.id}
                  type="button"
                  onClick={() => {
                    setSelectedFindingId(finding.id);
                    setAckFormOpen(false);
                    setAckReason('');
                    setAckExpiry('');
                  }}
                  className={`liquid-glass-subtle flex w-full items-start justify-between gap-3 rounded-2xl px-3.5 py-3 text-left hover:border-white/25 transition cursor-pointer ${
                    isSelected ? 'ring-1 ring-white/45 border-white/35' : ''
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span className="shrink-0 mt-0.5">
                      {finding.severity === 'pass' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : finding.severity === 'crit' && !finding.acceptedRisk ? (
                        <ShieldAlert className="w-4 h-4 text-rose-400" />
                      ) : finding.acceptedRisk ? (
                        <ShieldOff className="w-4 h-4 text-indigo-300" />
                      ) : finding.severity === 'info' ? (
                        <Info className="w-4 h-4 text-sky-300" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-amber-300" />
                      )}
                    </span>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase ${severityBadgeClass(
                            finding.severity,
                            Boolean(finding.acceptedRisk),
                          )}`}
                        >
                          {finding.acceptedRisk ? 'Accepted' : finding.severity}
                        </span>

                        <span className="font-mono text-[11px] ink-2">
                          {privacy.redactHostName(finding.nodeId, finding.nodeLabel)}
                        </span>
                        <span className="ink-3">·</span>
                        <span className="font-mono text-[11px] ink-3">
                          {CATEGORY_SHORT[finding.category]}
                        </span>

                        {finding.drift === 'new' && !finding.acceptedRisk && finding.severity !== 'pass' && (
                          <span className="pill-warn rounded-full border px-2 py-0.5 text-[11px] font-semibold">
                            New
                          </span>
                        )}
                      </div>

                      <div className="text-xs font-semibold ink-1">
                        {privacy.redactText(finding.title)}
                      </div>
                      <p className="text-[11.5px] ink-2 leading-relaxed">
                        {privacy.redactText(finding.summary)}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center gap-1 text-[11px] ink-3 mt-0.5">
                    <span className="hidden sm:inline">Inspect</span>
                    <ChevronRight className="w-4 h-4" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 5. Audit History & Drift Panel */}
      <AuditHistoryPanel history={history} />

      {/* Slide-over Detail Card from Right Side */}
      <DetailSideCard
        open={Boolean(activeFinding)}
        title={activeFinding ? privacy.redactText(activeFinding.title) : ''}
        subtitle={
          activeFinding
            ? `${privacy.redactHostName(activeFinding.nodeId, activeFinding.nodeLabel)} · ${CATEGORY_SHORT[activeFinding.category]} (${activeFinding.layer})`
            : undefined
        }
        onClose={() => {
          setSelectedFindingId(null);
          setAckFormOpen(false);
        }}
        footer={
          activeFinding ? (
            <>
              {activeFinding.nodeId && (
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void runAudit({ nodeIds: [activeFinding.nodeId!] })}
                  className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
                  Re-check {privacy.redactHostName(activeFinding.nodeId, activeFinding.nodeLabel)}
                </button>
              )}
              {!config.readOnly &&
                !activeFinding.acceptedRisk &&
                (activeFinding.severity === 'warn' || activeFinding.severity === 'info') && (
                  <button
                    type="button"
                    onClick={() => setAckFormOpen((v) => !v)}
                    className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                  >
                    <ShieldOff className="w-3.5 h-3.5" />
                    Accept Risk
                  </button>
                )}
            </>
          ) : undefined
        }
      >
        {activeFinding && (
          <div className="space-y-4">
            {/* Status Chips & Summary */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase ${severityBadgeClass(
                    activeFinding.severity,
                    Boolean(activeFinding.acceptedRisk),
                  )}`}
                >
                  {activeFinding.acceptedRisk ? 'Accepted Risk' : activeFinding.severity}
                </span>
                <span className="surface-chip rounded-full px-2.5 py-0.5 font-mono text-[11px] ink-2">
                  {activeFinding.category}
                </span>
                <span className="surface-chip rounded-full px-2.5 py-0.5 font-mono text-[11px] ink-3">
                  {new Date(activeFinding.checkedAt).toLocaleString()}
                </span>
              </div>

              <p className="text-xs ink-1 leading-relaxed">
                {privacy.redactText(activeFinding.summary)}
              </p>
            </section>

            {/* Accepted Risk Notice */}
            {activeFinding.acceptedRisk && (
              <section className="badge-lavender rounded-2xl border p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    Accepted ({activeFinding.acceptedRisk.source})
                  </span>
                  {activeFinding.acceptedRisk.expiresAt && (
                    <span className="font-mono text-[11px] opacity-85">
                      expires {activeFinding.acceptedRisk.expiresAt.slice(0, 10)}
                    </span>
                  )}
                </div>
                <p className="opacity-95">{privacy.redactText(activeFinding.acceptedRisk.reason)}</p>
                {!config.readOnly && activeFinding.acceptedRisk.source === 'ui' && (
                  <button
                    type="button"
                    onClick={() => void restoreRisk(activeFinding.id)}
                    className="surface-chip inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium ink-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore Risk
                  </button>
                )}
              </section>
            )}

            {/* Inline Accept Risk Form */}
            {ackFormOpen &&
              !config.readOnly &&
              !activeFinding.acceptedRisk &&
              (activeFinding.severity === 'warn' || activeFinding.severity === 'info') && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void acceptRisk(activeFinding.id, ackReason, ackExpiry || undefined);
                  }}
                  className="surface-chip rounded-2xl p-3.5 space-y-2.5"
                >
                  <div className="text-xs font-semibold ink-1">
                    Accept Risk (persists to /app/data/audit-acks.json)
                  </div>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={ackReason}
                    onChange={(e) => setAckReason(e.target.value)}
                    placeholder="Justification (e.g. Protected by cloud VCN security list)"
                    aria-label="Acceptance justification"
                    className="w-full rounded-xl bg-black/35 border border-white/10 px-3 py-2 text-xs ink-1 focus:outline-none focus:border-white/30"
                  />
                  <label className="flex items-center justify-between gap-2 text-[11px] ink-3">
                    <span>Expires (optional):</span>
                    <input
                      type="date"
                      value={ackExpiry}
                      onChange={(e) => setAckExpiry(e.target.value)}
                      className="rounded-xl bg-black/35 border border-white/10 px-2.5 py-1 text-[11px] ink-1"
                    />
                  </label>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setAckFormOpen(false)}
                      className="surface-chip rounded-full px-3 py-1 text-[11px] ink-2 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="liquid-pill rounded-full px-3.5 py-1 text-[11px] font-semibold cursor-pointer"
                    >
                      Save Acknowledgement
                    </button>
                  </div>
                </form>
              )}

            {/* Live Evidence */}
            {activeFinding.evidence && (
              <section className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                    Live Evidence
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        `ev-${activeFinding.id}`,
                        privacy.redactText(activeFinding.evidence!),
                      )
                    }
                    className="surface-chip inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] ink-2 hover:ink-1 cursor-pointer"
                  >
                    {copiedKey === `ev-${activeFinding.id}` ? (
                      <>
                        <Check className="w-2.5 h-2.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-2.5 h-2.5" /> Copy
                      </>
                    )}
                  </button>
                </div>
                <pre className="surface-chip max-h-60 overflow-auto rounded-2xl p-3 font-mono text-[11px] ink-1 whitespace-pre-wrap break-words">
                  {privacy.redactText(activeFinding.evidence)}
                </pre>
              </section>
            )}

            {/* Remediation Guidance */}
            {activeFinding.remediation && (
              <section className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider ink-3">
                  Remediation Guidance (Copy-Only · Strictly Read-Only)
                </div>
                <p className="text-xs ink-2 leading-relaxed">
                  {privacy.redactText(activeFinding.remediation.explanation)}
                </p>

                {(activeFinding.remediation.commands || []).map((cmd, idx) => {
                  const redactedCmd = privacy.redactText(cmd);
                  const cKey = `side-cmd-${activeFinding.id}-${idx}`;
                  return (
                    <div
                      key={cKey}
                      className="surface-chip flex items-start justify-between gap-2 rounded-2xl px-3 py-2.5 font-mono text-[11px] ink-1"
                    >
                      <pre className="overflow-x-auto whitespace-pre-wrap break-words">{redactedCmd}</pre>
                      <button
                        type="button"
                        onClick={() => void copyText(cKey, redactedCmd)}
                        className="surface-chip rounded-lg p-1.5 ink-2 hover:ink-1 shrink-0 cursor-pointer"
                        title="Copy command"
                      >
                        {copiedKey === cKey ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  );
                })}

                {activeFinding.remediation.verifyCommand && (
                  <div className="surface-chip flex items-center justify-between gap-2 rounded-2xl px-3 py-2 font-mono text-[11px] ink-2">
                    <span className="truncate">
                      Verify: {privacy.redactText(activeFinding.remediation.verifyCommand)}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          `side-ver-${activeFinding.id}`,
                          privacy.redactText(activeFinding.remediation!.verifyCommand!),
                        )
                      }
                      className="surface-chip rounded-lg p-1 ink-2 hover:ink-1 shrink-0 cursor-pointer"
                      title="Copy verification command"
                    >
                      {copiedKey === `side-ver-${activeFinding.id}` ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </DetailSideCard>
    </div>
  );
};
