import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import type { ServerConfig } from '../shared/types.js';
import { logger } from './logger.js';

export interface ParsedSshConfigEntry {
  hostName?: string;
  user?: string;
  port?: number;
  proxyJump?: string;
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

  const specific: ParsedSshConfigEntry = { identityFiles: [] };
  const wildcard: ParsedSshConfigEntry = { identityFiles: [] };
  const validTargets = aliases.filter(Boolean);
  if (validTargets.length === 0) return specific;

  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(cfgPath, 'utf8');
    } catch {
      continue;
    }

    let matchKind: 'none' | 'specific' | 'wildcard' = 'none';
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (!line) continue;
      const m = line.match(/^(\S+)\s+(.+)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();

      if (key === 'host') {
        const patterns = val.split(/\s+/);
        const specificHit = validTargets.some((t) =>
          patterns.some((p) => p !== '*' && matchHostPattern(p, t)),
        );
        if (specificHit) {
          matchKind = 'specific';
        } else if (patterns.includes('*')) {
          matchKind = 'wildcard';
        } else {
          matchKind = 'none';
        }
        continue;
      }
      if (matchKind === 'none') continue;

      const targetBucket = matchKind === 'specific' ? specific : wildcard;
      if (key === 'hostname' && !targetBucket.hostName && !/^<.*>$/.test(val)) {
        targetBucket.hostName = val;
      } else if (key === 'user' && !targetBucket.user && !/^<.*>$/.test(val)) {
        targetBucket.user = val;
      } else if (key === 'port' && !targetBucket.port) {
        const parsed = Number(val);
        if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 65535) targetBucket.port = parsed;
      } else if (key === 'proxyjump' && !targetBucket.proxyJump && val.toLowerCase() !== 'none') {
        targetBucket.proxyJump = val;
      } else if (key === 'identityfile') {
        const expanded = expandTilde(val.replace(/^["']|["']$/g, ''));
        if (!targetBucket.identityFiles.includes(expanded)) {
          targetBucket.identityFiles.push(expanded);
        }
      }
    }
  }

  const combinedIdentityFiles = [...specific.identityFiles];
  for (const file of wildcard.identityFiles) {
    if (!combinedIdentityFiles.includes(file)) {
      combinedIdentityFiles.push(file);
    }
  }

  return {
    hostName: specific.hostName || wildcard.hostName,
    user: specific.user || wildcard.user,
    port: specific.port ?? wildcard.port,
    proxyJump: specific.proxyJump || wildcard.proxyJump,
    identityFiles: combinedIdentityFiles,
  };
}

export function resolveCandidateKeys(server: ServerConfig, sshCfg: ParsedSshConfigEntry): string[] {
  const candidates: string[] = [];
  const add = (p?: string) => {
    if (!p) return;
    const expanded = expandTilde(p);
    if (!candidates.includes(expanded)) candidates.push(expanded);
  };

  add(process.env.HOMELAB_SSH_KEY);
  add(server.ssh?.privateKeyPath);

  // Also check mounted /app/keys directory (Oracle Docker deployment)
  if (fs.existsSync('/app/keys')) {
    try {
      for (const entry of fs.readdirSync('/app/keys')) {
        if (
          entry.endsWith('.pub') ||
          entry.endsWith('.bak') ||
          entry.endsWith('.old') ||
          entry.endsWith('.tmp') ||
          entry === 'config' ||
          entry.startsWith('known_hosts') ||
          entry.startsWith('authorized_keys')
        ) {
          continue;
        }
        add(path.join('/app/keys', entry));
      }
    } catch {
      // Ignore unreadable directory
    }
  }

  sshCfg.identityFiles.forEach(add);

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

let clusterServersRegistry: ServerConfig[] = [];

export function setSshClusterServers(servers: ReadonlyArray<ServerConfig>): void {
  clusterServersRegistry = [...servers];
}

export interface SshConnectionMeta {
  connectionPath: string;
  resolvedHost: string;
  resolvedPort: number;
  lastSuccessAt: string;
}

const serverConnectionMeta = new Map<string, SshConnectionMeta>();
const ROUTE_CACHE_TTL_MS = 25_000;
const routeHintCache = new Map<string, { routeKey: string; expiresAt: number }>();

export function getServerSshConnectionInfo(serverId: string): SshConnectionMeta | undefined {
  return serverConnectionMeta.get(serverId);
}

interface ResolvedConnectionTuple {
  key: string;
  host: string;
  port: number;
  username: string;
  jumpHost?: string;
  configs: ConnectConfig[];
}

function resolveConnectionTuple(server: ServerConfig, hostOverride?: string): ResolvedConnectionTuple {
  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`SSH is not enabled for ${server.id}`);
  }

  const sshCfg = parseSshConfig([server.ssh.sshAlias || '', server.id, server.hostname, server.ssh.host]);
  const host = hostOverride || server.ssh.host || sshCfg.hostName;
  if (!host) {
    throw new Error(`No SSH host resolved for ${server.id}`);
  }

  // Explicit YAML configuration takes priority over ~/.ssh/config stale aliases
  const username = server.ssh.username || sshCfg.user;
  if (!username) {
    throw new Error(`No SSH username resolved for ${server.id}`);
  }
  const port = server.ssh.port ?? sshCfg.port ?? 22;
  const jumpHost = server.ssh.jumpHost || sshCfg.proxyJump;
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
        readyTimeout: 4000,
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
      readyTimeout: 5500,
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
    jumpHost,
    configs,
  };
}

const SSH_POOL_IDLE_MS = 90_000;

interface PooledSshEntry {
  key: string;
  client: Client;
  cleanupJump?: () => void;
  connectionPath: string;
  resolvedHost: string;
  resolvedPort: number;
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
    try {
      entry.cleanupJump?.();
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

function findJumpServer(
  jumpRef: string,
  allServers: ReadonlyArray<ServerConfig>,
  visited: Set<string>,
): ServerConfig | undefined {
  const norm = jumpRef.trim().toLowerCase();
  const match = allServers.find(
    (s) =>
      !visited.has(s.id) &&
      s.ssh &&
      s.ssh.enabled !== false &&
      (s.id.toLowerCase() === norm ||
        s.ssh.sshAlias?.toLowerCase() === norm ||
        s.hostname.toLowerCase() === norm ||
        s.tailscaleIp.toLowerCase() === norm),
  );
  if (match) return match;

  // Allow jumping via an OpenSSH config host alias when not listed in servers[]
  const cfg = parseSshConfig([jumpRef]);
  if (cfg.hostName && cfg.user && !visited.has(jumpRef)) {
    return {
      id: jumpRef,
      name: jumpRef,
      hostname: jumpRef,
      role: 'SSH Jump Host',
      mascot: 'home-kun',
      accent: 'peach',
      os: 'Linux',
      arch: 'x86_64',
      tailscaleIp: cfg.hostName,
      specs: { cores: 2, cpuModel: 'Unknown', memoryGb: 4 },
      docker: { mode: 'none' },
      metricsMode: 'ssh-linux',
      ssh: {
        host: cfg.hostName,
        port: cfg.port ?? 22,
        username: cfg.user,
        sshAlias: jumpRef,
        enabled: true,
      },
    };
  }
  return undefined;
}

interface SshConnectResult {
  client: Client;
  connectionPath: string;
  resolvedHost: string;
  resolvedPort: number;
  cleanupJump?: () => void;
}

interface ConnectRouteAttempt {
  routeKey: string;
  connectionPath: string;
  targetHost: string;
  targetPort: number;
  jumpServer?: ServerConfig;
}

function buildRouteAttempts(
  server: ServerConfig,
  allServers: ReadonlyArray<ServerConfig>,
  visited: Set<string>,
): ConnectRouteAttempt[] {
  const primary = resolveConnectionTuple(server);
  const attempts: ConnectRouteAttempt[] = [];
  const seen = new Set<string>();

  const pushAttempt = (a: ConnectRouteAttempt) => {
    if (seen.has(a.routeKey)) return;
    seen.add(a.routeKey);
    attempts.push(a);
  };

  pushAttempt({
    routeKey: `direct:${primary.host}:${primary.port}`,
    connectionPath: 'direct',
    targetHost: primary.host,
    targetPort: primary.port,
  });

  if (server.lanIp && server.lanIp !== primary.host) {
    pushAttempt({
      routeKey: `lan:${server.lanIp}:${primary.port}`,
      connectionPath: 'lan',
      targetHost: server.lanIp,
      targetPort: primary.port,
    });
  }

  if (primary.jumpHost) {
    const jumpServer = findJumpServer(primary.jumpHost, allServers, visited);
    if (jumpServer) {
      // Over a LAN jump host, try LAN IP first (most reliable for mobile/split-ACL peers), then Tailscale IP
      const jumpTargets = [server.lanIp, primary.host].filter(
        (ip, idx, arr): ip is string => Boolean(ip) && arr.indexOf(ip) === idx,
      );
      for (const targetIp of jumpTargets) {
        pushAttempt({
          routeKey: `jump:${jumpServer.id}:${targetIp}:${primary.port}`,
          connectionPath: `jump:${jumpServer.id}`,
          targetHost: targetIp,
          targetPort: primary.port,
          jumpServer,
        });
      }
    }
  }

  const cachedHint = routeHintCache.get(server.id);
  if (cachedHint && cachedHint.expiresAt > Date.now()) {
    attempts.sort((a, b) => {
      if (a.routeKey === cachedHint.routeKey) return -1;
      if (b.routeKey === cachedHint.routeKey) return 1;
      return 0;
    });
  }

  return attempts;
}

function openJumpForwardStream(
  jumpClient: Client,
  targetHost: string,
  targetPort: number,
  timeoutMs = 2800,
): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`ProxyJump forwardOut timed out connecting to ${targetHost}:${targetPort}`));
    }, timeoutMs);

    jumpClient.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, stream) => {
      if (settled) {
        try {
          stream?.close();
        } catch {
          // ignore
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err || !stream) {
        reject(err || new Error(`ProxyJump forwardOut failed for ${targetHost}:${targetPort}`));
        return;
      }
      resolve(stream);
    });
  });
}

function shouldRetryNextKey(err: Error & { level?: string; isHostKeyError?: boolean }): boolean {
  if (err instanceof SshHostKeyError || err.isHostKeyError) return false;
  if (err.level === 'client-authentication') return true;
  return /auth|key|passphrase|signature|method|parse|decrypt|cipher|agent/i.test(err.message);
}

export class SshHostKeyError extends Error {
  readonly isHostKeyError = true;
  readonly code = 'ERR_SSH_HOST_KEY';
  readonly reason: 'unknown' | 'changed' | 'revoked';
  readonly fingerprint: string;

  constructor(reason: 'unknown' | 'changed' | 'revoked', fingerprint: string, message: string) {
    super(message);
    this.name = 'SshHostKeyError';
    this.reason = reason;
    this.fingerprint = fingerprint;
  }
}

export function isStrictSshHostKeyEnabled(): boolean {
  const raw = process.env.SSH_STRICT_HOST_KEY?.trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

export function getKnownHostsPaths(): string[] {
  const override = process.env.HOMELAB_KNOWN_HOSTS?.trim();
  if (override) {
    return [expandTilde(override)];
  }
  return ['/app/keys/known_hosts', path.join(os.homedir(), '.ssh', 'known_hosts')];
}

export function formatSshFingerprint(keyBuf: Buffer): string {
  return `SHA256:${crypto.createHash('sha256').update(keyBuf).digest('base64').replace(/=+$/, '')}`;
}

function readSshKeyType(keyBuf: Buffer): string {
  if (keyBuf.length < 4) return 'unknown';
  const len = keyBuf.readUInt32BE(0);
  if (len === 0 || 4 + len > keyBuf.length) return 'unknown';
  return keyBuf.subarray(4, 4 + len).toString('utf8');
}

interface KnownHostEntry {
  marker?: 'revoked';
  patternsToken: string;
  keyType: string;
  keyBuf: Buffer;
}

function parseKnownHostsFiles(paths: string[]): KnownHostEntry[] {
  const entries: KnownHostEntry[] = [];
  for (const filePath of paths) {
    if (!fs.existsSync(filePath)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(/\s+/);
      let idx = 0;
      let marker: 'revoked' | undefined;
      if (parts[idx]?.startsWith('@')) {
        const tag = parts[idx].toLowerCase();
        if (tag === '@revoked') {
          marker = 'revoked';
          idx += 1;
        } else {
          // Skip @cert-authority and unrecognized markers for raw host key verification
          continue;
        }
      }
      const patternsToken = parts[idx];
      const keyType = parts[idx + 1];
      const keyBase64 = parts[idx + 2];
      if (!patternsToken || !keyType || !keyBase64) continue;

      const keyBuf = Buffer.from(keyBase64, 'base64');
      if (keyBuf.length < 4) continue;
      entries.push({ marker, patternsToken, keyType, keyBuf });
    }
  }
  return entries;
}

function matchSingleKnownHostPattern(pattern: string, hostLower: string, port: number): boolean {
  const lookupName = port === 22 ? hostLower : `[${hostLower}]:${port}`;
  if (pattern.startsWith('|1|')) {
    const hashParts = pattern.split('|');
    if (hashParts.length !== 4 || !hashParts[2] || !hashParts[3]) return false;
    try {
      const salt = Buffer.from(hashParts[2], 'base64');
      const expected = Buffer.from(hashParts[3], 'base64');
      if (!salt.length || !expected.length) return false;
      const hmac = crypto.createHmac('sha1', salt).update(lookupName, 'utf8').digest();
      return hmac.length === expected.length && crypto.timingSafeEqual(hmac, expected);
    } catch {
      return false;
    }
  }

  const patLower = pattern.toLowerCase();
  if (matchHostPattern(patLower, lookupName)) {
    return true;
  }
  if (port === 22 && patLower === `[${hostLower}]:22`) {
    return true;
  }
  return false;
}

function matchesKnownHostLine(patternsToken: string, host: string, port: number): boolean {
  let hostLower = host.trim().toLowerCase();
  if (hostLower.startsWith('[') && hostLower.endsWith(']')) {
    hostLower = hostLower.slice(1, -1);
  }
  let matched = false;
  for (const token of patternsToken.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const negated = trimmed.startsWith('!');
    const pattern = negated ? trimmed.slice(1) : trimmed;
    if (!pattern) continue;
    const hit = matchSingleKnownHostPattern(pattern, hostLower, port);
    if (negated && hit) return false;
    if (!negated && hit) matched = true;
  }
  return matched;
}

export function verifySshHostKey(
  host: string,
  port: number,
  presentedKeyBuf: Buffer,
  knownHostsPaths = getKnownHostsPaths(),
): { trusted: true } | { trusted: false; error: SshHostKeyError } {
  const fingerprint = formatSshFingerprint(presentedKeyBuf);
  const keyType = readSshKeyType(presentedKeyBuf);
  const targetLabel = port === 22 ? host : `[${host}]:${port}`;
  const pathsDesc = knownHostsPaths.join(', ');
  const entries = parseKnownHostsFiles(knownHostsPaths);

  const matchingEntries = entries.filter((entry) => matchesKnownHostLine(entry.patternsToken, host, port));
  const revokedMatch = matchingEntries.find(
    (entry) =>
      entry.marker === 'revoked' &&
      entry.keyBuf.length === presentedKeyBuf.length &&
      crypto.timingSafeEqual(entry.keyBuf, presentedKeyBuf),
  );
  if (revokedMatch) {
    return {
      trusted: false,
      error: new SshHostKeyError(
        'revoked',
        fingerprint,
        `SSH host key for ${targetLabel} (${keyType} ${fingerprint}) is marked @revoked in known_hosts (${pathsDesc}). Refusing connection.`,
      ),
    };
  }

  const normalEntries = matchingEntries.filter((entry) => entry.marker !== 'revoked');
  const trustedMatch = normalEntries.some(
    (entry) =>
      entry.keyBuf.length === presentedKeyBuf.length &&
      crypto.timingSafeEqual(entry.keyBuf, presentedKeyBuf),
  );
  if (trustedMatch) {
    return { trusted: true };
  }

  const keyscanCmd =
    port === 22
      ? `ssh-keyscan -H ${host} >> ~/.ssh/known_hosts`
      : `ssh-keyscan -H -p ${port} ${host} >> ~/.ssh/known_hosts`;

  if (normalEntries.length === 0) {
    return {
      trusted: false,
      error: new SshHostKeyError(
        'unknown',
        fingerprint,
        `Unknown SSH host key for ${targetLabel} (${keyType} ${fingerprint}). Checked known_hosts: ${pathsDesc}. Verify the fingerprint and add it (${keyscanCmd}, or set HOMELAB_KNOWN_HOSTS), or set SSH_STRICT_HOST_KEY=false to bypass (insecure).`,
      ),
    };
  }

  const expectedDesc = normalEntries
    .map((entry) => `${entry.keyType} ${formatSshFingerprint(entry.keyBuf)}`)
    .join(', ');
  return {
    trusted: false,
    error: new SshHostKeyError(
      'changed',
      fingerprint,
      `SSH HOST KEY MISMATCH / CHANGED for ${targetLabel}! Server presented ${keyType} ${fingerprint}, expected ${expectedDesc} from known_hosts (${pathsDesc}). Possible MITM or rebuilt host. Remove the stale entry (ssh-keygen -R "${targetLabel}") and re-verify before reconnecting.`,
    ),
  };
}

let strictHostKeyWarningLogged = false;
function prepareVerifiedConnectConfig(
  cfg: ConnectConfig,
  host: string,
  port: number,
): { connectConfig: ConnectConfig; getHostVerifyError: () => SshHostKeyError | null } {
  if (!isStrictSshHostKeyEnabled()) {
    if (!strictHostKeyWarningLogged) {
      strictHostKeyWarningLogged = true;
      logger.warn('[security] SSH_STRICT_HOST_KEY=false — SSH host key verification is disabled.');
    }
    return { connectConfig: cfg, getHostVerifyError: () => null };
  }

  let verifyFailure: SshHostKeyError | null = null;
  return {
    connectConfig: {
      ...cfg,
      hostVerifier: (keyBuf: Buffer) => {
        const verdict = verifySshHostKey(host, port, keyBuf);
        if (!verdict.trusted) {
          verifyFailure = verdict.error;
          return false;
        }
        verifyFailure = null;
        return true;
      },
    },
    getHostVerifyError: () => verifyFailure,
  };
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
      const { connectConfig, getHostVerifyError } = prepareVerifiedConnectConfig(
        cfg,
        cfg.host || '',
        cfg.port || 22,
      );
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
          const finalErr = getHostVerifyError() ?? err;
          errors.push(finalErr.message);
          try {
            client.end();
          } catch {
            // ignore
          }
          if (idx < configs.length && shouldRetryNextKey(finalErr as Error & { level?: string; isHostKeyError?: boolean })) {
            tryNext();
          } else {
            reject(finalErr);
          }
        })
        .connect(connectConfig);
    };

    tryNext();
  });
}

async function connectOverJumpWithFallback(
  targetConfigs: ConnectConfig[],
  jumpClient: Client,
  targetHost: string,
  targetPort: number,
): Promise<Client> {
  const errors: string[] = [];
  for (let i = 0; i < targetConfigs.length; i++) {
    const cfg = targetConfigs[i];
    const { connectConfig, getHostVerifyError } = prepareVerifiedConnectConfig(
      { ...cfg, host: targetHost, port: targetPort },
      targetHost,
      targetPort,
    );
    const sock = await openJumpForwardStream(jumpClient, targetHost, targetPort);
    try {
      const client = await new Promise<Client>((resolve, reject) => {
        const inner = new Client();
        let settled = false;
        inner
          .on('ready', () => {
            settled = true;
            resolve(inner);
          })
          .on('error', (err) => {
            if (settled) return;
            settled = true;
            const finalErr = getHostVerifyError() ?? err;
            try {
              inner.end();
            } catch {
              // ignore
            }
            try {
              sock.close();
            } catch {
              // ignore
            }
            reject(finalErr);
          })
          .connect({ ...connectConfig, sock });
      });
      return client;
    } catch (err) {
      const typedErr = err as Error & { level?: string; isHostKeyError?: boolean };
      errors.push(typedErr.message);
      if (i < targetConfigs.length - 1 && shouldRetryNextKey(typedErr)) {
        continue;
      }
      if (typedErr instanceof SshHostKeyError || typedErr.isHostKeyError) {
        throw typedErr;
      }
      throw new Error(errors[errors.length - 1] || typedErr.message, { cause: err });
    }
  }
  throw new Error(errors[errors.length - 1] || 'ProxyJump authentication failed');
}

async function connectWithRouting(
  server: ServerConfig,
  allServers: ReadonlyArray<ServerConfig> = clusterServersRegistry,
  visited: Set<string> = new Set(),
): Promise<SshConnectResult> {
  if (visited.has(server.id)) {
    throw new Error(`Circular SSH jumpHost detected at ${server.id}`);
  }
  const nextVisited = new Set(visited);
  nextVisited.add(server.id);

  const attempts = buildRouteAttempts(server, allServers, nextVisited);
  const errors: string[] = [];

  for (const attempt of attempts) {
    if (!attempt.jumpServer) {
      try {
        await checkTcpReachable(attempt.targetHost, attempt.targetPort, 1200);
        const configs = resolveConnectionTuple(server, attempt.targetHost).configs;
        const client = await connectWithFallback(configs);
        serverConnectionMeta.set(server.id, {
          connectionPath: attempt.connectionPath,
          resolvedHost: attempt.targetHost,
          resolvedPort: attempt.targetPort,
          lastSuccessAt: new Date().toISOString(),
        });
        routeHintCache.set(server.id, {
          routeKey: attempt.routeKey,
          expiresAt: Date.now() + ROUTE_CACHE_TTL_MS,
        });
        return {
          client,
          connectionPath: attempt.connectionPath,
          resolvedHost: attempt.targetHost,
          resolvedPort: attempt.targetPort,
        };
      } catch (err) {
        errors.push(`${attempt.connectionPath} (${attempt.targetHost}): ${err instanceof Error ? err.message : String(err)}`);
      }
      continue;
    }

    if (nextVisited.size >= 3) continue; // cap tunnel depth to 2 hops

    let jumpRes: SshConnectResult | null = null;
    try {
      jumpRes = await connectWithRouting(attempt.jumpServer, allServers, nextVisited);
      const configs = resolveConnectionTuple(server, attempt.targetHost).configs;
      const client = await connectOverJumpWithFallback(
        configs,
        jumpRes.client,
        attempt.targetHost,
        attempt.targetPort,
      );
      const cleanupJump = () => {
        try {
          jumpRes?.client.end();
        } catch {
          // ignore
        }
        try {
          jumpRes?.cleanupJump?.();
        } catch {
          // ignore
        }
      };
      serverConnectionMeta.set(server.id, {
        connectionPath: attempt.connectionPath,
        resolvedHost: attempt.targetHost,
        resolvedPort: attempt.targetPort,
        lastSuccessAt: new Date().toISOString(),
      });
      routeHintCache.set(server.id, {
        routeKey: attempt.routeKey,
        expiresAt: Date.now() + ROUTE_CACHE_TTL_MS,
      });
      return {
        client,
        connectionPath: attempt.connectionPath,
        resolvedHost: attempt.targetHost,
        resolvedPort: attempt.targetPort,
        cleanupJump,
      };
    } catch (err) {
      try {
        jumpRes?.client.end();
      } catch {
        // ignore
      }
      try {
        jumpRes?.cleanupJump?.();
      } catch {
        // ignore
      }
      errors.push(`${attempt.connectionPath} -> ${attempt.targetHost}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  routeHintCache.delete(server.id);
  throw new Error(errors.join(' | ') || `Unable to reach ${server.id} via any configured SSH route`);
}

async function acquirePooledClient(server: ServerConfig): Promise<PooledSshEntry> {
  const { key } = resolveConnectionTuple(server);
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

  const connectPromise = connectWithRouting(server)
    .then(({ client, cleanupJump, connectionPath, resolvedHost, resolvedPort }) => {
      const entry: PooledSshEntry = {
        key,
        client,
        cleanupJump,
        connectionPath,
        resolvedHost,
        resolvedPort,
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

export interface SshExecResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number | null;
}

/** Largest legitimate output is an exec-fallback file download (25 MiB) plus headroom. */
export const MAX_SSH_EXEC_STDOUT_BYTES = 36 * 1024 * 1024;
export const MAX_SSH_EXEC_STDERR_CHARS = 64 * 1024;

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
      let stdoutBytes = 0;
      let stderr = '';
      if (options.stdinData !== undefined) {
        stream.write(options.stdinData);
      }
      // Always close stdin on non-interactive exec so commands never stall waiting for EOF.
      stream.end();
      stream.on('data', (chunk: Buffer) => {
        if (settled) return;
        stdoutBytes += chunk.length;
        if (stdoutBytes > MAX_SSH_EXEC_STDOUT_BYTES) {
          // A misbehaving or compromised host must not be able to exhaust dashboard memory.
          try {
            stream.close();
          } catch {
            // ignore
          }
          finish(new Error(`SSH command output exceeded ${MAX_SSH_EXEC_STDOUT_BYTES} byte limit on ${serverId}`));
          return;
        }
        stdoutChunks.push(Buffer.from(chunk));
      });
      stream.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_SSH_EXEC_STDERR_CHARS) {
          stderr += chunk.toString('utf8').slice(0, MAX_SSH_EXEC_STDERR_CHARS - stderr.length);
        }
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
  connectionPath?: string;
  resolvedHost?: string;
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
      // Each sftp() call opens a channel on the shared connection; without end() the channels
      // accumulate until sshd's MaxSessions is exhausted and telemetry exec on the host fails.
      const release = () => {
        try {
          sftp.end();
        } catch {
          // channel already closed
        }
      };
      if (settled) {
        release();
        return;
      }
      void fn(sftp).then(
        (res) => {
          release();
          finish(undefined, res);
        },
        (fnErr) => {
          release();
          finish(fnErr);
        },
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
  const { client, cleanupJump, connectionPath, resolvedHost } = await connectWithRouting(server);

  return new Promise((resolve, reject) => {
    client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        client.end();
        cleanupJump?.();
        reject(err);
        return;
      }
      resolve({
        client,
        stream,
        connectionPath,
        resolvedHost,
        close: () => {
          try {
            stream.close();
          } catch {
            // ignore
          }
          client.end();
          cleanupJump?.();
        },
      });
    });
  });
}

export async function openSshExecStream(
  server: ServerConfig,
  command: string,
): Promise<SshSessionHandle> {
  const { client, cleanupJump, connectionPath, resolvedHost } = await connectWithRouting(server);

  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        client.end();
        cleanupJump?.();
        reject(err);
        return;
      }
      resolve({
        client,
        stream,
        connectionPath,
        resolvedHost,
        close: () => {
          try {
            stream.close();
          } catch {
            // ignore
          }
          client.end();
          cleanupJump?.();
        },
      });
    });
  });
}
