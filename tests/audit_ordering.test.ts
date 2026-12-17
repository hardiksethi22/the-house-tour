import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUDIT_SEVERITY_RANK, sortAuditFindings } from '../shared/audit.js';
import type { AuditFinding, AuditRunResult } from '../shared/types.js';
import { buildDemoAuditLatest } from '../server/collectors/securityAudit/demo.js';
import { loadLatestAuditResult, saveUiAck } from '../server/collectors/securityAudit/runner.js';
import { buildStaticDemoAuditLatest, STATIC_DEMO_CONFIG } from '../client/src/utils/staticDemo.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';

type Ordered = Pick<AuditFinding, 'severity' | 'acceptedRisk'>;

/** Open findings first (crit → warn → info → pass), then accepted risks in the same severity order. */
function expectDisplayOrder(findings: readonly Ordered[]) {
  const keys = findings.map((f) => [f.acceptedRisk ? 1 : 0, -AUDIT_SEVERITY_RANK[f.severity]] as const);
  for (let i = 1; i < keys.length; i++) {
    const [prevAccepted, prevRank] = keys[i - 1];
    const [accepted, rank] = keys[i];
    expect(accepted > prevAccepted || (accepted === prevAccepted && rank >= prevRank), `finding #${i}`).toBe(true);
  }
}

function finding(id: string, severity: AuditFinding['severity'], accepted = false): AuditFinding {
  return {
    id,
    nodeId: 'n1',
    nodeLabel: 'node-1',
    category: 'ssh',
    layer: 'home-lan',
    severity,
    title: id,
    summary: id,
    checkedAt: '2026-01-01T00:00:00.000Z',
    ...(accepted ? { acceptedRisk: { reason: 'known', source: 'config' as const } } : {}),
  };
}

describe('audit finding display order', () => {
  it('puts open problems first and keeps run order within a group', () => {
    const sorted = sortAuditFindings([
      finding('pass-1', 'pass'),
      finding('warn-accepted', 'warn', true),
      finding('info-1', 'info'),
      finding('warn-1', 'warn'),
      finding('crit-accepted', 'crit', true),
      finding('crit-1', 'crit'),
      finding('warn-2', 'warn'),
      finding('pass-2', 'pass'),
    ]);
    expect(sorted.map((f) => f.id)).toEqual([
      'crit-1',
      'warn-1',
      'warn-2',
      'info-1',
      'pass-1',
      'pass-2',
      'crit-accepted',
      'warn-accepted',
    ]);
  });

  it('does not mutate its input', () => {
    const input = [finding('a', 'pass'), finding('b', 'crit')];
    sortAuditFindings(input);
    expect(input.map((f) => f.id)).toEqual(['a', 'b']);
  });

  it('orders the server demo audit', () => {
    const cfg = makeHomelabConfig({
      servers: ['cloud-node', 'home-node', 'edge-node'].map((id) => makeServerConfig({ id, metricsMode: 'ssh-linux' })),
    });
    const { findings } = buildDemoAuditLatest(cfg);
    expect(findings.some((f) => f.severity !== 'pass')).toBe(true);
    expectDisplayOrder(findings);
  });

  it('orders the static demo audit, including after a risk is accepted', () => {
    const before = buildStaticDemoAuditLatest(STATIC_DEMO_CONFIG).findings;
    expectDisplayOrder(before);
    const open = before.find((f) => !f.acceptedRisk && f.severity !== 'pass');
    expect(open).toBeDefined();

    const after = buildStaticDemoAuditLatest(STATIC_DEMO_CONFIG, { [open!.id]: { reason: 'tracked elsewhere' } }).findings;
    expectDisplayOrder(after);
    expect(after.findIndex((f) => f.id === open!.id)).toBeGreaterThan(after.findIndex((f) => f.severity === 'pass'));
  });

  it('re-sorts a stored live result when an acknowledgement changes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htt-audit-order-'));
    try {
      const stored: AuditRunResult = {
        runId: 'audit-1',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:01.000Z',
        durationMs: 1000,
        mode: 'live',
        counts: { crit: 1, warn: 1, pass: 1, info: 0, accepted: 0, total: 3 },
        layers: [],
        nodeSummaries: [],
        findings: [finding('n1:crit', 'crit'), finding('n1:warn', 'warn'), finding('n1:pass', 'pass')],
      };
      fs.writeFileSync(path.join(dir, 'audit-latest.json'), JSON.stringify(stored));
      const cfg = makeHomelabConfig({ servers: [makeServerConfig({ id: 'n1', metricsMode: 'ssh-linux' })] });

      saveUiAck({ findingId: 'n1:crit', reason: 'compensating control' }, dir);
      const latest = loadLatestAuditResult(cfg, dir);
      expect(latest?.findings.map((f) => f.id)).toEqual(['n1:warn', 'n1:pass', 'n1:crit']);
      expect(latest?.counts).toMatchObject({ crit: 0, warn: 1, accepted: 1 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
