import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express } from 'express';
import type { HomelabConfig } from '../shared/types.js';
import { createDockerClient, TelemetryService } from './collectors.js';
import { loadHomelabConfig, sanitizeConfig } from './config.js';
import { buildDemoLogs } from './demoData.js';
import { DockerStreamDemuxer } from './dockerDemux.js';
import { downloadServerFile, listServerFiles, readServerFile } from './files.js';
import { getConfiguredSecretKeys, saveSecrets } from './secrets.js';
import { execSshCommand } from './sshClient.js';
import { attachWebSockets, CONTAINER_NAME_RE, verifyTerminalPin } from './wsHandlers.js';

export interface AppRuntime {
  app: Express;
  telemetry: TelemetryService;
  config: HomelabConfig;
}

export function createAppRuntime(loaded = loadHomelabConfig()): AppRuntime {
  const { config } = loaded;
  const telemetry = new TelemetryService(config);
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'sethihomelab', demoMode: telemetry.isDemoMode() });
  });

  app.get('/api/config', (_req, res) => {
    const pinRequired = Boolean(process.env.HOMELAB_TERMINAL_PIN);
    res.json(sanitizeConfig(config, pinRequired, telemetry.isDemoMode()));
  });

  app.post('/api/mode', (req, res) => {
    const { demoMode } = req.body as { demoMode?: boolean };
    if (typeof demoMode !== 'boolean') {
      res.status(400).json({ error: 'demoMode boolean required' });
      return;
    }
    telemetry.setDemoMode(demoMode);
    res.json({ demoMode: telemetry.isDemoMode() });
  });

  app.post('/api/poll-interval', (req, res) => {
    const { intervalMs } = req.body as { intervalMs?: number };
    if (typeof intervalMs !== 'number' || Number.isNaN(intervalMs)) {
      res.status(400).json({ error: 'intervalMs number required' });
      return;
    }
    telemetry.setPollIntervalMs(intervalMs);
    res.json({ ok: true });
  });

  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendSnapshot = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    void telemetry.getOverview().then(sendSnapshot).catch(() => {});
    const unsub = telemetry.subscribe(sendSnapshot);
    const keepAlive = setInterval(() => res.write(': keepalive\n\n'), 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsub();
    });
  });

  app.post('/api/pin/verify', (req, res) => {
    const { pin } = req.body as { pin?: string };
    res.json({ valid: verifyTerminalPin(pin) });
  });

  app.post('/api/secrets', async (req, res) => {
    try {
      const body = req.body as Record<string, string>;
      saveSecrets(body || {});
      await telemetry.getOverview(true);
      res.json({ ok: true, configuredSecretKeys: getConfiguredSecretKeys() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/overview', async (req, res) => {
    try {
      const refresh = req.query.refresh === '1';
      const data = await telemetry.getOverview(refresh);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/updates/check', async (_req, res) => {
    try {
      const data = await telemetry.refreshUpdates();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/logs/:serverId/:container', async (req, res) => {
    const { serverId, container } = req.params;
    const tail = Math.min(1000, Math.max(10, Number(req.query.tail) || 150));
    const server = config.servers.find((s) => s.id === serverId);

    if (!server || !CONTAINER_NAME_RE.test(container)) {
      res.status(400).json({ error: 'Invalid serverId or container name' });
      return;
    }

    if (telemetry.isDemoMode()) {
      res.json({ lines: buildDemoLogs(container, serverId), source: 'demo' });
      return;
    }

    const docker = createDockerClient(server);
    if (docker) {
      try {
        const raw = (await docker.getContainer(container).logs({
          follow: false,
          stdout: true,
          stderr: true,
          tail,
          timestamps: true,
        })) as unknown as Buffer;
        const demuxer = new DockerStreamDemuxer();
        const chunks = demuxer.push(Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
        const rest = demuxer.flush();
        if (rest) chunks.push(rest);
        const lines = chunks.join('').split(/\r?\n/).filter(Boolean);
        res.json({ lines, source: 'docker-api' });
        return;
      } catch {
        // Fallback to SSH if socket-proxy blocks /logs
      }
    }

    if (server.ssh?.enabled) {
      try {
        const out = await execSshCommand(
          server,
          `docker logs --tail ${tail} --timestamps ${container} 2>&1`,
          7000,
        );
        res.json({ lines: out.split(/\r?\n/).filter(Boolean), source: 'ssh' });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    res.status(503).json({ error: 'No log transport available for this server' });
  });

  const requireFilePin = (req: express.Request, res: express.Response): boolean => {
    const pin = req.get('x-terminal-pin') ?? (typeof req.query.pin === 'string' ? req.query.pin : undefined);
    if (!verifyTerminalPin(pin)) {
      res.status(401).json({ error: 'Terminal PIN required' });
      return false;
    }
    return true;
  };

  app.get('/api/files/list', async (req, res) => {
    if (!requireFilePin(req, res)) return;
    const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : '';
    const rawPath = typeof req.query.path === 'string' ? req.query.path : undefined;
    const server = config.servers.find((s) => s.id === serverId);
    if (!server) {
      res.status(400).json({ error: 'Unknown serverId' });
      return;
    }
    try {
      const payload = await listServerFiles(config, server, rawPath, telemetry.isDemoMode());
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/files/read', async (req, res) => {
    if (!requireFilePin(req, res)) return;
    const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : '';
    const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
    const server = config.servers.find((s) => s.id === serverId);
    if (!server || !rawPath.trim()) {
      res.status(400).json({ error: 'serverId and path are required' });
      return;
    }
    try {
      const payload = await readServerFile(config, server, rawPath, telemetry.isDemoMode());
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/files/download', async (req, res) => {
    if (!requireFilePin(req, res)) return;
    const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : '';
    const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
    const inline = req.query.inline === '1';
    const server = config.servers.find((s) => s.id === serverId);
    if (!server || !rawPath.trim()) {
      res.status(400).json({ error: 'serverId and path are required' });
      return;
    }
    try {
      const file = await downloadServerFile(config, server, rawPath, telemetry.isDemoMode());
      const safeName = file.name.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      );
      res.send(file.data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  const clientDist = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return { app, telemetry, config };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const loaded = loadHomelabConfig();
  const { app, telemetry, config } = createAppRuntime(loaded);
  const port = Number(process.env.PORT) || 3000;
  const server = http.createServer(app);

  attachWebSockets(server, config, telemetry);
  telemetry.startPolling();

  server.listen(port, '0.0.0.0', () => {
    console.log(
      `[sethihomelab] listening on http://0.0.0.0:${port} (config: ${loaded.configPath}, mode: ${telemetry.isDemoMode() ? 'demo' : 'live'})`,
    );
  });

  const shutdown = () => {
    telemetry.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
