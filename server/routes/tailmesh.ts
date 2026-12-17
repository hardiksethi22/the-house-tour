import type { Express, Request } from 'express';
import { z } from 'zod';
import type { HomelabConfig, TailmeshSnapshot } from '../../shared/types.js';
import type { TelemetryService } from '../collectors.js';
import {
  collectTailmeshSnapshot,
  pingAllTailmeshPeers,
  pingTailmeshPeer,
} from '../collectors/tailmesh/collector.js';
import { buildDemoTailmeshSnapshot, simulateDemoTailmeshPing } from '../collectors/tailmesh/demo.js';
import { IpAddressSchema, NodeIdSchema } from '../validation.js';

const PingRequestSchema = z.object({
  targetIp: IpAddressSchema,
  fromNodeId: NodeIdSchema.optional(),
});

const PING_RATE_LIMIT_MS = 2000;
const LOCAL_STREAM_POLL_MS = 3500;
const REMOTE_STREAM_POLL_MS = 4500;
const SSE_KEEPALIVE_MS = 15000;
const MAX_TRACKED_PING_TARGETS = 1024;
const lastPingByIp = new Map<string, number>();
const tailmeshStreamTriggers = new Set<() => void>();
// One fleet-wide ping at a time: each run fans out SSH/tailscale ping to every peer.
let pingAllInFlight: Promise<Awaited<ReturnType<typeof pingAllTailmeshPeers>>> | null = null;

export function clearTailmeshPingRateLimit(): void {
  lastPingByIp.clear();
}

function recordPing(targetIp: string, now: number): void {
  if (lastPingByIp.size >= MAX_TRACKED_PING_TARGETS) {
    for (const [ip, at] of lastPingByIp) {
      if (now - at >= PING_RATE_LIMIT_MS) lastPingByIp.delete(ip);
    }
    if (lastPingByIp.size >= MAX_TRACKED_PING_TARGETS) {
      const oldest = lastPingByIp.keys().next().value;
      if (oldest !== undefined) lastPingByIp.delete(oldest);
    }
  }
  lastPingByIp.set(targetIp, now);
}

function buildSnapshotTransportSignature(snapshot: TailmeshSnapshot): string {
  const peerSig = [...snapshot.peers]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) =>
      [
        p.id,
        p.online ? '1' : '0',
        p.active ? '1' : '0',
        p.connectionType,
        p.curAddr || '',
        p.relay || '',
        p.latencyMs ?? '',
      ].join(':'),
    )
    .join('|');
  const edgeSig = [...snapshot.edges]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => `${e.id}:${e.kind}:${e.connectionType || ''}:${e.label || ''}:${e.latencyMs ?? ''}`)
    .join('|');
  return `${snapshot.source}|${peerSig}#${edgeSig}`;
}

export function registerTailmeshRoutes(
  app: Express,
  config: HomelabConfig,
  isReqDemo: (req: Request) => boolean,
  telemetry?: TelemetryService,
): void {
  app.get('/api/tailmesh', async (req, res) => {
    try {
      if (isReqDemo(req)) {
        res.json(buildDemoTailmeshSnapshot(config));
        return;
      }
      const force = req.query.force === '1';
      const snapshot = await collectTailmeshSnapshot(config, force, force);
      res.json(snapshot);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tailmesh/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const demo = isReqDemo(req);
    let closed = false;
    let inFlight = false;
    let rerunRequested = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let lastSignature = '';
    let lastPushAt = Date.now();

    const scheduleNext = (delayMs: number, probeNext: boolean) => {
      if (closed) return;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        void pollOnce(false, probeNext);
      }, delayMs);
    };

    const pollOnce = async (forcePush: boolean, probePaths: boolean) => {
      if (closed) return;
      if (inFlight) {
        rerunRequested = true;
        return;
      }
      inFlight = true;
      let nextDelayMs = REMOTE_STREAM_POLL_MS;
      const nextProbe = !demo;
      try {
        const snapshot = demo
          ? buildDemoTailmeshSnapshot(config)
          : await collectTailmeshSnapshot(config, true, probePaths);
        if (closed) return;
        nextDelayMs = demo
          ? SSE_KEEPALIVE_MS
          : !probePaths
            ? 250
            : snapshot.source === 'local-cli'
              ? LOCAL_STREAM_POLL_MS
              : REMOTE_STREAM_POLL_MS;
        const nextSig = buildSnapshotTransportSignature(snapshot);
        const now = Date.now();
        if (forcePush || nextSig !== lastSignature) {
          const changedAfterInit = Boolean(lastSignature) && nextSig !== lastSignature;
          lastSignature = nextSig;
          lastPushAt = now;
          res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
          if (changedAfterInit && !demo) {
            void telemetry?.refreshTailscaleNow();
          }
        } else if (now - lastPushAt >= SSE_KEEPALIVE_MS) {
          lastPushAt = now;
          res.write(': keepalive\n\n');
        }
      } catch {
        // Keep stream open across transient tailscaled/SSH blips
        nextDelayMs = REMOTE_STREAM_POLL_MS;
      } finally {
        inFlight = false;
        if (!closed) {
          if (rerunRequested) {
            rerunRequested = false;
            void pollOnce(true, !demo);
          } else {
            scheduleNext(nextDelayMs, nextProbe);
          }
        }
      }
    };

    const triggerImmediateRefresh = () => {
      if (closed) return;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      void pollOnce(true, false);
    };

    tailmeshStreamTriggers.add(triggerImmediateRefresh);

    req.on('close', () => {
      closed = true;
      tailmeshStreamTriggers.delete(triggerImmediateRefresh);
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      res.end();
    });

    void pollOnce(true, false);
  });

  app.post('/api/tailmesh/ping', async (req, res) => {
    const parsed = PingRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid ping request',
      });
      return;
    }

    const { targetIp, fromNodeId } = parsed.data;
    if (fromNodeId && !config.servers.some((s) => s.id === fromNodeId)) {
      res.status(400).json({ error: `Unknown fromNodeId: ${fromNodeId}` });
      return;
    }

    const now = Date.now();
    const last = lastPingByIp.get(targetIp) ?? 0;
    if (now - last < PING_RATE_LIMIT_MS) {
      res.status(429).json({
        error: `Rate limit exceeded for ${targetIp}; wait ${Math.ceil((PING_RATE_LIMIT_MS - (now - last)) / 1000)}s`,
      });
      return;
    }
    recordPing(targetIp, now);

    try {
      if (isReqDemo(req)) {
        res.json(simulateDemoTailmeshPing({ targetIp, fromNodeId }, config));
        return;
      }
      const result = await pingTailmeshPeer(config, { targetIp, fromNodeId });
      for (const trigger of tailmeshStreamTriggers) {
        trigger();
      }
      void telemetry?.refreshTailscaleNow();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err instanceof Error ? err.message : String(err)).slice(0, 500) });
    }
  });

  app.post('/api/tailmesh/ping-all', async (req, res) => {
    try {
      if (isReqDemo(req)) {
        const demoSnap = buildDemoTailmeshSnapshot(config);
        const results = demoSnap.peers
          .filter((p) => p.online && p.connectionType !== 'self' && p.tailscaleIp)
          .map((p) => simulateDemoTailmeshPing({ targetIp: p.tailscaleIp }, config));
        const snapshot = buildDemoTailmeshSnapshot(config);
        res.json({ results, snapshot });
        return;
      }

      const joined = pingAllInFlight !== null;
      if (!pingAllInFlight) {
        pingAllInFlight = pingAllTailmeshPeers(config).finally(() => {
          pingAllInFlight = null;
        });
      }
      const payload = await pingAllInFlight;
      if (!joined) {
        for (const trigger of tailmeshStreamTriggers) {
          trigger();
        }
        void telemetry?.refreshTailscaleNow();
      }
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
