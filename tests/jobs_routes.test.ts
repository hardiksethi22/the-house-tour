import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadHomelabConfig } from '../server/config.js';
import { registerJobsRoutes } from '../server/routes/jobs.js';

function createTestServer(demo = true, readOnly = false) {
  const prevReadOnly = process.env.READ_ONLY;
  const prevConfigPath = process.env.CONFIG_PATH;
  process.env.READ_ONLY = readOnly ? 'true' : 'false';
  process.env.CONFIG_PATH = path.resolve(process.cwd(), 'config/config.example.yaml');
  const app = express();
  app.use(express.json());
  const { config } = loadHomelabConfig();
  registerJobsRoutes(
    app,
    config,
    () => demo,
    (_req, res) => {
      if (readOnly) {
        res.status(403).json({ error: 'Disabled' });
        return false;
      }
      return true;
    },
  );
  const server = http.createServer(app);
  return {
    server,
    config,
    restoreEnv: () => {
      if (prevReadOnly === undefined) delete process.env.READ_ONLY;
      else process.env.READ_ONLY = prevReadOnly;
      if (prevConfigPath === undefined) delete process.env.CONFIG_PATH;
      else process.env.CONFIG_PATH = prevConfigPath;
    },
  };
}

async function reqJson(
  server: http.Server,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('registerJobsRoutes', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it('serves demo jobs, logs, scripts, and mutations safely', async () => {
    const ctx = createTestServer(true, false);
    await new Promise<void>((r) => ctx.server.listen(0, '127.0.0.1', r));
    cleanups.push(async () => {
      ctx.server.close();
      ctx.restoreEnv();
    });
    const serverId = ctx.config.servers[0].id;

    const list = await reqJson(ctx.server, 'GET', '/api/jobs');
    expect(list.status).toBe(200);
    expect(Array.isArray(list.json.jobs)).toBe(true);

    const badLogs = await reqJson(ctx.server, 'GET', '/api/jobs/logs?serverId=a&kind=cron&target=bad!id');
    expect(badLogs.status).toBe(400);

    const missingLogs = await reqJson(ctx.server, 'GET', '/api/jobs/logs');
    expect(missingLogs.status).toBe(400);

    const okLogs = await reqJson(
      ctx.server,
      'GET',
      `/api/jobs/logs?serverId=${encodeURIComponent(serverId)}&kind=systemd-timer&target=backup.timer&tail=50`,
    );
    expect(okLogs.status).toBe(200);
    expect(Array.isArray(okLogs.json.lines)).toBe(true);

    const badTimer = await reqJson(
      ctx.server,
      'GET',
      `/api/jobs/logs?serverId=${encodeURIComponent(serverId)}&kind=systemd-timer&target=../bad`,
    );
    expect(badTimer.status).toBe(400);

    const getScript = await reqJson(
      ctx.server,
      'GET',
      `/api/jobs/script?serverId=${encodeURIComponent(serverId)}&path=/usr/local/bin/backup.sh`,
    );
    expect(getScript.status).toBe(200);
    expect(typeof getScript.json.content).toBe('string');

    const badScript = await reqJson(
      ctx.server,
      'GET',
      `/api/jobs/script?serverId=${encodeURIComponent(serverId)}&path=relative/bad.sh`,
    );
    expect(badScript.status).toBe(400);

    const saveScript = await reqJson(ctx.server, 'PUT', '/api/jobs/script', {
      serverId,
      path: '/usr/local/bin/backup.sh',
      content: '#!/usr/bin/env bash\necho ok\n',
      language: 'bash',
    });
    expect(saveScript.status).toBe(200);
    expect(saveScript.json.ok).toBe(true);

    const badCreate = await reqJson(ctx.server, 'POST', '/api/jobs', {
      serverId,
      name: 'Invalid',
      schedule: 'not-cron',
      command: '',
    });
    expect(badCreate.status).toBe(400);

    const createCmd = await reqJson(ctx.server, 'POST', '/api/jobs', {
      serverId,
      name: 'Demo Backup',
      schedule: '0 3 * * *',
      command: '/usr/local/bin/backup.sh',
    });
    expect(createCmd.status).toBe(200);
    expect(createCmd.json.demoMode).toBe(true);

    const createScript = await reqJson(ctx.server, 'POST', '/api/jobs', {
      serverId,
      name: 'Demo Script',
      schedule: '*/15 * * * *',
      scriptContent: '#!/usr/bin/env python3\nprint("hi")\n',
      scriptLanguage: 'python',
    });
    expect(createScript.status).toBe(200);

    const badPatch = await reqJson(ctx.server, 'PATCH', `/api/jobs/${encodeURIComponent(serverId)}/bad!id`, {
      schedule: '0 4 * * *',
    });
    expect(badPatch.status).toBe(400);

    const okPatch = await reqJson(ctx.server, 'PATCH', `/api/jobs/${encodeURIComponent(serverId)}/demo-1`, {
      schedule: '0 4 * * *',
      enabled: false,
    });
    expect(okPatch.status).toBe(200);

    const badAction = await reqJson(ctx.server, 'POST', '/api/jobs/action', {
      serverId,
      kind: 'cron',
      target: 'bad!id',
      action: 'trigger',
    });
    expect(badAction.status).toBe(400);

    const okAction = await reqJson(ctx.server, 'POST', '/api/jobs/action', {
      serverId,
      kind: 'cron',
      target: 'demo-1',
      action: 'trigger',
    });
    expect(okAction.status).toBe(200);
    expect(okAction.json.ok).toBe(true);
  });

  it('rejects mutations in READ_ONLY mode and validates unknown server', async () => {
    const ctx = createTestServer(true, true);
    await new Promise<void>((r) => ctx.server.listen(0, '127.0.0.1', r));
    cleanups.push(async () => {
      ctx.server.close();
      ctx.restoreEnv();
    });

    const serverId = ctx.config.servers[0].id;
    expect((await reqJson(ctx.server, 'POST', '/api/jobs', { serverId, name: 'X', schedule: '0 1 * * *', command: 'echo ok' })).status).toBe(403);
    expect((await reqJson(ctx.server, 'PUT', '/api/jobs/script', { serverId, content: 'echo ok' })).status).toBe(403);
    expect((await reqJson(ctx.server, 'PATCH', `/api/jobs/${encodeURIComponent(serverId)}/demo-1`, { enabled: true })).status).toBe(403);
    expect((await reqJson(ctx.server, 'POST', '/api/jobs/action', { serverId, kind: 'cron', target: 'demo-1', action: 'trigger' })).status).toBe(403);

    const live = createTestServer(false, false);
    await new Promise<void>((r) => live.server.listen(0, '127.0.0.1', r));
    cleanups.push(async () => {
      live.server.close();
      live.restoreEnv();
    });
    expect(
      (await reqJson(live.server, 'GET', '/api/jobs/logs?serverId=nope&kind=cron&target=abc')).status,
    ).toBe(502);
    expect(
      (await reqJson(live.server, 'GET', '/api/jobs/script?serverId=nope&path=/usr/local/bin/a.sh')).status,
    ).toBe(502);
    expect(
      (await reqJson(live.server, 'POST', '/api/jobs/action', { serverId: 'nope', kind: 'cron', target: 'abc', action: 'trigger' })).status,
    ).toBe(404);
  });
});
