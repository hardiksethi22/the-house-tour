import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Play,
  RefreshCw,
  Shield,
  Stethoscope,
  XCircle,
} from 'lucide-react';
import type {
  DiagnosticCategory,
  DiagnosticCheckResult,
  DiagnosticsReport,
  SanitizedHomelabConfig,
} from '../../../shared/types';
import { DetailSideCard } from './DetailSideCard';
import { copyToClipboard } from '../utils/clipboard';
import { usePrivacy } from '../utils/privacy';
import { buildStaticDemoDiagnosticsReport } from '../utils/staticDemo';

interface DiagnosticsDrawerProps {
  open: boolean;
  config: SanitizedHomelabConfig;
  staticDemo?: boolean;
  initialCategory?: DiagnosticCategory | 'all';
  initialServerId?: string | null;
  report: DiagnosticsReport | null;
  onReportChange: (report: DiagnosticsReport) => void;
  onClose: () => void;
}

const CATEGORY_LABELS: Array<{ id: DiagnosticCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All Checks' },
  { id: 'dns-tailscale', label: 'DNS & Tailscale' },
  { id: 'docker-network', label: 'Docker & Disks' },
  { id: 'syncthing-edge', label: 'Syncthing & Edge' },
  { id: 'host-health', label: 'Host Health' },
];

function renderStatusIcon(status: DiagnosticCheckResult['status']) {
  if (status === 'pass') return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
  if (status === 'warn') return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
  if (status === 'fail') return <XCircle className="w-4 h-4 text-rose-400 shrink-0" />;
  return <RefreshCw className="w-3.5 h-3.5 ink-3 shrink-0" />;
}

/**
 * Interactive "Cluster Doctor" diagnostics drawer running read-only host/DNS/sync checks.
 */
export const DiagnosticsDrawer: React.FC<DiagnosticsDrawerProps> = ({
  open,
  config,
  staticDemo = false,
  initialCategory = 'all',
  initialServerId = null,
  report,
  onReportChange,
  onClose,
}) => {
  const privacy = usePrivacy();
  const [category, setCategory] = useState<DiagnosticCategory | 'all'>(initialCategory);
  const [serverId, setServerId] = useState<string>(initialServerId || 'all');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    setCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    setServerId(initialServerId || 'all');
  }, [initialServerId]);

  const runDiagnostics = useCallback(
    async (nextCategory: DiagnosticCategory | 'all' = category, nextServerId: string = serverId) => {
      setRunning(true);
      setError(null);
      try {
        const payload = {
          ...(nextCategory !== 'all' ? { category: nextCategory } : {}),
          ...(nextServerId !== 'all' ? { serverId: nextServerId } : {}),
        };
        if (staticDemo || config.demoMode) {
          const demoRes = buildStaticDemoDiagnosticsReport(config, payload);
          onReportChange(demoRes);
          return;
        }
        const res = await fetch('/api/diagnostics/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const msg = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(msg?.error || `HTTP ${res.status}`);
        }
        const next = (await res.json()) as DiagnosticsReport;
        onReportChange(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setRunning(false);
      }
    },
    [category, config, onReportChange, serverId, staticDemo],
  );

  useEffect(() => {
    if (!open) {
      autoTriggeredRef.current = false;
      return;
    }
    if (!report && !running && !autoTriggeredRef.current) {
      autoTriggeredRef.current = true;
      void runDiagnostics(initialCategory, initialServerId || 'all');
    }
  }, [open, report, running, initialCategory, initialServerId, runDiagnostics]);

  const visibleChecks = (report?.checks || []).filter(
    (c) =>
      (category === 'all' || c.category === category) &&
      (serverId === 'all' || !c.serverId || c.serverId === serverId),
  );

  return (
    <DetailSideCard
      open={open}
      onClose={onClose}
      title="Cluster Doctor & Runbook Diagnostics"
      subtitle="Safe, non-mutating DNS, Tailscale, Docker, Syncthing & Edge probes"
      footer={
        <>
          <button
            type="button"
            disabled={running}
            onClick={() => void runDiagnostics()}
            className="liquid-pill inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {running ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {running ? 'Running Probes...' : 'Re-run Diagnostics'}
          </button>
          {config.readOnly && (
            <span className="pill-warn inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium">
              <Shield className="w-3 h-3" /> Read-Only Safe
            </span>
          )}
          {report && (
            <span className="ml-auto text-[11px] font-mono ink-3">
              {new Date(report.finishedAt).toLocaleTimeString()}
            </span>
          )}
        </>
      }
    >
      {/* Controls & Scope */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_LABELS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategory(tab.id)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition cursor-pointer ${
                category === tab.id ? 'liquid-pill ink-1' : 'surface-chip ink-3 hover:ink-1'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setServerId('all')}
              className={`rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer ${
                serverId === 'all' ? 'liquid-pill ink-1' : 'surface-chip ink-3 hover:ink-1'
              }`}
            >
              All Nodes
            </button>
            {config.servers.map((srv) => (
              <button
                key={srv.id}
                type="button"
                onClick={() => setServerId(srv.id)}
                className={`rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer ${
                  serverId === srv.id ? 'liquid-pill ink-1' : 'surface-chip ink-3 hover:ink-1'
                }`}
              >
                {privacy.redactHostName(srv.id, srv.name)}
              </button>
            ))}
          </div>

          {report && (
            <div className="flex items-center gap-1.5 font-mono text-[11px]">
              <span className="pill-ok rounded-full border px-2 py-0.5">{report.counts.pass} pass</span>
              {report.counts.warn > 0 && (
                <span className="pill-warn rounded-full border px-2 py-0.5">{report.counts.warn} warn</span>
              )}
              {report.counts.fail > 0 && (
                <span className="pill-err rounded-full border px-2 py-0.5">{report.counts.fail} fail</span>
              )}
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl pill-err border p-3 text-xs font-mono">
          {privacy.redactText(error)}
        </div>
      )}

      {visibleChecks.length === 0 && !running ? (
        <div className="liquid-glass-subtle rounded-2xl p-6 text-center space-y-2">
          <Stethoscope className="w-6 h-6 ink-3 mx-auto" />
          <p className="text-xs ink-2">No checks matched the selected filter.</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleChecks.map((check) => (
            <div
              key={check.id}
              className="liquid-glass-subtle rounded-2xl p-3.5 space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <span className="mt-0.5">{renderStatusIcon(check.status)}</span>
                  <div className="min-w-0">
                    <div className="font-semibold ink-1">
                      {privacy.redactText(check.title)}
                    </div>
                    <p className="ink-2 mt-0.5 break-words">
                      {privacy.redactText(check.summary)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 font-mono text-[11px] ink-3">
                  {check.latencyMs !== undefined && <span>{check.latencyMs}ms</span>}
                  {check.serverId && (
                    <span className="surface-chip rounded-full px-2 py-0.5">
                      {privacy.redactHostName(check.serverId, check.serverId)}
                    </span>
                  )}
                </div>
              </div>

              {check.detail && (
                <div className="surface-chip rounded-xl px-2.5 py-1.5 font-mono text-[11px] ink-2 break-words">
                  {privacy.redactText(check.detail)}
                </div>
              )}

              {(check.command || check.output) && (
                <div className="surface-chip rounded-xl p-2.5 font-mono text-[11px] ink-3 space-y-1">
                  {check.command && (
                    <div className="truncate ink-2">$ {privacy.redactText(check.command)}</div>
                  )}
                  {check.output && (
                    <pre className="whitespace-pre-wrap break-words ink-3 max-h-24 overflow-y-auto">
                      {privacy.redactText(check.output)}
                    </pre>
                  )}
                </div>
              )}

              {check.remediation && (
                <div className="rounded-xl pill-warn border px-3 py-2 flex items-start justify-between gap-2 text-[11px]">
                  <span className="break-words">{privacy.redactText(check.remediation)}</span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyToClipboard(check.remediation!, { toastLabel: 'Copied fix hint' })
                    }
                    className="surface-chip rounded-lg p-1 ink-2 hover:ink-1 cursor-pointer shrink-0"
                    title="Copy remediation hint"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </DetailSideCard>
  );
};
