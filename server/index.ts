import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express } from 'express';
import type { HomelabConfig } from '../shared/types.js';
import {
  canSwitchLiveMode,
  createSessionToken,
  evaluateRequestAuth,
  getAdminPasswordHash,
  getAuthMode,
  getBindHost,
  isAllowedHost,
  isAllowedOrigin,
  isReadOnlyMode,
  SESSION_COOKIE_NAME,
  validateStartupSecurity,
  verifyPasswordHash,
} from './auth.js';
import { clearBeszelMetricsCache } from './beszelMetrics.js';
import { createDockerClient, TelemetryService } from './collectors.js';
import { loadHomelabConfig, sanitizeConfig } from './config.js';
import { buildDemoDiagnosticsReport, buildDemoLogs, buildDemoOverview } from './demoData.js';
import { getLatestDiagnosticsReport, runHomelabDiagnostics } from './diagnostics.js';
import { DockerStreamDemuxer } from './dockerDemux.js';
import {
  downloadServerFile,
  listServerFiles,
  MAX_UPLOAD_BYTES,
  readServerFile,
  SensitiveFileAccessError,
  uploadServerFile,
  validateUploadFilename,
} from './files.js';
import { clearWudCache } from './imageUpdates.js';
import { getAuthRateLimiterForRuntime, getClientRateLimitIp } from './rateLimit.js';
import { getConfiguredSecretKeys, getEnvSecretKeys, saveSecrets } from './secrets.js';
import { execSshCommand, setSshClusterServers } from './sshClient.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerTailmeshRoutes } from './routes/tailmesh.js';
import { attachWebSockets, CONTAINER_NAME_RE, verifyTerminalPin } from './wsHandlers.js';

export interface AppRuntime {
  app: Express;
  telemetry: TelemetryService;
  config: HomelabConfig;
}

export function createAppRuntime(loaded = loadHomelabConfig()): AppRuntime {
  const { config } = loaded;
  setSshClusterServers(config.servers);
  const telemetry = new TelemetryService(config);
  const rateLimiter = getAuthRateLimiterForRuntime(telemetry);
  const app = express();

  app.use((req, res, next) => {
    if (!isAllowedHost(req)) {
      res.status(403).json({ error: 'Forbidden Host header' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      if (!isAllowedOrigin(req, { requireOriginEnv: 'REQUIRE_ORIGIN' })) {
        res.status(403).json({ error: 'Forbidden Origin header' });
        return;
      }
    }
    next();
  });

  app.use(express.json());

  const isReqDemo = (req: express.Request): boolean =>
    telemetry.isDemoMode() || req.query.demo === '1' || req.query.demo === 'true';

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'homelab-dashboard',
      demoMode: telemetry.isDemoMode(),
      readOnly: isReadOnlyMode(),
      authMode: getAuthMode(),
    });
  });

  app.get('/api/auth/status', (req, res) => {
    const auth = evaluateRequestAuth(req);
    res.json({
      authenticated: auth.authenticated,
      authMode: getAuthMode(),
      readOnly: isReadOnlyMode(),
      user: auth.user,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const storedHash = getAdminPasswordHash();
    if (!storedHash) {
      res.status(400).json({ error: 'Password authentication is not configured' });
      return;
    }
    const clientIp = getClientRateLimitIp(req);
    const loginLimit = rateLimiter.check('login', clientIp);
    if (loginLimit.limited) {
      res.setHeader('Retry-After', String(loginLimit.retryAfterSeconds));
      res.status(429).json({
        error: 'Too many failed login attempts. Try again later.',
        retryAfterSeconds: loginLimit.retryAfterSeconds,
      });
      return;
    }
    const { password } = req.body as { password?: string };
    if (!password || !verifyPasswordHash(password, storedHash)) {
      rateLimiter.recordFailure('login', clientIp);
      res.status(401).json({ error: 'Invalid password' });
      return;
    }
    rateLimiter.reset('login', clientIp);
    const token = createSessionToken('admin');
    const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${isSecure ? '; Secure' : ''}`,
    );
    res.json({ ok: true, user: 'admin' });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    );
    res.json({ ok: true });
  });

  // Protect all remaining /api endpoints when proxy or password auth is active
  app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/auth/')) {
      next();
      return;
    }
    const auth = evaluateRequestAuth(req);
    if (!auth.authenticated) {
      res.status(401).json({ error: auth.reason || 'Unauthorized', authMode: auth.mode });
      return;
    }
    next();
  });

  app.get('/api/config', (req, res) => {
    const auth = evaluateRequestAuth(req);
    const readOnly = isReadOnlyMode();
    const pinRequired = !readOnly && Boolean(process.env.HOMELAB_TERMINAL_PIN);
    res.json(
      sanitizeConfig(config, pinRequired, isReqDemo(req), {
        readOnly,
        authMode: getAuthMode(),
        trustedUser: auth.user,
      }),
    );
  });

  app.post('/api/mode', (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Mode switching is disabled in READ_ONLY mode' });
      return;
    }
    const { demoMode } = req.body as { demoMode?: boolean };
    if (typeof demoMode !== 'boolean') {
      res.status(400).json({ error: 'demoMode boolean required' });
      return;
    }
    if (!demoMode) {
      const check = canSwitchLiveMode();
      if (!check.allowed) {
        res.status(403).json({ error: check.reason || 'Switching to live mode is not permitted' });
        return;
      }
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

    if (!telemetry.isDemoMode() && isReqDemo(req)) {
      sendSnapshot(buildDemoOverview(config));
      const demoTimer = setInterval(() => sendSnapshot(buildDemoOverview(config)), 4000);
      req.on('close', () => clearInterval(demoTimer));
      return;
    }

    void telemetry.getOverview().then(sendSnapshot).catch(() => {});
    const unsub = telemetry.subscribe(sendSnapshot);
    const keepAlive = setInterval(() => res.write(': keepalive\n\n'), 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsub();
    });
  });

  const checkPinAttempt = (
    req: express.Request,
    res: express.Response,
    providedPin: string | undefined,
    extraRateLimitPayload?: Record<string, unknown>,
  ): { allowed: boolean; valid: boolean } => {
    if (!process.env.HOMELAB_TERMINAL_PIN) {
      return { allowed: true, valid: true };
    }
    const clientIp = getClientRateLimitIp(req);
    const pinLimit = rateLimiter.check('pin', clientIp);
    if (pinLimit.limited) {
      res.setHeader('Retry-After', String(pinLimit.retryAfterSeconds));
      res.status(429).json({
        ...extraRateLimitPayload,
        error: 'Too many failed PIN attempts. Try again later.',
        retryAfterSeconds: pinLimit.retryAfterSeconds,
      });
      return { allowed: false, valid: false };
    }
    const valid = verifyTerminalPin(providedPin);
    if (valid) {
      rateLimiter.reset('pin', clientIp);
    } else {
      rateLimiter.recordFailure('pin', clientIp);
    }
    return { allowed: true, valid };
  };

  app.post('/api/pin/verify', (req, res) => {
    const { pin } = req.body as { pin?: string };
    const result = checkPinAttempt(req, res, pin, { valid: false });
    if (!result.allowed) return;
    res.json({ valid: result.valid });
  });

  app.post('/api/secrets', async (req, res) => {
    if (isReadOnlyMode()) {
      res.status(403).json({ error: 'Mutations disabled in READ_ONLY mode' });
      return;
    }
    if (isReqDemo(req)) {
      res.json({
        ok: true,
        demoMode: true,
        configuredSecretKeys: getConfiguredSecretKeys(),
        envSecretKeys: getEnvSecretKeys(),
      });
      return;
    }
    try {
      const body = req.body as Record<string, string>;
      saveSecrets(body || {});
      clearBeszelMetricsCache();
      clearWudCache();
      await telemetry.getOverview(true);
      res.json({
        ok: true,
        configuredSecretKeys: getConfiguredSecretKeys(),
        envSecretKeys: getEnvSecretKeys(),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/overview', async (req, res) => {
    try {
      if (!telemetry.isDemoMode() && isReqDemo(req)) {
        res.json(buildDemoOverview(config));
        return;
      }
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

  app.get('/api/adguard', async (req, res) => {
    try {
      if (isReqDemo(req)) {
        res.json(buildDemoOverview(config).adguard ?? null);
        return;
      }
      const ov = await telemetry.getOverview(req.query.force === '1');
      res.json(ov.adguard ?? null);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/syncthing', async (req, res) => {
    try {
      if (isReqDemo(req)) {
        res.json(buildDemoOverview(config).syncthing ?? null);
        return;
      }
      const ov = await telemetry.getOverview(req.query.force === '1');
      res.json(ov.syncthing ?? null);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/diagnostics', (req, res) => {
    if (isReqDemo(req)) {
      res.json(buildDemoDiagnosticsReport(config));
      return;
    }
    res.json(getLatestDiagnosticsReport());
  });

  app.post('/api/diagnostics/run', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        category?: 'dns-tailscale' | 'docker-network' | 'syncthing-edge' | 'host-health';
        serverId?: string;
      };
      if (isReqDemo(req)) {
        res.json(buildDemoDiagnosticsReport(config, body));
        return;
      }
      const ov = await telemetry.getOverview();
      const report = await runHomelabDiagnostics(config, ov, body);
      res.json(report);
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

    if (isReqDemo(req)) {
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
    const result = checkPinAttempt(req, res, pin);
    if (!result.allowed) return false;
    if (!result.valid) {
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
      const payload = await listServerFiles(config, server, rawPath, isReqDemo(req));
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
      const payload = await readServerFile(config, server, rawPath, isReqDemo(req));
      res.json(payload);
    } catch (err) {
      const status = err instanceof SensitiveFileAccessError ? err.statusCode : 502;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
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
      const file = await downloadServerFile(config, server, rawPath, isReqDemo(req));
      const safeName = file.name.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      );
      res.send(file.data);
    } catch (err) {
      const status = err instanceof SensitiveFileAccessError ? err.statusCode : 502;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    '/api/files/upload',
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES + 1024 }),
    async (req, res) => {
      if (isReadOnlyMode()) {
        res.status(403).json({ error: 'File uploads disabled in READ_ONLY mode' });
        return;
      }
      if (!requireFilePin(req, res)) return;
      if (isReqDemo(req)) {
        res.status(403).json({ error: 'File uploads are disabled in Demo Mode' });
        return;
      }

      const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : '';
      const rawDir = typeof req.query.path === 'string' ? req.query.path : '~';
      const rawFilename = typeof req.query.filename === 'string' ? req.query.filename : '';
      const server = config.servers.find((s) => s.id === serverId);

      if (!server || !rawFilename.trim()) {
        res.status(400).json({ error: 'serverId and filename are required' });
        return;
      }

      let safeName: string;
      try {
        safeName = validateUploadFilename(rawFilename);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid filename' });
        return;
      }

      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (data.length > MAX_UPLOAD_BYTES) {
        res.status(413).json({
          error: `File exceeds ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit`,
        });
        return;
      }

      try {
        const result = await uploadServerFile(config, server, rawDir, safeName, data, false);
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const status = msg.toLowerCase().includes('invalid') ? 400 : 502;
        res.status(status).json({ error: msg });
      }
    },
  );

  registerTailmeshRoutes(app, config, isReqDemo, telemetry);
  registerAuditRoutes(app, config, telemetry, isReqDemo);

  const clientDist = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDist)) {
    app.use(
      express.static(clientDist, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-store');
          }
        },
      }),
    );
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return { app, telemetry, config };
}

function loadDotEnvIfPresent(envPath = path.resolve(process.cwd(), '.env')): void {
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  loadDotEnvIfPresent();
  const loaded = loadHomelabConfig();
  const port = Number(process.env.PORT) || 3000;
  const host = getBindHost();
  const initialDemoMode = loaded.config.demoMode || process.env.DEMO_MODE === 'true' || process.env.HOMELAB_DEMO === 'true';

  try {
    const check = validateStartupSecurity({ bindHost: host, demoMode: initialDemoMode });
    if (check.warning) {
      console.warn(check.warning);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const { app, telemetry, config } = createAppRuntime(loaded);
  const server = http.createServer(app);

  attachWebSockets(server, config, telemetry);
  telemetry.startPolling();

  server.listen(port, host, () => {
    const displayHost = host.includes(':') ? `[${host}]` : host;
    console.log(
      `[homelab-dashboard] listening on http://${displayHost}:${port} (config: ${loaded.configPath}, mode: ${telemetry.isDemoMode() ? 'demo' : 'live'}, readOnly: ${isReadOnlyMode()}, auth: ${getAuthMode()})`,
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
