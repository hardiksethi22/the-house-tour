import { EventEmitter } from 'node:events';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { TelemetryService } from '../server/collectors.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';

const mocks = vi.hoisted(() => ({
  openSshShell: vi.fn(),
  openSshExecStream: vi.fn(),
  createDockerClient: vi.fn(),
}));

vi.mock('../server/sshClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshClient.js')>()),
  openSshShell: mocks.openSshShell,
  openSshExecStream: mocks.openSshExecStream,
}));

vi.mock('../server/collectors.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/collectors.js')>()),
  createDockerClient: mocks.createDockerClient,
}));

const { attachWebSockets } = await import('../server/wsHandlers.js');

class FakeChannel extends EventEmitter {
  readonly stderr = new EventEmitter();
  readonly written: string[] = [];
  readonly windows: number[][] = [];
  write(data: string): boolean {
    this.written.push(data);
    return true;
  }
  setWindow(rows: number, cols: number, height: number, width: number): void {
    this.windows.push([rows, cols, height, width]);
  }
  pause(): this {
    return this;
  }
  resume(): this {
    return this;
  }
}

function fakeSession(extra: { connectionPath?: string; resolvedHost?: string } = {}) {
  const stream = new FakeChannel();
  const close = vi.fn();
  return { session: { client: {}, stream, close, ...extra }, stream, close };
}

function dockerFrame(text: string, streamType = 1): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

type Msg = { type: string; [key: string]: unknown };

interface Client {
  ws: WebSocket;
  messages: Msg[];
  closed: Promise<number>;
  waitFor(predicate: (m: Msg) => boolean, label?: string): Promise<Msg>;
}

const config = makeHomelabConfig({
  servers: [
    makeServerConfig({
      id: 'edge',
      name: 'Edge Node',
      metricsMode: 'ssh-linux',
      ssh: { host: '198.51.100.7', username: 'ops', enabled: true },
    }),
    makeServerConfig({ id: 'nossh', metricsMode: 'ssh-linux' }),
  ],
});

const telemetry = { isDemoMode: () => false } as unknown as TelemetryService;
let httpServer: http.Server;
let wss: ReturnType<typeof attachWebSockets>;
let wsBase: string;
const openClients: WebSocket[] = [];

function connect(pathAndQuery: string): Promise<Client> {
  const ws = new WebSocket(`${wsBase}${pathAndQuery}`);
  openClients.push(ws);
  const messages: Msg[] = [];
  const waiters: Array<{ predicate: (m: Msg) => boolean; resolve: (m: Msg) => void }> = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as Msg;
    messages.push(msg);
    for (const w of [...waiters]) {
      if (w.predicate(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  });
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
  const waitFor = (predicate: (m: Msg) => boolean, label = 'message') => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<Msg>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 3000);
      waiters.push({
        predicate,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  };
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ ws, messages, closed, waitFor }));
    ws.once('error', reject);
  });
}

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeAll(async () => {
  delete process.env.HOMELAB_TERMINAL_PIN;
  delete process.env.READ_ONLY;
  httpServer = http.createServer((_req, res) => res.end());
  wss = attachWebSockets(httpServer, config, telemetry);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
  wsBase = `ws://127.0.0.1:${addr.port}`;
});

afterEach(() => {
  for (const ws of openClients.splice(0)) ws.terminate();
  vi.clearAllMocks();
});

afterAll(async () => {
  httpServer.closeAllConnections();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('/ws/ssh with a mocked SSH transport', () => {
  it('clamps the initial size, relays I/O, validates resizes and closes the session with the client', async () => {
    const { session, stream, close } = fakeSession({ connectionPath: 'jump:bastion', resolvedHost: 'edge.internal' });
    mocks.openSshShell.mockResolvedValue(session);

    const client = await connect('/ws/ssh?serverId=edge&cols=9999&rows=1');
    const status = await client.waitFor((m) => m.type === 'status', 'connected status');
    expect(status).toMatchObject({ status: 'connected', message: 'Connected to ops@edge.internal (via bastion)' });
    expect(mocks.openSshShell).toHaveBeenCalledWith(expect.objectContaining({ id: 'edge' }), 300, 8);

    stream.emit('data', Buffer.from('stdout-line'));
    stream.stderr.emit('data', Buffer.from('stderr-line'));
    await client.waitFor((m) => m.type === 'data' && m.data === 'stderr-line', 'stderr relay');
    expect(client.messages.filter((m) => m.type === 'data').map((m) => m.data)).toEqual(['stdout-line', 'stderr-line']);

    client.ws.send(JSON.stringify({ type: 'input', data: 'ls -la\r' }));
    client.ws.send(JSON.stringify({ type: 'input', data: 42 }));
    client.ws.send('{not json');
    client.ws.send(JSON.stringify({ type: 'resize', cols: 120, rows: 40 }));
    client.ws.send(JSON.stringify({ type: 'resize', cols: 100000, rows: 40 }));
    client.ws.send(JSON.stringify({ type: 'resize', cols: '80', rows: 24.5 }));
    client.ws.send(JSON.stringify({ type: 'input', data: 'exit\r' }));
    await until(() => stream.written.length === 2, 'input relay');
    expect(stream.written).toEqual(['ls -la\r', 'exit\r']);
    expect(stream.windows).toEqual([[40, 120, 0, 0]]);

    client.ws.close();
    await until(() => close.mock.calls.length > 0, 'session close');
  });

  it('reports remote shell exit and closes the socket', async () => {
    const { session, stream } = fakeSession();
    mocks.openSshShell.mockResolvedValue(session);
    const client = await connect('/ws/ssh?serverId=edge');
    await client.waitFor((m) => m.status === 'connected', 'connected');
    expect(client.messages[0]?.message).toBe('Connected to ops@198.51.100.7');
    stream.emit('close');
    await client.waitFor((m) => m.status === 'closed', 'closed status');
    await client.closed;
  });

  it('isolates SSH failures to the requesting socket with an actionable message', async () => {
    mocks.openSshShell.mockRejectedValue(new Error('All configured authentication methods failed'));
    const client = await connect('/ws/ssh?serverId=edge');
    const err = await client.waitFor((m) => m.type === 'error', 'error');
    expect(err.message).toBe('SSH failed for Edge Node: All configured authentication methods failed');
    await client.closed;

    const { session } = fakeSession();
    mocks.openSshShell.mockResolvedValue(session);
    const next = await connect('/ws/ssh?serverId=edge');
    await next.waitFor((m) => m.status === 'connected', 'subsequent connection still works');
  });

  it('closes a late SSH session when the browser has already gone away', async () => {
    let resolveShell!: (value: unknown) => void;
    mocks.openSshShell.mockReturnValue(new Promise((resolve) => (resolveShell = resolve)));
    const client = await connect('/ws/ssh?serverId=edge');
    await until(() => mocks.openSshShell.mock.calls.length === 1, 'shell requested');
    client.ws.close();
    await client.closed;
    await until(() => wss.clients.size === 0, 'server observed disconnect');
    const { session, close } = fakeSession();
    resolveShell(session);
    await until(() => close.mock.calls.length === 1, 'orphan session closed');
  });

  it('rejects unknown servers without opening a transport', async () => {
    const client = await connect('/ws/ssh?serverId=missing');
    const err = await client.waitFor((m) => m.type === 'error', 'error');
    expect(err.message).toBe('Unknown server: missing');
    expect(await client.closed).toBe(1008);
    expect(mocks.openSshShell).not.toHaveBeenCalled();
  });
});

describe('/ws/logs with mocked Docker and SSH transports', () => {
  it('streams demultiplexed Docker logs with a clamped tail and destroys the stream on disconnect', async () => {
    const stream = new PassThrough();
    const destroy = vi.spyOn(stream, 'destroy');
    const logs = vi.fn().mockResolvedValue(stream);
    const getContainer = vi.fn().mockReturnValue({ logs });
    mocks.createDockerClient.mockReturnValue({ getContainer });

    const client = await connect('/ws/logs?serverId=edge&container=web.app_1&tail=999999');
    await client.waitFor((m) => m.status === 'streaming', 'streaming');
    expect(client.messages[0]).toMatchObject({ source: 'docker-api' });
    expect(getContainer).toHaveBeenCalledWith('web.app_1');
    expect(logs).toHaveBeenCalledWith({ follow: true, stdout: true, stderr: true, tail: 2000, timestamps: true });

    const frame = Buffer.concat([dockerFrame('first\nsecond\n'), dockerFrame('warn\n', 2)]);
    stream.write(frame.subarray(0, 5));
    stream.write(frame.subarray(5));
    await client.waitFor((m) => m.line === 'warn', 'stderr frame');
    expect(client.messages.filter((m) => m.type === 'line').map((m) => m.line)).toEqual(['first', 'second', 'warn']);
    expect(mocks.openSshExecStream).not.toHaveBeenCalled();

    client.ws.close();
    await until(() => destroy.mock.calls.length > 0, 'docker stream destroyed');
  });

  it('falls back to SSH docker logs when the Docker API refuses', async () => {
    mocks.createDockerClient.mockReturnValue({
      getContainer: () => ({ logs: () => Promise.reject(new Error('403 Forbidden by socket proxy')) }),
    });
    const { session, stream, close } = fakeSession();
    mocks.openSshExecStream.mockResolvedValue(session);

    const client = await connect('/ws/logs?serverId=edge&container=web&tail=5');
    await client.waitFor((m) => m.status === 'streaming', 'streaming');
    expect(client.messages[0]).toMatchObject({ source: 'ssh' });
    expect(mocks.openSshExecStream).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'edge' }),
      'docker logs -f --tail 10 --timestamps web',
    );
    stream.emit('data', Buffer.from('a\r\nb\n'));
    await client.waitFor((m) => m.line === 'b', 'ssh line');
    client.ws.close();
    await until(() => close.mock.calls.length > 0, 'ssh session closed');
  });

  it('reports a transport-specific error when neither Docker nor SSH is usable', async () => {
    mocks.createDockerClient.mockReturnValue(null);
    const none = await connect('/ws/logs?serverId=nossh&container=web');
    expect((await none.waitFor((m) => m.type === 'error')).message).toBe(
      'No Docker or SSH log transport available for nossh',
    );
    await none.closed;

    mocks.openSshExecStream.mockRejectedValue(new Error('connect ETIMEDOUT'));
    const failing = await connect('/ws/logs?serverId=edge&container=web');
    expect((await failing.waitFor((m) => m.type === 'error')).message).toBe('Could not stream logs: connect ETIMEDOUT');
    await failing.closed;
  });

  it('rejects container names that could alter the remote docker command', async () => {
    for (const container of ['web;id', '$(id)', '-f', 'a b', '../x', 'x'.repeat(129)]) {
      const client = await connect(`/ws/logs?serverId=edge&container=${encodeURIComponent(container)}`);
      expect((await client.waitFor((m) => m.type === 'error')).message).toBe('Invalid server or container name.');
      expect(await client.closed).toBe(1008);
    }
    expect(mocks.createDockerClient).not.toHaveBeenCalled();
    expect(mocks.openSshExecStream).not.toHaveBeenCalled();
  });
});
