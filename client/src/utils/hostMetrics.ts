import type { HostTelemetry, ServerConfig } from '../../../shared/types';

/**
 * True when a host reported real utilisation figures in the latest poll.
 *
 * The collector reports unreachable hosts and failed probes with zeroed numbers
 * (`cpuPercent: 0`, `memoryUsedGb: 0`) plus an `error`. Those zeros mean "no
 * data", not "idle", so every view must use this check before showing them.
 */
export function hasLiveHostMetrics(telemetry: HostTelemetry | undefined | null): boolean {
  return Boolean(telemetry?.online) && !isHostProbeFailure(telemetry);
}

/** The host answered (or was cached) but its metrics probe failed, leaving zeroed placeholders. */
export function isHostProbeFailure(telemetry: HostTelemetry | undefined | null): boolean {
  return Boolean(telemetry?.error) && telemetry?.memoryUsedGb === 0 && !telemetry.loadAvg;
}

export interface ClusterResourceSummary {
  onlineNodes: number;
  /** Hosts whose CPU/memory figures are live and included in the averages below. */
  reportingNodes: number;
  /** Average CPU across reporting hosts, or null when none report. */
  avgCpu: number | null;
  memUsedGb: number;
  memTotalGb: number;
  /** Memory used across reporting hosts, or null when none report. */
  memPct: number | null;
}

export function summarizeClusterResources(
  servers: Pick<ServerConfig, 'id'>[],
  hosts: Record<string, HostTelemetry | undefined>,
): ClusterResourceSummary {
  let onlineNodes = 0;
  let reportingNodes = 0;
  let cpuSum = 0;
  let memUsedGb = 0;
  let memTotalGb = 0;
  for (const srv of servers) {
    const t = hosts[srv.id];
    if (t?.online) onlineNodes += 1;
    if (!t || !hasLiveHostMetrics(t)) continue;
    reportingNodes += 1;
    cpuSum += Number.isFinite(t.cpuPercent) ? t.cpuPercent : 0;
    if (Number.isFinite(t.memoryUsedGb) && Number.isFinite(t.memoryTotalGb) && t.memoryTotalGb > 0) {
      memUsedGb += t.memoryUsedGb;
      memTotalGb += t.memoryTotalGb;
    }
  }
  return {
    onlineNodes,
    reportingNodes,
    avgCpu: reportingNodes > 0 ? Math.round(cpuSum / reportingNodes) : null,
    memUsedGb,
    memTotalGb,
    memPct: memTotalGb > 0 ? Math.round((memUsedGb / memTotalGb) * 100) : null,
  };
}

/**
 * Formats a percentage as a whole number so every view shows the same
 * precision regardless of the source (Docker stats, probes, Beszel, demo).
 * Missing data renders as an em dash rather than "0%", and small non-zero
 * values render as "<1%" so a busy-but-light container never reads as idle.
 */
export function formatPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.5) return '<1%';
  return `${Math.round(value)}%`;
}
