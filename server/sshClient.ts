import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import type { ServerConfig } from '../shared/types.js';

export interface ParsedSshConfigEntry {
  hostName?: string;
  user?: string;
  port?: number;
  identityFiles: string[];
}

function expandTilde(filePath: string): string {
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function matchHostPattern(pattern: string, target: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(target);
}

/**
 * Parses OpenSSH config files (~/.ssh/config or /app/keys/config) so Host aliases
 * like cloud-node, home-node, and edge-node resolve their exact HostName, User, Port, and IdentityFile.
 */
export function parseSshConfig(aliases: string[], configFiles?: string[]): ParsedSshConfigEntry {
  const candidates = configFiles ?? [
    '/app/keys/config',
    path.join(os.homedir(), '.ssh', 'config'),
  ];

  const result: ParsedSshConfigEntry = { identityFiles: [] };
  const validTargets = aliases.filter(Boolean);
  if (validTargets.length === 0) return result;

  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(cfgPath, 'utf8');
    } catch {
      continue;
    }

    let currentMatches = false;
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (!line) continue;
      const m = line.match(/^(\S+)\s+(.+)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();

      if (key === 'host') {
        const patterns = val.split(/\s+/);
        currentMatches = validTargets.some((t) => patterns.some((p) => matchHostPattern(p, t)));
        continue;
      }
      if (!currentMatches) continue;

      if (key === 'hostname' && !result.hostName) {
        result.hostName = val;
      } else if (key === 'user' && !result.user) {
        result.user = val;
      } else if (key === 'port' && !result.port) {
        const parsed = Number(val);
        if (!Number.isNaN(parsed)) result.port = parsed;
      } else if (key === 'identityfile') {
        const expanded = expandTilde(val.replace(/^["']|["']$/g, ''));
        if (!result.identityFiles.includes(expanded)) {
          result.identityFiles.push(expanded);
        }
      }
    }
  }

  return result;
}

export function resolveCandidateKeys(server: ServerConfig, sshCfg: ParsedSshConfigEntry): string[] {
  const candidates: string[] = [];
  const add = (p?: string) => {
    if (!p) return;
    const expanded = expandTilde(p);
    if (!candidates.includes(expanded)) candidates.push(expanded);
  };

  add(process.env.HOMELAB_SSH_KEY);
  sshCfg.identityFiles.forEach(add);
  add(server.ssh?.privateKeyPath);

  // Also check mounted /app/keys directory (Oracle Docker deployment)
  if (fs.existsSync('/app/keys')) {
    try {
      for (const entry of fs.readdirSync('/app/keys')) {
        if (
          entry.endsWith('.pub') ||
          entry === 'config' ||
          entry.startsWith('known_hosts') ||
          entry === 'authorized_keys'
        ) {
          continue;
        }
        add(path.join('/app/keys', entry));
      }
    } catch {
      // Ignore unreadable directory
    }
  }

  add(path.join(os.homedir(), '.ssh', 'oci_arm_key'));
  add(path.join(os.homedir(), '.ssh', 'id_ed25519_homelab'));
  add(path.join(os.homedir(), '.ssh', 'id_ed25519'));
  add(path.join(os.homedir(), '.ssh', 'id_rsa'));

  return candidates.filter((p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
}

function resolveConnectionTuple(server: ServerConfig): {
  key: string;
  host: string;
  port: number;
  username: string;
  configs: ConnectConfig[];
} {
  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`SSH is not enabled for ${server.id}`);
  }

  const sshCfg = parseSshConfig([server.ssh.sshAlias || '', server.id, server.hostname, server.ssh.host]);
  const host = server.ssh.host || sshCfg.hostName;
  if (!host) {
    throw new Error(`No SSH host resolved for ${server.id}`);
  }

  const username = sshCfg.user || server.ssh.username;
  const port = server.ssh.port ?? sshCfg.port ?? 22;
  const keyPaths = resolveCandidateKeys(server, sshCfg);

  const configs: ConnectConfig[] = [];

  for (const keyPath of keyPaths) {
    try {
      const privateKey = fs.readFileSync(keyPath);
      configs.push({
        host,
        port,
        username,
        privateKey,
        ...(process.env.HOMELAB_SSH_PASSPHRASE
          ? { passphrase: process.env.HOMELAB_SSH_PASSPHRASE }
          : {}),
        readyTimeout: 4500,
        keepaliveInterval: 30000,
        keepaliveCountMax: 2,
      });
    } catch {
      // Ignore unreadable key
    }
  }

  if (process.env.SSH_AUTH_SOCK) {
    configs.push({
      host,
      port,
      username,
      agent: process.env.SSH_AUTH_SOCK,
      readyTimeout: 6500,
      keepaliveInterval: 30000,
      keepaliveCountMax: 2,
    });
  }

  if (configs.length === 0) {
    throw new Error(
      `No readable SSH keys or SSH agent found for ${server.id} (${username}@${host}:${port})`,
    );
  }

  return {
    key: `${server.id}|${host}|${port}|${username}`,
    host,
    port,
    username,
    configs,
  };
}

function buildConnectConfigs(server: ServerConfig): ConnectConfig[] {
  return resolveConnectionTuple(server).configs;
}

const SSH_POOL_IDLE_MS = 90_000;

interface PooledSshEntry {
  key: string;
  client: Client;
  activeOps: number;
  idleTimer?: NodeJS.Timeout;
  dead: boolean;
}

const sshPool = new Map<string, PooledSshEntry>();
const inFlightSshConnects = new Map<string, Promise<PooledSshEntry>>();

function evictPoolEntry(entry: PooledSshEntry): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  if (!entry.dead) {
    entry.dead = true;
    try {
      entry.client.end();
    } catch {
      // ignore
    }
  }
  if (sshPool.get(entry.key) === entry) {
    sshPool.delete(entry.key);
  }
}

function schedulePoolIdle(entry: PooledSshEntry): void {
  if (entry.dead || entry.activeOps > 0) return;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (entry.activeOps === 0) {
      evictPoolEntry(entry);
    }
  }, SSH_POOL_IDLE_MS);
  entry.idleTimer.unref?.();
}

async function checkTcpReachable(host: string, port: number, timeoutMs = 1600): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(new Error(`TCP timeout after ${timeoutMs}ms (${host}:${port})`));
    }, timeoutMs);

    socket.once('connect', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });

    socket.once('error', (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(`TCP unreachable (${host}:${port}): ${err.message}`));
    });
  });
}

async function acquirePooledClient(server: ServerConfig): Promise<PooledSshEntry> {
  const { key, host, port, configs } = resolveConnectionTuple(server);
  const existing = sshPool.get(key);
  if (existing && !existing.dead) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = undefined;
    }
    return existing;
  }

  const inflight = inFlightSshConnects.get(key);
  if (inflight) {
    return inflight;
  }

  const connectPromise = checkTcpReachable(host, port, 1600)
    .then(() => connectWithFallback(configs))
    .then((client) => {
      const entry: PooledSshEntry = {
        key,
        client,
        activeOps: 0,
        dead: false,
      };
      const markDead = () => evictPoolEntry(entry);
      client.on('close', markDead);
      client.on('end', markDead);
      client.on('error', markDead);
      sshPool.set(key, entry);
      return entry;
    })
    .finally(() => {
      inFlightSshConnects.delete(key);
    });

  inFlightSshConnects.set(key, connectPromise);
  return connectPromise;
}

export function closeAllPooledSshClients(): void {
  for (const entry of Array.from(sshPool.values())) {
    evictPoolEntry(entry);
  }
}

function connectWithFallback(configs: ConnectConfig[]): Promise<Client> {
  return new Promise((resolve, reject) => {
    let idx = 0;
    const errors: string[] = [];

    const tryNext = () => {
      if (idx >= configs.length) {
        reject(new Error(errors[errors.length - 1] || 'SSH authentication failed'));
        return;
      }
      const cfg = configs[idx++];
      const client = new Client();
      let settled = false;

      client
        .on('ready', () => {
          settled = true;
          resolve(client);
        })
        .on('error', (err) => {
          if (settled) return;
          settled = true;
          errors.push(err.message);
          try {
            client.end();
          } catch {
            // ignore
          }
          // Retry with next candidate key on auth failure
          if (
            idx < configs.length &&
            (err.message.includes('authentication') || err.message.includes('Unsupported key'))
          ) {
            tryNext();
          } else {
            reject(err);
          }
        })
        .connect(cfg);
    };

    tryNext();
  });
}

export interface SshExecResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number | null;
}

function runExecOnPooledEntry(
  serverId: string,
  entry: PooledSshEntry,
  command: string,
  options: { timeoutMs?: number; stdinData?: string | Buffer; allowNonZero?: boolean },
): Promise<SshExecResult> {
  const timeoutMs = options.timeoutMs ?? 7000;
  entry.activeOps += 1;

  return new Promise((resolve, reject) => {
    let settled = false;
    let streamRef: ClientChannel | null = null;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        entry.activeOps = Math.max(0, entry.activeOps - 1);
        try {
          streamRef?.close();
        } catch {
          // ignore
        }
        evictPoolEntry(entry);
        reject(new Error(`SSH command timed out after ${timeoutMs}ms on ${serverId}`));
      }
    }, timeoutMs);

    const finish = (err?: Error | null, result?: SshExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.activeOps = Math.max(0, entry.activeOps - 1);
      schedulePoolIdle(entry);
      if (err) reject(err);
      else resolve(result!);
    };

    entry.client.exec(command, (err, stream) => {
      if (err) {
        evictPoolEntry(entry);
        return finish(err);
      }
      streamRef = stream;
      const stdoutChunks: Buffer[] = [];
      let stderr = '';
      if (options.stdinData !== undefined) {
        stream.write(options.stdinData);
      }
      // Always close stdin on non-interactive exec so commands never stall waiting for EOF.
      stream.end();
      stream.on('data', (chunk: Buffer) => {
        stdoutChunks.push(Buffer.from(chunk));
      });
      stream.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      stream.on('close', (code: number | null) => {
        const stdout = Buffer.concat(stdoutChunks);
        if (!options.allowNonZero && code && code !== 0 && stdout.length === 0) {
          finish(new Error(stderr.trim() || `Exit code ${code}`));
        } else {
          finish(null, { stdout, stderr, exitCode: code });
        }
      });
    });
  });
}

export async function execSshRaw(
  server: ServerConfig,
  command: string,
  options: { timeoutMs?: number; stdinData?: string | Buffer; allowNonZero?: boolean } = {},
): Promise<SshExecResult> {
  const entry = await acquirePooledClient(server);
  try {
    return await runExecOnPooledEntry(server.id, entry, command, options);
  } catch (err) {
    // Reconnect once if pooled socket was closed remotely between polls
    if (entry.dead && !(err instanceof Error && err.message.includes('timed out'))) {
      const freshEntry = await acquirePooledClient(server);
      return await runExecOnPooledEntry(server.id, freshEntry, command, options);
    }
    throw err;
  }
}

export async function execSshCommand(
  server: ServerConfig,
  command: string,
  timeoutMs = 7000,
): Promise<string> {
  const res = await execSshRaw(server, command, { timeoutMs });
  return res.stdout.toString('utf8');
}

export interface SshSessionHandle {
  client: Client;
  stream: ClientChannel;
  close: () => void;
}

async function runSftpOnPooledEntry<T>(
  serverId: string,
  entry: PooledSshEntry,
  fn: (sftp: SFTPWrapper) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  entry.activeOps += 1;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        entry.activeOps = Math.max(0, entry.activeOps - 1);
        evictPoolEntry(entry);
        reject(new Error(`SFTP operation timed out after ${timeoutMs}ms on ${serverId}`));
      }
    }, timeoutMs);

    const finish = (err?: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.activeOps = Math.max(0, entry.activeOps - 1);
      schedulePoolIdle(entry);
      if (err) reject(err);
      else resolve(value as T);
    };

    entry.client.sftp((err, sftp) => {
      if (err) {
        evictPoolEntry(entry);
        finish(err);
        return;
      }
      void fn(sftp).then(
        (res) => finish(undefined, res),
        (fnErr) => finish(fnErr),
      );
    });
  });
}

export async function withSshSftp<T>(
  server: ServerConfig,
  fn: (sftp: SFTPWrapper) => Promise<T>,
  timeoutMs = 7500,
): Promise<T> {
  const entry = await acquirePooledClient(server);
  try {
    return await runSftpOnPooledEntry(server.id, entry, fn, timeoutMs);
  } catch (err) {
    if (entry.dead && !(err instanceof Error && err.message.includes('timed out'))) {
      const freshEntry = await acquirePooledClient(server);
      return await runSftpOnPooledEntry(server.id, freshEntry, fn, timeoutMs);
    }
    throw err;
  }
}

export async function openSshShell(
  server: ServerConfig,
  cols = 100,
  rows = 28,
): Promise<SshSessionHandle> {
  const configs = buildConnectConfigs(server);
  const client = await connectWithFallback(configs);

  return new Promise((resolve, reject) => {
    client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        client.end();
        reject(err);
        return;
      }
      resolve({
        client,
        stream,
        close: () => {
          try {
            stream.close();
          } catch {
            // ignore
          }
          client.end();
        },
      });
    });
  });
}

export async function openSshExecStream(
  server: ServerConfig,
  command: string,
): Promise<SshSessionHandle> {
  const configs = buildConnectConfigs(server);
  const client = await connectWithFallback(configs);

  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        client.end();
        reject(err);
        return;
      }
      resolve({
        client,
        stream,
        close: () => {
          try {
            stream.close();
          } catch {
            // ignore
          }
          client.end();
        },
      });
    });
  });
}
