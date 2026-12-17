import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { URL } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type { HomelabConfig, ServerConfig } from '../shared/types.js';
import { evaluateRequestAuth, isAllowedWsOrigin, isReadOnlyMode } from './auth.js';
import type { TelemetryService } from './collectors.js';
import { createDockerClient } from './collectors.js';
import { buildDemoLogs, handleDemoShellCommand } from './demoData.js';
import { DockerStreamDemuxer } from './dockerDemux.js';
import {
  type AuthRateLimiter,
  getAuthRateLimiterForRuntime,
  getClientRateLimitIp,
} from './rateLimit.js';
import { openSshExecStream, openSshShell } from './sshClient.js';

export const CONTAINER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export function verifyTerminalPin(provided: string | null | undefined): boolean {
  const expected = process.env.HOMELAB_TERMINAL_PIN;
  if (!expected) return true;
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Upstream streams are paused above the high-water mark and resumed below the low-water mark. */
export const WS_HIGH_WATER_BYTES = 1024 * 1024;
const WS_LOW_WATER_BYTES = 256 * 1024;
/** Last-resort cap: frames are dropped rather than buffered without bound for a stalled client. */
export const WS_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
/** Inbound frames are keystrokes, pastes and control messages; large pastes stay well below this. */
export const WS_MAX_PAYLOAD_BYTES = 256 * 1024;
const WS_ERROR_CLOSE_GRACE_MS = 1000;

function sendJson(ws: WebSocket, payload: Record<string, unknown>): boolean {
  if (ws.readyState !== ws.OPEN) return false;
  if (ws.bufferedAmount > WS_MAX_BUFFERED_BYTES && payload.type !== 'status' && payload.type !== 'error') {
    return false;
  }
  ws.send(JSON.stringify(payload));
  return true;
}

interface PausableStream {
  pause(): unknown;
  resume(): unknown;
}

/**
 * Pause the upstream source (SSH channel, Docker log stream) while the browser is
 * not draining the socket, so a slow client cannot make the server buffer
 * unbounded output. Call after each send.
 */
export function createBackpressureGate(ws: WebSocket, source: PausableStream): { afterSend(): void; dispose(): void } {
  let timer: NodeJS.Timeout | null = null;
  const dispose = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  return {
    afterSend() {
      if (timer || ws.bufferedAmount <= WS_HIGH_WATER_BYTES) return;
      source.pause();
      timer = setInterval(() => {
        if (ws.readyState !== ws.OPEN) {
          dispose();
          return;
        }
        if (ws.bufferedAmount <= WS_LOW_WATER_BYTES) {
          dispose();
          source.resume();
        }
      }, 50);
      timer.unref?.();
    },
    dispose,
  };
}

export function parseTerminalResize(msg: { cols?: unknown; rows?: unknown }): { cols: number; rows: number } | null {
  const cols = Number(msg.cols);
  const rows = Number(msg.rows);
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) return null;
  if (cols < 2 || cols > 500 || rows < 1 || rows > 300) return null;
  return { cols, rows };
}

const DEFAULT_SSH_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

function resolveSshIdleTimeoutMs(): number {
  const raw = Number(process.env.SSH_IDLE_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 5000) return raw;
  return DEFAULT_SSH_IDLE_TIMEOUT_MS;
}

function attachDemoShell(ws: WebSocket, server: ServerConfig, config: HomelabConfig): void {
  const prompt = `\r\n\x1b[36m${server.ssh?.username || 'user'}@${server.name}\x1b[0m:\x1b[35m~\x1b[0m$ `;
  let lineBuffer = '';

  sendJson(ws, {
    type: 'status',
    status: 'connected',
    message: `Connected to ${server.name} (Demo Shell)`,
  });
  sendJson(ws, {
    type: 'data',
    data: `\x1b[1;34m[homelab-shell]\x1b[0m Preview shell for \x1b[1m${server.name}\x1b[0m (${server.os} · ${server.arch})\r\nType \x1b[33mhelp\x1b[0m for commands.${prompt}`,
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as { type: string; data?: string };
      if (msg.type !== 'input' || typeof msg.data !== 'string') return;
      for (const ch of msg.data) {
        if (ch === '\r' || ch === '\n') {
          const out = handleDemoShellCommand(server, lineBuffer, config);
          lineBuffer = '';
          sendJson(ws, {
            type: 'data',
            data: out === '\x1bc' ? `\x1bc${prompt.trimStart()}` : (out ? `\r\n${out}` : '') + prompt,
          });
        } else if (ch === '\u007f' || ch === '\b') {
          if (lineBuffer.length > 0) {
            lineBuffer = lineBuffer.slice(0, -1);
            sendJson(ws, { type: 'data', data: '\b \b' });
          }
        } else if (ch === '\u0003') {
          lineBuffer = '';
          sendJson(ws, { type: 'data', data: `^C${prompt}` });
        } else if (ch >= ' ') {
          lineBuffer += ch;
          sendJson(ws, { type: 'data', data: ch });
        }
      }
    } catch {
      // Ignore malformed frames
    }
  });
}

async function handleSshConnection(
  ws: WebSocket,
  req: IncomingMessage,
  config: HomelabConfig,
  telemetry: TelemetryService,
  rateLimiter: AuthRateLimiter,
): Promise<void> {
  if (isReadOnlyMode()) {
    sendJson(ws, { type: 'error', message: 'Interactive SSH disabled in READ_ONLY mode.' });
    ws.close(1008, 'Read-only mode');
    return;
  }

  const url = new URL(req.url || '/', 'http://localhost');
  const serverId = url.searchParams.get('serverId') || '';
  const pin = url.searchParams.get('pin');
  const demoRequested = telemetry.isDemoMode() || url.searchParams.get('demo') === '1';
  const cols = Math.min(300, Math.max(20, Number(url.searchParams.get('cols')) || 100));
  const rows = Math.min(120, Math.max(8, Number(url.searchParams.get('rows')) || 28));

  if (process.env.HOMELAB_TERMINAL_PIN) {
    const clientIp = getClientRateLimitIp(req);
    const pinLimit = rateLimiter.check('pin', clientIp);
    if (pinLimit.limited) {
      sendJson(ws, { type: 'error', message: 'Too many failed PIN attempts. Try again later.' });
      ws.close(1008, 'Rate limit exceeded');
      return;
    }
    if (!verifyTerminalPin(pin)) {
      rateLimiter.recordFailure('pin', clientIp);
      sendJson(ws, { type: 'error', message: 'Invalid terminal PIN.' });
      ws.close(1008, 'Invalid PIN');
      return;
    }
    rateLimiter.reset('pin', clientIp);
  }

  const server = config.servers.find((s) => s.id === serverId);
  if (!server) {
    sendJson(ws, { type: 'error', message: `Unknown server: ${serverId}` });
    ws.close(1008, 'Unknown server');
    return;
  }

  if (demoRequested) {
    attachDemoShell(ws, server, config);
    return;
  }

  let clientClosed = false;
  ws.once('close', () => {
    clientClosed = true;
  });

  try {
    const session = await openSshShell(server, cols, rows);
    if (clientClosed || ws.readyState !== ws.OPEN) {
      session.close();
      return;
    }
    const idleMs = resolveSshIdleTimeoutMs();
    let idleTimer: NodeJS.Timeout | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        sendJson(ws, {
          type: 'data',
          data: `\r\n\x1b[33m[homelab-shell]\x1b[0m Session closed after idle timeout.\r\n`,
        });
        sendJson(ws, { type: 'status', status: 'closed', message: 'Idle timeout reached.' });
        session.close();
        ws.close(1000, 'Idle timeout');
      }, idleMs);
    };
    resetIdleTimer();

    const routeNote =
      session.connectionPath && session.connectionPath !== 'direct'
        ? ` (${session.connectionPath.replace(/^jump:/, 'via ')})`
        : '';
    sendJson(ws, {
      type: 'status',
      status: 'connected',
      message: `Connected to ${server.ssh?.username}@${session.resolvedHost || server.ssh?.host}${routeNote}`,
    });

    const gate = createBackpressureGate(ws, session.stream);
    const forward = (chunk: Buffer) => {
      resetIdleTimer();
      sendJson(ws, { type: 'data', data: chunk.toString('utf8') });
      gate.afterSend();
    };
    session.stream.on('data', forward);
    session.stream.stderr.on('data', forward);
    session.stream.on('close', () => {
      gate.dispose();
      if (idleTimer) clearTimeout(idleTimer);
      sendJson(ws, { type: 'status', status: 'closed', message: 'SSH session closed.' });
      ws.close();
    });

    ws.on('message', (raw) => {
      resetIdleTimer();
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type: string;
          data?: string;
          cols?: number;
          rows?: number;
        };
        if (msg.type === 'input' && typeof msg.data === 'string') {
          session.stream.write(msg.data);
        } else if (msg.type === 'resize') {
          const size = parseTerminalResize(msg);
          if (size) session.stream.setWindow(size.rows, size.cols, 0, 0);
        }
      } catch {
        // Ignore malformed control frames
      }
    });

    ws.on('close', () => {
      gate.dispose();
      if (idleTimer) clearTimeout(idleTimer);
      session.close();
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(ws, { type: 'error', message: `SSH failed for ${server.name}: ${msg}` });
    sendJson(ws, {
      type: 'data',
      data: `\r\n\x1b[31m[homelab-shell error]\x1b[0m ${msg}\r\n`,
    });
    ws.close();
  }
}

async function handleLogsConnection(
  ws: WebSocket,
  req: IncomingMessage,
  config: HomelabConfig,
  telemetry: TelemetryService,
): Promise<void> {
  const url = new URL(req.url || '/', 'http://localhost');
  const serverId = url.searchParams.get('serverId') || '';
  const container = url.searchParams.get('container') || '';
  const tail = Math.min(2000, Math.max(10, Number(url.searchParams.get('tail')) || 200));

  const server = config.servers.find((s) => s.id === serverId);
  if (!server || !CONTAINER_NAME_RE.test(container)) {
    sendJson(ws, { type: 'error', message: 'Invalid server or container name.' });
    ws.close(1008, 'Invalid params');
    return;
  }

  if (telemetry.isDemoMode() || url.searchParams.get('demo') === '1') {
    sendJson(ws, { type: 'status', status: 'streaming', source: 'demo' });
    for (const line of buildDemoLogs(container, server.id)) {
      sendJson(ws, { type: 'line', line });
    }
    const timer = setInterval(() => {
      const ts = new Date().toISOString();
      sendJson(ws, {
        type: 'line',
        line: `${ts} INFO  [${server.id}/${container}] heartbeat OK · mem steady · 0 dropped frames`,
      });
    }, 2800);
    ws.on('close', () => clearInterval(timer));
    return;
  }

  let cleanup: (() => void) | null = null;
  let clientClosed = false;
  ws.on('close', () => {
    clientClosed = true;
    cleanup?.();
  });

  const docker = createDockerClient(server, { streaming: true });
  if (docker) {
    try {
      const stream = (await docker.getContainer(container).logs({
        follow: true,
        stdout: true,
        stderr: true,
        tail,
        timestamps: true,
      })) as unknown as NodeJS.ReadableStream & { destroy?: () => void };
      if (clientClosed) {
        stream.destroy?.();
        return;
      }

      const demuxer = new DockerStreamDemuxer();
      const gate = createBackpressureGate(ws, stream);
      sendJson(ws, { type: 'status', status: 'streaming', source: 'docker-api' });

      stream.on('data', (chunk: Buffer) => {
        for (const text of demuxer.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))) {
          for (const line of text.split(/\r?\n/)) {
            if (line) sendJson(ws, { type: 'line', line });
          }
        }
        gate.afterSend();
      });
      stream.on('error', (err: Error) => {
        sendJson(ws, { type: 'error', message: err.message });
      });
      stream.on('end', () => {
        const rem = demuxer.flush();
        if (rem) sendJson(ws, { type: 'line', line: rem });
        sendJson(ws, { type: 'status', status: 'ended' });
      });
      cleanup = () => {
        gate.dispose();
        stream.destroy?.();
      };
      return;
    } catch {
      // Fall through to SSH `docker logs -f` if socket proxy denies logs endpoint
    }
  }

  if (server.ssh?.enabled) {
    try {
      const session = await openSshExecStream(
        server,
        `docker logs -f --tail ${tail} --timestamps ${container}`,
      );
      if (clientClosed) {
        session.close();
        return;
      }
      sendJson(ws, { type: 'status', status: 'streaming', source: 'ssh' });
      const gate = createBackpressureGate(ws, session.stream);
      const emit = (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line) sendJson(ws, { type: 'line', line });
        }
        gate.afterSend();
      };
      session.stream.on('data', emit);
      session.stream.stderr.on('data', emit);
      session.stream.on('close', () => {
        sendJson(ws, { type: 'status', status: 'ended' });
        ws.close();
      });
      cleanup = () => {
        gate.dispose();
        session.close();
      };
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(ws, { type: 'error', message: `Could not stream logs: ${msg}` });
      ws.close();
      return;
    }
  }

  sendJson(ws, { type: 'error', message: `No Docker or SSH log transport available for ${server.name}` });
  ws.close();
}

export function attachWebSockets(
  server: import('node:http').Server,
  config: HomelabConfig,
  telemetry: TelemetryService,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
  const rateLimiter = getAuthRateLimiterForRuntime(telemetry);

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname !== '/ws/ssh' && pathname !== '/ws/logs') {
      socket.destroy();
      return;
    }
    if (!isAllowedWsOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const auth = evaluateRequestAuth(req);
    if (!auth.authenticated) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (pathname === '/ws/ssh' && isReadOnlyMode()) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (pathname === '/ws/ssh' && process.env.HOMELAB_TERMINAL_PIN) {
      const pinLimit = rateLimiter.check('pin', getClientRateLimitIp(req));
      if (pinLimit.limited) {
        socket.write(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${pinLimit.retryAfterSeconds}\r\n\r\n`,
        );
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Without an 'error' listener a malformed frame (bad opcode, oversized payload)
      // is re-thrown as an uncaught exception and takes down the whole server.
      // ws has already queued a close frame carrying the protocol status (e.g. 1009);
      // let it flush so clients see why, then drop the connection regardless.
      ws.on('error', () => {
        setTimeout(() => ws.terminate(), WS_ERROR_CLOSE_GRACE_MS).unref();
      });
      if (pathname === '/ws/ssh') {
        void handleSshConnection(ws, req, config, telemetry, rateLimiter);
      } else {
        void handleLogsConnection(ws, req, config, telemetry);
      }
    });
  });
  return wss;
}
