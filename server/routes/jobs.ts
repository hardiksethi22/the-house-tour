import type { Express, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { HomelabConfig } from '../../shared/types.js';
import { isValidCronSchedule } from '../../shared/jobs.js';
import { isReadOnlyMode } from '../auth.js';
import { buildDemoJobLogs, buildDemoJobScript, buildDemoJobsSnapshot } from '../demoData.js';
import {
  collectJobsSnapshot,
  createCronJob,
  isSafeScriptPath,
  isValidCronId,
  isValidSystemdUnit,
  performJobAction,
  readJobLogs,
  readJobScript,
  slugifyJobName,
  updateCronJob,
  writeJobScript,
} from '../jobs.js';
import { NodeIdSchema } from '../validation.js';

const CreateJobSchema = z
  .object({
    serverId: NodeIdSchema,
    name: z.string().trim().min(1).max(80),
    schedule: z.string().trim().refine(isValidCronSchedule, 'Invalid cron schedule'),
    command: z.string().trim().max(1024).default(''),
    scriptContent: z.string().max(64 * 1024).optional(),
    scriptLanguage: z.enum(['bash', 'python', 'sh', 'node']).optional(),
    description: z.string().trim().max(240).optional(),
    logFile: z.string().trim().max(256).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((d) => Boolean(d.command.trim() || d.scriptContent?.trim()), {
    message: 'Provide either a command or script content',
  });

const ScriptSaveSchema = z.object({
  serverId: NodeIdSchema,
  path: z.string().trim().max(256).optional(),
  jobName: z.string().trim().max(80).optional(),
  cronId: z.string().trim().max(64).optional(),
  content: z.string().min(1).max(64 * 1024),
  language: z.enum(['bash', 'python', 'sh', 'node']).optional(),
});

const UpdateJobSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  schedule: z.string().trim().refine(isValidCronSchedule, 'Invalid cron schedule').optional(),
  command: z.string().trim().min(1).max(1024).optional(),
  description: z.string().trim().max(240).optional(),
  logFile: z.string().trim().max(256).optional(),
  enabled: z.boolean().optional(),
});

const JobActionSchema = z.object({
  serverId: NodeIdSchema,
  kind: z.enum(['systemd-timer', 'cron']),
  target: z.string().trim().min(1).max(128),
  action: z.enum(['trigger', 'stop', 'enable', 'disable', 'delete']),
});

function formatErr(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > 500 ? `${msg.slice(0, 500)}…` : msg;
}

export function registerJobsRoutes(
  app: Express,
  config: HomelabConfig,
  isReqDemo: (req: Request) => boolean,
  requireFilePin: (req: Request, res: Response) => boolean,
  mutationLimiter?: RequestHandler,
): void {
  const limitMutation: RequestHandler = mutationLimiter ?? ((_req, _res, next) => next());

  app.get('/api/jobs', async (req, res) => {
    try {
      if (isReqDemo(req)) {
        res.json(buildDemoJobsSnapshot(config));
        return;
      }
      const snapshot = await collectJobsSnapshot(config);
      res.json(snapshot);
    } catch (err) {
      res.status(500).json({ error: formatErr(err) });
    }
  });

  app.get('/api/jobs/logs', async (req, res) => {
    if (!requireFilePin(req, res)) return;
    const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : '';
    const kind = req.query.kind === 'systemd-timer' || req.query.kind === 'cron' ? req.query.kind : null;
    const target = typeof req.query.target === 'string' ? req.query.target.trim() : '';
    const tail = Math.min(1000, Math.max(20, Number(req.query.tail) || 200));

    if (!serverId || !kind || !target) {
      res.status(400).json({ error: 'serverId, kind, and target are required' });
      return;
    }
    if (kind === 'systemd-timer' && !isValidSystemdUnit(target)) {
      res.status(400).json({ error: 'Invalid systemd unit name' });
      return;
    }
    if (kind === 'cron' && !isValidCronId(target)) {
      res.status(400).json({ error: 'Invalid cron job identifier' });
      return;
    }

    if (isReqDemo(req)) {
      res.json(buildDemoJobLogs(`${serverId}:${kind}:${target}`, target, kind));
      return;
    }

    try {
      const logs = await readJobLogs(config, serverId, kind, target, tail);
      res.json(logs);
    } catch (err) {
      res.status(502).json({ error: formatErr(err) });
    }
  });

  app.get('/api/jobs/script', async (req, res) => {
    if (!requireFilePin(req, res)) return;
    const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : '';
    const scriptPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : '';
    if (!serverId || !scriptPath) {
      res.status(400).json({ error: 'serverId and path are required' });
      return;
    }
    if (!isSafeScriptPath(scriptPath)) {
      res.status(400).json({ error: 'Unsafe script path' });
      return;
    }
    if (isReqDemo(req)) {
      res.json(buildDemoJobScript(serverId, scriptPath, jobId));
      return;
    }
    try {
      const script = await readJobScript(config, serverId, scriptPath, jobId);
      res.json(script);
    } catch (err) {
      res.status(502).json({ error: formatErr(err) });
    }
  });

  app.put('/api/jobs/script', limitMutation, async (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Script editing is disabled in READ_ONLY mode' });
      return;
    }
    if (!requireFilePin(req, res)) return;
    const parsed = ScriptSaveSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid script payload' });
      return;
    }
    const { serverId, path: rawPath, jobName, content, language } = parsed.data;
    const ext = language === 'python' ? 'py' : language === 'node' ? 'mjs' : 'sh';
    const targetPath =
      rawPath || `$HOME/.local/state/house-tour-jobs/scripts/${slugifyJobName(jobName || 'custom-job')}.${ext}`;
    if (!isSafeScriptPath(targetPath)) {
      res.status(400).json({ error: 'Unsafe script path' });
      return;
    }
    if (isReqDemo(req)) {
      res.json({ ok: true, demoMode: true, path: targetPath, bytes: Buffer.byteLength(content, 'utf8') });
      return;
    }
    try {
      const saved = await writeJobScript(config, serverId, targetPath, content);
      res.json({ ok: true, ...saved });
    } catch (err) {
      const msg = formatErr(err);
      res.status(/permission|symlink/i.test(msg) ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/jobs', limitMutation, async (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Job creation is disabled in READ_ONLY mode' });
      return;
    }
    if (!requireFilePin(req, res)) return;
    const parsed = CreateJobSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job payload' });
      return;
    }
    if (isReqDemo(req)) {
      res.json({
        ok: true,
        demoMode: true,
        job: {
          id: `${parsed.data.serverId}:cron:${parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          serverId: parsed.data.serverId,
          serverName: config.servers.find((s) => s.id === parsed.data.serverId)?.name || parsed.data.serverId,
          name: parsed.data.name,
          kind: 'cron',
          scope: 'user',
          schedule: parsed.data.schedule,
          command: parsed.data.command,
          target: parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36) || 'demo-job',
          enabled: parsed.data.enabled !== false,
          status: parsed.data.enabled === false ? 'disabled' : 'active',
          isSystem: false,
          managedByUi: true,
          logFile: parsed.data.logFile || undefined,
          description: parsed.data.description || undefined,
        },
      });
      return;
    }
    try {
      const job = await createCronJob(config, parsed.data);
      const snapshot = await collectJobsSnapshot(config);
      res.status(201).json({ ok: true, job, snapshot });
    } catch (err) {
      const msg = formatErr(err);
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.patch('/api/jobs/:serverId/:cronId', limitMutation, async (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Job updates are disabled in READ_ONLY mode' });
      return;
    }
    if (!requireFilePin(req, res)) return;
    const serverId = typeof req.params.serverId === 'string' ? req.params.serverId : '';
    const cronId = typeof req.params.cronId === 'string' ? req.params.cronId : '';
    if (!serverId || !isValidCronId(cronId)) {
      res.status(400).json({ error: 'Invalid cron job identifier' });
      return;
    }
    const parsed = UpdateJobSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
      return;
    }
    if (isReqDemo(req)) {
      res.json({ ok: true, demoMode: true });
      return;
    }
    try {
      const job = await updateCronJob(config, serverId, cronId, parsed.data);
      const snapshot = await collectJobsSnapshot(config);
      res.json({ ok: true, job, snapshot });
    } catch (err) {
      const msg = formatErr(err);
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/jobs/action', limitMutation, async (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Job actions are disabled in READ_ONLY mode' });
      return;
    }
    if (!requireFilePin(req, res)) return;
    const parsed = JobActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job action' });
      return;
    }
    const { serverId, kind, target, action } = parsed.data;
    if (kind === 'systemd-timer' && !isValidSystemdUnit(target)) {
      res.status(400).json({ error: 'Invalid systemd unit name' });
      return;
    }
    if (kind === 'cron' && !isValidCronId(target)) {
      res.status(400).json({ error: 'Invalid cron job identifier' });
      return;
    }
    if (isReqDemo(req)) {
      res.json({
        ok: true,
        demoMode: true,
        serverId,
        kind,
        target,
        action,
        message: `${action} simulated on ${target}`,
      });
      return;
    }
    try {
      const message = await performJobAction(config, serverId, kind, target, action);
      const snapshot = await collectJobsSnapshot(config);
      res.json({ ok: true, serverId, kind, target, action, message, snapshot });
    } catch (err) {
      const msg = formatErr(err);
      res.status(msg.includes('required') || msg.includes('disabled for safety') ? 403 : msg.includes('not found') ? 404 : 502).json({
        error: msg,
      });
    }
  });
}
