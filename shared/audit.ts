export type AuditSeverity = 'crit' | 'warn' | 'pass' | 'info';

export type AuditCategory =
  | 'firewall'
  | 'ssh'
  | 'listeners'
  | 'docker'
  | 'mesh-isolation'
  | 'public-exposure'
  | 'cloud';

export type AuditLayerId = 'public-internet' | 'cloud-edge' | 'tailnet-mesh' | 'home-lan';

export interface SecurityAuditChecksConfig {
  firewall?: boolean;
  ssh?: boolean;
  listeners?: boolean;
  docker?: boolean;
  meshIsolation?: boolean;
  publicExposure?: boolean;
  externalProviders?: boolean;
}

export interface SecurityAuditNodeOverride {
  ignoreUfwInactive?: boolean;
  ignoreUfwReason?: string;
  isTermux?: boolean;
  publicIp?: string;
  expectedClosedPublicPorts?: number[];
  expectedOpenPublicPorts?: number[];
  sshPort?: number;
}

export interface SecurityAuditAcceptedRiskConfig {
  findingId: string;
  reason: string;
  expiresAt?: string;
}

export interface SecurityAuditConfig {
  enabled?: boolean;
  maxHistory?: number;
  checks?: SecurityAuditChecksConfig;
  nodeOverrides?: Record<string, SecurityAuditNodeOverride>;
  acceptedRisks?: SecurityAuditAcceptedRiskConfig[];
  externalProviders?: {
    oci?: {
      enabled?: boolean;
      region?: string;
      compartmentId?: string;
    };
    jsonReportPath?: string;
  };
}

export interface SanitizedSecurityAuditConfig extends Omit<SecurityAuditConfig, 'externalProviders'> {
  externalProviders?: {
    oci?: {
      enabled?: boolean;
      region?: string;
      compartmentId?: string;
    };
    jsonReportConfigured?: boolean;
  };
}

export interface AuditAcceptedRiskInfo {
  reason: string;
  expiresAt?: string;
  source: 'config' | 'ui';
  acceptedAt?: string;
}

export interface AuditRemediation {
  explanation: string;
  commands?: string[];
  verifyCommand?: string;
}

export interface AuditFinding {
  id: string;
  nodeId?: string;
  nodeLabel: string;
  category: AuditCategory;
  layer: AuditLayerId;
  severity: AuditSeverity;
  title: string;
  summary: string;
  evidence?: string;
  remediation?: AuditRemediation;
  acceptedRisk?: AuditAcceptedRiskInfo;
  drift?: 'new' | 'persisting';
  checkedAt: string;
}

export interface AuditLayerStatus {
  id: AuditLayerId;
  label: string;
  subtitle: string;
  status: 'verified' | 'warning' | 'exposed' | 'unknown';
  critCount: number;
  warnCount: number;
  passCount: number;
  acceptedCount: number;
}

export interface AuditNodeSummary {
  nodeId: string;
  nodeLabel: string;
  role?: string;
  reachable: boolean;
  counts: {
    crit: number;
    warn: number;
    pass: number;
    info: number;
    accepted: number;
  };
  categories: Partial<Record<AuditCategory, AuditSeverity>>;
  checkedAt: string;
}

export interface AuditRunCounts {
  crit: number;
  warn: number;
  pass: number;
  info: number;
  accepted: number;
  total: number;
}

export interface AuditRunDiff {
  previousRunId?: string;
  resolvedIds: string[];
  newIds: string[];
  resolvedTitles?: Array<{ id: string; title: string; nodeLabel: string; severity: AuditSeverity }>;
  newTitles?: Array<{ id: string; title: string; nodeLabel: string; severity: AuditSeverity }>;
  deltaCrit: number;
  deltaWarn: number;
  deltaPass?: number;
}

export interface AuditRunResult {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  mode: 'live' | 'demo';
  counts: AuditRunCounts;
  layers: AuditLayerStatus[];
  nodeSummaries: AuditNodeSummary[];
  findings: AuditFinding[];
  diff?: AuditRunDiff;
}

export interface AuditHistoryEntry {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  mode: 'live' | 'demo';
  counts: AuditRunCounts;
  diff?: AuditRunDiff;
}

export interface AuditRunRequest {
  nodeIds?: string[];
  categories?: AuditCategory[];
}

export interface AuditAckRequest {
  findingId: string;
  reason: string;
  expiresAt?: string;
}

export type AuditPostureTone = 'err' | 'warn' | 'ok' | 'muted';

export interface AuditPostureState {
  tone: AuditPostureTone;
  label: string;
  uncheckedLayerCount: number;
  hint?: string;
}

const LAYER_CONFIG_HINT: Record<AuditLayerId, string> = {
  'public-internet': 'securityAudit.nodeOverrides.<node>.publicIp',
  'cloud-edge': 'securityAudit.externalProviders.oci or cloud node',
  'tailnet-mesh': 'tailscale.expectedIsolation',
  'home-lan': 'securityAudit.checks (firewall/ssh/listeners)',
};

export const AUDIT_SEVERITY_RANK: Readonly<Record<AuditSeverity, number>> = {
  crit: 3,
  warn: 2,
  info: 1,
  pass: 0,
};

/**
 * Orders findings for display: open findings before accepted risks, then by severity
 * (crit, warn, info, pass). The sort is stable, so checks keep their run order within a group.
 */
export function sortAuditFindings<T extends Pick<AuditFinding, 'severity' | 'acceptedRisk'>>(findings: readonly T[]): T[] {
  return [...findings].sort((a, b) => {
    if (Boolean(a.acceptedRisk) !== Boolean(b.acceptedRisk)) return a.acceptedRisk ? 1 : -1;
    return AUDIT_SEVERITY_RANK[b.severity] - AUDIT_SEVERITY_RANK[a.severity];
  });
}

/**
 * Computes the overall top posture banner state cleanly from severity counts
 * and layer coverage so unchecked perimeter layers are never masked as Fully Hardened.
 */
export function computeAuditPosture(auditResult: AuditRunResult | null | undefined): AuditPostureState {
  if (!auditResult) {
    return {
      tone: 'muted',
      label: 'Not Audited',
      uncheckedLayerCount: 0,
    };
  }

  const { crit, warn } = auditResult.counts;
  const uncheckedLayers = (auditResult.layers || []).filter((l) => l.status === 'unknown');

  if (crit > 0) {
    return {
      tone: 'err',
      label: `Action Required · ${crit} Critical`,
      uncheckedLayerCount: uncheckedLayers.length,
    };
  }

  if (uncheckedLayers.length > 0) {
    const hints = uncheckedLayers.map((l) => LAYER_CONFIG_HINT[l.id]).filter(Boolean);
    return {
      tone: 'warn',
      label: `Partial · ${uncheckedLayers.length} ${uncheckedLayers.length === 1 ? 'Layer' : 'Layers'} Unchecked`,
      uncheckedLayerCount: uncheckedLayers.length,
      hint: hints.length > 0 ? `Configure ${hints.join(' or ')} to verify remaining layers` : undefined,
    };
  }

  if (warn > 0) {
    return {
      tone: 'ok',
      label: `Hardened · 0 Critical (${warn} Warn)`,
      uncheckedLayerCount: 0,
    };
  }

  return {
    tone: 'ok',
    label: 'Fully Hardened · Critical: 0',
    uncheckedLayerCount: 0,
  };
}
