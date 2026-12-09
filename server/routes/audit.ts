import type { Express, Request } from 'express';
import { z } from 'zod';
import type { HomelabConfig } from '../../shared/types.js';
import { isReadOnlyMode } from '../auth.js';
import type { TelemetryService } from '../collectors.js';
import {
  ackDemoFinding,
  buildDemoAuditHistory,
  buildDemoAuditLatest,
  runDemoAudit,
  unackDemoFinding,
} from '../collectors/securityAudit/demo.js';
import {
  AuditRunInProgressError,
  loadAuditHistory,
  loadLatestAuditResult,
  reevaluateStoredAuditAcks,
  removeUiAck,
  runSecurityAudit,
  saveUiAck,
} from '../collectors/securityAudit/runner.js';
import { FindingIdSchema, NodeIdSchema } from '../validation.js';

const AuditCategoryEnum = z.enum([
  'firewall',
  'ssh',
  'listeners',
  'docker',
  'mesh-isolation',
  'public-exposure',
  'cloud',
]);

const AuditRunRequestSchema = z.object({
  nodeIds: z.array(NodeIdSchema).optional(),
  categories: z.array(AuditCategoryEnum).optional(),
});

const AuditAckRequestSchema = z.object({
  findingId: FindingIdSchema,
  reason: z.string().trim().min(3).max(500),
  expiresAt: z
    .string()
    .trim()
    .refine((v) => !v || !Number.isNaN(Date.parse(v)), {
      message: 'expiresAt must be a valid ISO date string',
    })
    .optional(),
});

export function registerAuditRoutes(
  app: Express,
  config: HomelabConfig,
  telemetry: TelemetryService,
  isReqDemo: (req: Request) => boolean,
): void {
  app.get('/api/audit', (req, res) => {
    try {
      if (isReqDemo(req)) {
        res.json(buildDemoAuditLatest(config));
        return;
      }
      const latest = loadLatestAuditResult(config);
      res.json(latest);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/audit/history', (req, res) => {
    try {
      if (isReqDemo(req)) {
        res.json(buildDemoAuditHistory(config));
        return;
      }
      const history = loadAuditHistory();
      const max = Math.min(100, Math.max(1, config.securityAudit?.maxHistory ?? 20));
      res.json(history.slice(0, max));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/audit/run', async (req, res) => {
    if (config.securityAudit?.enabled === false) {
      res.status(403).json({ error: 'Security Audit engine is disabled in configuration' });
      return;
    }

    const parsed = AuditRunRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid audit request',
      });
      return;
    }

    if (parsed.data.nodeIds) {
      for (const nid of parsed.data.nodeIds) {
        if (nid !== 'cloud-control-plane' && !config.servers.some((s) => s.id === nid)) {
          res.status(400).json({ error: `Unknown nodeId: ${nid}` });
          return;
        }
      }
    }

    try {
      if (isReqDemo(req)) {
        res.json(runDemoAudit(config, parsed.data));
        return;
      }

      const ov = await telemetry.getOverview().catch(() => null);
      const result = await runSecurityAudit(config, {
        req: parsed.data,
        containers: ov?.containers || [],
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AuditRunInProgressError) {
        res.status(409).json({
          error: err.message,
          activeRunId: err.activeRunId,
        });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/audit/ack', (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Risk acknowledgements disabled in READ_ONLY mode' });
      return;
    }

    const parsed = AuditAckRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid acknowledgement',
      });
      return;
    }

    const { findingId, reason, expiresAt } = parsed.data;
    const latest = isReqDemo(req) ? buildDemoAuditLatest(config) : loadLatestAuditResult(config);
    const existing = latest?.findings.find((f) => f.id === findingId);
    if (existing && existing.severity === 'pass') {
      res.status(400).json({ error: 'Cannot acknowledge a PASS finding' });
      return;
    }

    try {
      if (isReqDemo(req)) {
        ackDemoFinding({ findingId, reason, expiresAt });
        res.json({ ok: true, result: buildDemoAuditLatest(config) });
        return;
      }
      saveUiAck({ findingId, reason, expiresAt });
      const updated = reevaluateStoredAuditAcks(config);
      res.json({ ok: true, result: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/audit/ack/:findingId', (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Risk acknowledgements disabled in READ_ONLY mode' });
      return;
    }

    const parsedId = FindingIdSchema.safeParse(req.params.findingId);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid findingId' });
      return;
    }

    try {
      if (isReqDemo(req)) {
        unackDemoFinding(parsedId.data);
        res.json({ ok: true, result: buildDemoAuditLatest(config) });
        return;
      }
      removeUiAck(parsedId.data);
      const updated = reevaluateStoredAuditAcks(config);
      res.json({ ok: true, result: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
