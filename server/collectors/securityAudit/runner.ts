import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '../../atomicWrite.js';
import type {
  AuditAcceptedRiskInfo,
  AuditAckRequest,
  AuditCategory,
  AuditFinding,
  AuditHistoryEntry,
  AuditLayerId,
  AuditLayerStatus,
  AuditNodeSummary,
  AuditRunCounts,
  AuditRunDiff,
  AuditRunRequest,
  AuditRunResult,
  AuditSeverity,
  ContainerInfo,
  HomelabConfig,
  SecurityAuditAcceptedRiskConfig,
  ServerConfig,
} from '../../../shared/types.js';
import { isReadOnlyMode } from '../../auth.js';
import { runDockerSecurityCheck } from './dockerSecurityCheck.js';
import { runExternalProviderChecks } from './externalProviderCheck.js';
import { runFirewallCheck } from './firewallCheck.js';
import { evaluateListeners, runListenersCheck } from './listenersCheck.js';
import { runMeshIsolationChecks } from './meshIsolationCheck.js';
import { getAuditLayerForNode } from './nodeExec.js';
import { runPublicExposureChecks } from './publicExposureCheck.js';
import { runSshHardeningCheck } from './sshHardeningCheck.js';

export class AuditRunInProgressError extends Error {
  constructor(public readonly activeRunId: string) {
    super('A security audit run is already in progress');
  }
}

export interface StoredUiAck {
  findingId: string;
  reason: string;
  expiresAt?: string;
  acceptedAt: string;
}

interface StoredHistoryFile {
  entries: AuditHistoryEntry[];
  lastFailing?: Array<{ id: string; title: string; nodeLabel: string; severity: AuditSeverity }>;
  lastAllIds?: string[];
}

let activeRunId: string | null = null;
let ephemeralLatestRun: AuditRunResult | null = null;

export function resolveAuditDataDir(cwd = process.cwd()): string {
  if (process.env.AUDIT_DATA_DIR?.trim()) {
    return path.resolve(process.env.AUDIT_DATA_DIR.trim());
  }
  if (fs.existsSync('/app/data')) {
    return '/app/data';
  }
  return path.resolve(cwd, 'data');
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath: string, data: unknown): void {
  writeFileAtomicSync(filePath, JSON.stringify(data, null, 2));
}

export function loadUiAcks(dataDir = resolveAuditDataDir()): StoredUiAck[] {
  const raw = readJsonSafe<unknown>(path.join(dataDir, 'audit-acks.json'), []);
  return Array.isArray(raw) ? (raw as StoredUiAck[]) : [];
}

export function saveUiAck(ack: AuditAckRequest, dataDir = resolveAuditDataDir()): StoredUiAck[] {
  const current = loadUiAcks(dataDir).filter((a) => a.findingId !== ack.findingId);
  current.push({
    findingId: ack.findingId,
    reason: ack.reason.trim(),
    expiresAt: ack.expiresAt?.trim() || undefined,
    acceptedAt: new Date().toISOString(),
  });
  writeJsonSafe(path.join(dataDir, 'audit-acks.json'), current);
  return current;
}

export function removeUiAck(findingId: string, dataDir = resolveAuditDataDir()): StoredUiAck[] {
  const next = loadUiAcks(dataDir).filter((a) => a.findingId !== findingId);
  writeJsonSafe(path.join(dataDir, 'audit-acks.json'), next);
  return next;
}

export function isAckActive(ack: { expiresAt?: string }, nowMs = Date.now()): boolean {
  if (!ack.expiresAt) return true;
  const ts = Date.parse(ack.expiresAt);
  if (Number.isNaN(ts)) return true;
  return ts > nowMs;
}

export function applyAcceptedRisks(
  findings: AuditFinding[],
  configAcks: SecurityAuditAcceptedRiskConfig[] = [],
  uiAcks: StoredUiAck[] = [],
  nowMs = Date.now(),
): AuditFinding[] {
  const ackMap = new Map<string, AuditAcceptedRiskInfo>();

  for (const ca of configAcks) {
    if (!isAckActive(ca, nowMs)) continue;
    ackMap.set(ca.findingId, {
      reason: ca.reason,
      expiresAt: ca.expiresAt,
      source: 'config',
    });
  }

  for (const ua of uiAcks) {
    if (!isAckActive(ua, nowMs)) continue;
    ackMap.set(ua.findingId, {
      reason: ua.reason,
      expiresAt: ua.expiresAt,
      source: 'ui',
      acceptedAt: ua.acceptedAt,
    });
  }

  return findings.map((f) => {
    if (f.severity === 'pass') {
      // Never apply accepted risk to PASS findings
      const { acceptedRisk: _ignored, ...rest } = f;
      return rest;
    }
    const ack = ackMap.get(f.id);
    if (!ack) {
      const { acceptedRisk: _ignored, ...rest } = f;
      return rest;
    }
    return {
      ...f,
      acceptedRisk: ack,
    };
  });
}

export function computeAuditCounts(findings: AuditFinding[]): AuditRunCounts {
  let crit = 0;
  let warn = 0;
  let pass = 0;
  let info = 0;
  let accepted = 0;

  for (const f of findings) {
    if (f.acceptedRisk) {
      accepted += 1;
      continue;
    }
    if (f.severity === 'crit') crit += 1;
    else if (f.severity === 'warn') warn += 1;
    else if (f.severity === 'pass') pass += 1;
    else info += 1;
  }

  return {
    crit,
    warn,
    pass,
    info,
    accepted,
    total: findings.length,
  };
}

export function computeAuditLayers(findings: AuditFinding[]): AuditLayerStatus[] {
  const meta: Array<{ id: AuditLayerId; label: string; subtitle: string }> = [
    { id: 'public-internet', label: 'Public Internet', subtitle: 'External TCP ingress probes' },
    { id: 'cloud-edge', label: 'Cloud / Edge', subtitle: 'VCN, cloud host & edge hardening' },
    { id: 'tailnet-mesh', label: 'Tailnet Mesh', subtitle: 'WireGuard ACLs & isolation rules' },
    { id: 'home-lan', label: 'Home LAN & Hosts', subtitle: 'UFW, SSH, listeners & containers' },
  ];

  return meta.map((m) => {
    const list = findings.filter((f) => f.layer === m.id);
    let critCount = 0;
    let warnCount = 0;
    let passCount = 0;
    let acceptedCount = 0;
    for (const f of list) {
      if (f.acceptedRisk) acceptedCount += 1;
      else if (f.severity === 'crit') critCount += 1;
      else if (f.severity === 'warn') warnCount += 1;
      else if (f.severity === 'pass') passCount += 1;
    }

    const status: AuditLayerStatus['status'] =
      critCount > 0
        ? 'exposed'
        : warnCount > 0
          ? 'warning'
          : passCount > 0 || acceptedCount > 0
            ? 'verified'
            : 'unknown';

    return {
      ...m,
      status,
      critCount,
      warnCount,
      passCount,
      acceptedCount,
    };
  });
}

const SEVERITY_RANK: Record<AuditSeverity, number> = {
  crit: 3,
  warn: 2,
  info: 1,
  pass: 0,
};

export function computeNodeSummaries(
  config: HomelabConfig,
  findings: AuditFinding[],
  unreachableNodeIds: Set<string>,
  checkedAt: string,
): AuditNodeSummary[] {
  const summaries: AuditNodeSummary[] = config.servers.map((srv) => {
    const nodeFindings = findings.filter((f) => f.nodeId === srv.id);
    const categories: Partial<Record<AuditCategory, AuditSeverity>> = {};
    const counts = { crit: 0, warn: 0, pass: 0, info: 0, accepted: 0 };

    for (const f of nodeFindings) {
      if (f.acceptedRisk) {
        counts.accepted += 1;
      } else {
        counts[f.severity] += 1;
      }
      const effectiveSev: AuditSeverity = f.acceptedRisk ? 'pass' : f.severity;
      const cur = categories[f.category];
      if (!cur || SEVERITY_RANK[effectiveSev] > SEVERITY_RANK[cur]) {
        categories[f.category] = effectiveSev;
      }
    }

    return {
      nodeId: srv.id,
      nodeLabel: srv.name,
      role: srv.role,
      reachable: !unreachableNodeIds.has(srv.id),
      counts,
      categories,
      checkedAt,
    };
  });

  // Add Cloud Control Plane card if external/cloud findings exist
  const cloudPlaneFindings = findings.filter(
    (f) => f.nodeId === 'cloud-control-plane' || (!f.nodeId && f.category === 'cloud'),
  );
  if (cloudPlaneFindings.length > 0) {
    const counts = { crit: 0, warn: 0, pass: 0, info: 0, accepted: 0 };
    const categories: Partial<Record<AuditCategory, AuditSeverity>> = {};
    for (const f of cloudPlaneFindings) {
      if (f.acceptedRisk) counts.accepted += 1;
      else counts[f.severity] += 1;
      const eff: AuditSeverity = f.acceptedRisk ? 'pass' : f.severity;
      const cur = categories[f.category];
      if (!cur || SEVERITY_RANK[eff] > SEVERITY_RANK[cur]) categories[f.category] = eff;
    }
    summaries.push({
      nodeId: 'cloud-control-plane',
      nodeLabel: 'Cloud Control Plane',
      role: 'VCN, Storage & External Checks',
      reachable: true,
      counts,
      categories,
      checkedAt,
    });
  }

  return summaries;
}

export function computeAuditDiff(
  currentFindings: AuditFinding[],
  previousRun?: {
    runId: string;
    counts: AuditRunCounts;
    findings?: AuditFinding[];
    failingList?: Array<{ id: string; title: string; nodeLabel: string; severity: AuditSeverity }>;
    allIds?: string[];
  },
): { findingsWithDrift: AuditFinding[]; diff?: AuditRunDiff } {
  if (!previousRun) {
    return { findingsWithDrift: currentFindings };
  }

  const prevFailing =
    previousRun.failingList ??
    (previousRun.findings || [])
      .filter((f) => !f.acceptedRisk && (f.severity === 'crit' || f.severity === 'warn'))
      .map((f) => ({ id: f.id, title: f.title, nodeLabel: f.nodeLabel, severity: f.severity }));

  const prevFailingIds = new Set(prevFailing.map((f) => f.id));
  const prevAllIds = new Set(
    previousRun.allIds ?? (previousRun.findings || []).map((f) => f.id),
  );

  const currFailing = currentFindings.filter(
    (f) => !f.acceptedRisk && (f.severity === 'crit' || f.severity === 'warn'),
  );
  const currFailingIds = new Set(currFailing.map((f) => f.id));

  const newItems = currFailing.filter((f) => !prevFailingIds.has(f.id));
  const resolvedItems = prevFailing.filter((f) => !currFailingIds.has(f.id));
  const currCounts = computeAuditCounts(currentFindings);

  const findingsWithDrift = currentFindings.map((f) => {
    if (f.severity !== 'crit' && f.severity !== 'warn') return f;
    return {
      ...f,
      drift: prevAllIds.has(f.id) ? ('persisting' as const) : ('new' as const),
    };
  });

  return {
    findingsWithDrift,
    diff: {
      previousRunId: previousRun.runId,
      resolvedIds: resolvedItems.map((r) => r.id),
      newIds: newItems.map((n) => n.id),
      resolvedTitles: resolvedItems.map((r) => ({
        id: r.id,
        title: r.title,
        nodeLabel: r.nodeLabel,
        severity: r.severity,
      })),
      newTitles: newItems.map((n) => ({
        id: n.id,
        title: n.title,
        nodeLabel: n.nodeLabel,
        severity: n.severity,
      })),
      deltaCrit: currCounts.crit - previousRun.counts.crit,
      deltaWarn: currCounts.warn - previousRun.counts.warn,
      deltaPass: currCounts.pass - previousRun.counts.pass,
    },
  };
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

export function loadLatestAuditResult(
  config: HomelabConfig,
  dataDir = resolveAuditDataDir(),
): AuditRunResult | null {
  const base =
    ephemeralLatestRun ??
    readJsonSafe<AuditRunResult | null>(path.join(dataDir, 'audit-latest.json'), null);
  if (!base) return null;
  const uiAcks = loadUiAcks(dataDir);
  const findings = applyAcceptedRisks(
    base.findings,
    config.securityAudit?.acceptedRisks || [],
    uiAcks,
  );
  return {
    ...base,
    findings,
    counts: computeAuditCounts(findings),
    layers: computeAuditLayers(findings),
    nodeSummaries: computeNodeSummaries(
      config,
      findings,
      new Set(base.nodeSummaries.filter((n) => !n.reachable).map((n) => n.nodeId)),
      base.finishedAt,
    ),
  };
}

export function loadAuditHistory(dataDir = resolveAuditDataDir()): AuditHistoryEntry[] {
  const stored = readJsonSafe<StoredHistoryFile>(path.join(dataDir, 'audit-history.json'), {
    entries: [],
  });
  return Array.isArray(stored.entries) ? stored.entries : [];
}

export function reevaluateStoredAuditAcks(
  config: HomelabConfig,
  dataDir = resolveAuditDataDir(),
): AuditRunResult | null {
  const latest = loadLatestAuditResult(config, dataDir);
  if (!latest) return null;
  if (!isReadOnlyMode()) {
    writeJsonSafe(path.join(dataDir, 'audit-latest.json'), latest);
  } else {
    ephemeralLatestRun = latest;
  }
  return latest;
}

export async function runSecurityAudit(
  config: HomelabConfig,
  options: {
    req?: AuditRunRequest;
    containers?: ContainerInfo[];
    dataDir?: string;
  } = {},
): Promise<AuditRunResult> {
  if (activeRunId) {
    throw new AuditRunInProgressError(activeRunId);
  }

  const runId = `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  activeRunId = runId;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const dataDir = options.dataDir || resolveAuditDataDir();

  try {
    const auditCfg = config.securityAudit || {};
    const checksCfg = auditCfg.checks || {};
    const enableCat = (cat: AuditCategory): boolean => {
      if (options.req?.categories && options.req.categories.length > 0) {
        if (!options.req.categories.includes(cat)) return false;
      }
      switch (cat) {
        case 'firewall':
          return checksCfg.firewall !== false;
        case 'ssh':
          return checksCfg.ssh !== false;
        case 'listeners':
          return checksCfg.listeners !== false;
        case 'docker':
          return checksCfg.docker !== false;
        case 'mesh-isolation':
          return checksCfg.meshIsolation !== false;
        case 'public-exposure':
          return checksCfg.publicExposure !== false;
        case 'cloud':
          return checksCfg.externalProviders !== false;
      }
    };

    const filterNodeIds =
      options.req?.nodeIds && options.req.nodeIds.length > 0
        ? new Set(options.req.nodeIds)
        : undefined;
    const isPartialRun = Boolean(filterNodeIds || (options.req?.categories && options.req.categories.length > 0));

    const targetServers = config.servers.filter((s) => !filterNodeIds || filterNodeIds.has(s.id));
    const unreachableNodes = new Set<string>();
    const freshFindings: AuditFinding[] = [];

    // Run per-node checks concurrently with cap of 3
    await mapLimit(targetServers, 3, async (server: ServerConfig) => {
      const override = auditCfg.nodeOverrides?.[server.id];
      const layer = getAuditLayerForNode(server);

      let hasWildcardIpv6Listeners = false;
      let listenersResult: Awaited<ReturnType<typeof runListenersCheck>> | null = null;
      let hostUnreachable = false;

      if (enableCat('listeners')) {
        try {
          listenersResult = await runListenersCheck(server, override);
          hasWildcardIpv6Listeners = listenersResult.hasWildcardIpv6Listeners;
        } catch (err) {
          hostUnreachable = true;
          unreachableNodes.add(server.id);
          const reason = err instanceof Error ? err.message : String(err);
          freshFindings.push({
            id: `${server.id}:listeners:error`,
            nodeId: server.id,
            nodeLabel: server.name,
            category: 'listeners',
            layer,
            severity: 'warn',
            title: `Audit could not reach ${server.name}`,
            summary: `${reason}. Listener, firewall and SSH checks were skipped, so no posture is inferred for this host.`,
            evidence: reason,
            checkedAt: new Date().toISOString(),
          });
        }
      }

      // Host-command checks share the listener probe's transport; once it has failed, retrying
      // would only add further timeouts and duplicate errors.
      const [fwRes, sshRes, dockerRes] = await Promise.allSettled([
        enableCat('firewall') && !hostUnreachable
          ? runFirewallCheck(server, hasWildcardIpv6Listeners, override)
          : Promise.resolve([]),
        enableCat('ssh') && !hostUnreachable ? runSshHardeningCheck(server, override) : Promise.resolve([]),
        enableCat('docker')
          ? runDockerSecurityCheck(server, options.containers || [], override)
          : Promise.resolve([]),
      ]);

      if (listenersResult) {
        const fwConfirmedActive =
          fwRes.status === 'fulfilled' &&
          fwRes.value.some(
            (f) =>
              f.severity === 'pass' ||
              f.id.endsWith(':firewall:ipv6-unconfirmed') ||
              f.id.endsWith(':firewall:public-ipv6-missing'),
          ) &&
          !fwRes.value.some((f) => f.id.endsWith(':firewall:inactive'));

        if (fwConfirmedActive && listenersResult.ssRaw !== undefined) {
          const reEvaluated = evaluateListeners({
            serverId: server.id,
            nodeLabel: server.name,
            layer,
            ssRaw: listenersResult.ssRaw,
            override,
            isFirewallConfirmedActive: true,
            checkedAt: listenersResult.checkedAt || new Date().toISOString(),
          });
          freshFindings.push(...reEvaluated.findings);
        } else {
          freshFindings.push(...listenersResult.findings);
        }
      }

      const pushSettled = (res: PromiseSettledResult<AuditFinding[]>, cat: AuditCategory) => {
        if (res.status === 'fulfilled') {
          freshFindings.push(...res.value);
        } else {
          unreachableNodes.add(server.id);
          freshFindings.push({
            id: `${server.id}:${cat}:error`,
            nodeId: server.id,
            nodeLabel: server.name,
            category: cat,
            layer,
            severity: 'warn',
            title: `${cat.toUpperCase()} check unreachable on ${server.name}`,
            summary: res.reason instanceof Error ? res.reason.message : String(res.reason),
            checkedAt: new Date().toISOString(),
          });
        }
      };

      pushSettled(fwRes, 'firewall');
      pushSettled(sshRes, 'ssh');
      pushSettled(dockerRes, 'docker');
    });

    // Cross-node & perimeter checks
    const [isoRes, pubRes, extRes] = await Promise.allSettled([
      enableCat('mesh-isolation') ? runMeshIsolationChecks(config, filterNodeIds) : Promise.resolve([]),
      enableCat('public-exposure') ? runPublicExposureChecks(config, filterNodeIds) : Promise.resolve([]),
      enableCat('cloud') && (!filterNodeIds || filterNodeIds.has('cloud-control-plane'))
        ? runExternalProviderChecks(config)
        : Promise.resolve([]),
    ]);

    if (isoRes.status === 'fulfilled') freshFindings.push(...isoRes.value);
    if (pubRes.status === 'fulfilled') freshFindings.push(...pubRes.value);
    if (extRes.status === 'fulfilled') freshFindings.push(...extRes.value);

    const prevLatest = loadLatestAuditResult(config, dataDir);
    let combinedFindings = freshFindings;
    if (isPartialRun && prevLatest) {
      const kept = prevLatest.findings.filter((prev) => {
        const nodeMatches = !filterNodeIds || (prev.nodeId && filterNodeIds.has(prev.nodeId));
        const catMatches =
          !options.req?.categories ||
          options.req.categories.length === 0 ||
          options.req.categories.includes(prev.category);
        return !(nodeMatches && catMatches);
      });
      combinedFindings = [...kept, ...freshFindings];
    }

    const uiAcks = loadUiAcks(dataDir);
    const ackedFindings = applyAcceptedRisks(
      combinedFindings,
      auditCfg.acceptedRisks || [],
      uiAcks,
    );

    const storedHist = readJsonSafe<StoredHistoryFile>(path.join(dataDir, 'audit-history.json'), {
      entries: [],
    });
    const prevHistEntry = storedHist.entries[0];
    const prevSnapshotForDiff = prevLatest
      ? {
          runId: prevLatest.runId,
          counts: prevLatest.counts,
          findings: prevLatest.findings,
        }
      : prevHistEntry
        ? {
            runId: prevHistEntry.runId,
            counts: prevHistEntry.counts,
            failingList: storedHist.lastFailing,
            allIds: storedHist.lastAllIds,
          }
        : undefined;

    const { findingsWithDrift, diff } = computeAuditDiff(ackedFindings, prevSnapshotForDiff);

    // Sort findings by severity (crit -> warn -> info -> pass), unaccepted before accepted
    const sortedFindings = [...findingsWithDrift].sort((a, b) => {
      if (Boolean(a.acceptedRisk) !== Boolean(b.acceptedRisk)) {
        return a.acceptedRisk ? 1 : -1;
      }
      return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    });

    const finishedAt = new Date().toISOString();
    const durationMs = Math.max(1, Date.now() - startedMs);
    const counts = computeAuditCounts(sortedFindings);
    const layers = computeAuditLayers(sortedFindings);
    const nodeSummaries = computeNodeSummaries(config, sortedFindings, unreachableNodes, finishedAt);

    const result: AuditRunResult = {
      runId,
      startedAt,
      finishedAt,
      durationMs,
      mode: 'live',
      counts,
      layers,
      nodeSummaries,
      findings: sortedFindings,
      diff,
    };

    if (isReadOnlyMode()) {
      ephemeralLatestRun = result;
    } else {
      const maxHistory = Math.min(100, Math.max(1, auditCfg.maxHistory ?? 20));
      const newEntry: AuditHistoryEntry = {
        runId,
        startedAt,
        finishedAt,
        durationMs,
        mode: 'live',
        counts,
        diff,
      };
      const nextEntries = [newEntry, ...storedHist.entries].slice(0, maxHistory);
      const nextHistory: StoredHistoryFile = {
        entries: nextEntries,
        lastFailing: sortedFindings
          .filter((f) => !f.acceptedRisk && (f.severity === 'crit' || f.severity === 'warn'))
          .map((f) => ({ id: f.id, title: f.title, nodeLabel: f.nodeLabel, severity: f.severity })),
        lastAllIds: sortedFindings.map((f) => f.id),
      };
      writeJsonSafe(path.join(dataDir, 'audit-latest.json'), result);
      writeJsonSafe(path.join(dataDir, 'audit-history.json'), nextHistory);
    }

    return result;
  } finally {
    activeRunId = null;
  }
}
