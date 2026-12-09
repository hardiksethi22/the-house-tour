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
