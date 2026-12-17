import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import bcrypt from 'bcryptjs';

export const SESSION_COOKIE_NAME = 'homelab_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function isReadOnlyMode(): boolean {
  return process.env.READ_ONLY === 'true' || process.env.READ_ONLY === '1';
}

export function isTrustProxyAuth(): boolean {
  return process.env.TRUST_PROXY_AUTH === 'true' || process.env.TRUST_PROXY_AUTH === '1';
}

export function getAdminPasswordHash(): string | undefined {
  const h = process.env.ADMIN_PASSWORD_HASH?.trim();
  return h || undefined;
}

export function getAuthMode(): 'none' | 'proxy' | 'password' {
  if (isTrustProxyAuth()) return 'proxy';
  if (getAdminPasswordHash()) return 'password';
  return 'none';
}

export function getBindHost(): string {
  const host = process.env.HOST?.trim();
  return host || '127.0.0.1';
}

export function isAllowInsecureNoAuth(): boolean {
  return process.env.ALLOW_INSECURE_NO_AUTH === 'true' || process.env.ALLOW_INSECURE_NO_AUTH === '1';
}

export function isLoopbackHost(host: string): boolean {
  const clean = normalizeIp(host);
  if (!clean) return false;
  if (clean === 'localhost' || clean === '::1') return true;
  if (net.isIPv4(clean) && clean.startsWith('127.')) return true;
  return false;
}

export function canSwitchLiveMode(): { allowed: boolean; reason?: string } {
  if (isReadOnlyMode()) {
    return { allowed: false, reason: 'Mode switching is disabled in READ_ONLY mode' };
  }
  if (getAuthMode() === 'none' && !isLoopbackHost(getBindHost()) && !isAllowInsecureNoAuth()) {
    return {
      allowed: false,
      reason: 'Switching from demo mode to live mode requires authentication or loopback binding',
    };
  }
  return { allowed: true };
}

export function validateStartupSecurity(options: {
  bindHost: string;
  demoMode: boolean;
}): { warning?: string } {
  if (getAuthMode() !== 'none' || isLoopbackHost(options.bindHost)) {
    return {};
  }

  if (options.demoMode && !isAllowInsecureNoAuth()) {
    return {
      warning: `[homelab-dashboard] WARNING: Starting in DEMO_MODE on non-loopback host (${options.bindHost}) without authentication; switching to live mode is blocked.`,
    };
  }

  if (isAllowInsecureNoAuth()) {
    return {
      warning: `[homelab-dashboard] LOUD SECURITY WARNING: Starting WITHOUT authentication on non-loopback host (${options.bindHost}) because ALLOW_INSECURE_NO_AUTH=true. Note READ_ONLY does not hide files/logs; configure ADMIN_PASSWORD_HASH or TRUST_PROXY_AUTH=true as soon as possible.`,
    };
  }

  throw new Error(
    [
      `[homelab-dashboard] Refusing to start: authentication is disabled (no ADMIN_PASSWORD_HASH and TRUST_PROXY_AUTH=false) while HOST=${options.bindHost} is non-loopback.`,
      `Note: READ_ONLY=true is NOT a substitute for authentication because logs, telemetry, and files remain readable.`,
      `Fix one of:`,
      `  1) Leave HOST=127.0.0.1 and proxy via Caddy or Tailscale Serve, OR`,
      `  2) Set ADMIN_PASSWORD_HASH (via npm run hash-password) or TRUST_PROXY_AUTH=true with TRUSTED_PROXY_IPS, OR`,
      `  3) Set DEMO_MODE=true (live switching blocked), OR`,
      `  4) Explicitly opt in with ALLOW_INSECURE_NO_AUTH=true (unsafe).`,
    ].join('\n'),
  );
}

export function normalizeIp(rawIp?: string): string {
  if (!rawIp) return '';
  let clean = rawIp.trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx > 0) {
    clean = clean.slice(0, zoneIdx);
  }
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return mapped;
    }
  }
  return clean;
}

export function getTrustedProxyIps(): string[] {
  const raw = process.env.TRUSTED_PROXY_IPS?.trim();
  if (!raw) {
    return ['127.0.0.1', '::1'];
  }
  if (raw.toLowerCase() === 'none') {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => {
      const trimmed = entry.trim();
      if (!trimmed) return '';
      const slash = trimmed.indexOf('/');
      if (slash > 0) {
        return `${normalizeIp(trimmed.slice(0, slash))}${trimmed.slice(slash)}`;
      }
      return normalizeIp(trimmed);
    })
    .filter(Boolean);
}

export function isTrustedProxyRemoteAddress(remoteAddress?: string): boolean {
  const clientIp = normalizeIp(remoteAddress);
  if (!clientIp || net.isIP(clientIp) === 0) return false;
  const family: 'ipv4' | 'ipv6' = net.isIPv4(clientIp) ? 'ipv4' : 'ipv6';
  const trusted = getTrustedProxyIps();

  for (const entry of trusted) {
    const slash = entry.indexOf('/');
    if (slash > 0) {
      const netAddr = entry.slice(0, slash);
      const prefix = Number(entry.slice(slash + 1));
      const netType = net.isIPv4(netAddr) ? 'ipv4' : net.isIPv6(netAddr) ? 'ipv6' : null;
      if (!netType || netType !== family || Number.isNaN(prefix)) continue;
      try {
        const block = new net.BlockList();
        block.addSubnet(netAddr, prefix, netType);
        if (block.check(clientIp, family)) return true;
      } catch {
        // Ignore invalid CIDR entry
      }
      continue;
    }

    if (entry === clientIp) {
      return true;
    }
  }
  return false;
}

export function extractProxyUser(req: IncomingMessage): string | undefined {
  if (!isTrustProxyAuth()) return undefined;
  // Never inspect X-Forwarded-For for proxy trust; verify direct peer socket address only
  if (!isTrustedProxyRemoteAddress(req.socket?.remoteAddress)) {
    return undefined;
  }
  const candidates = [
    req.headers['tailscale-user-login'],
    req.headers['remote-user'],
    req.headers['x-forwarded-user'],
  ];
  for (const val of candidates) {
    const str = Array.isArray(val) ? val[0] : val;
    if (typeof str === 'string' && str.trim()) {
      return str.trim();
    }
  }
  return undefined;
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `$scrypt$${salt}$${hash}`;
}

export function verifyPasswordHash(password: string, storedHash: string): boolean {
  if (!password || !storedHash) return false;
  if (storedHash.startsWith('$scrypt$')) {
    const parts = storedHash.split('$');
    // ['', 'scrypt', salt, hashHex]
    if (parts.length !== 4 || !parts[2] || !parts[3]) return false;
    try {
      const derived = crypto.scryptSync(password, parts[2], 64);
      const expected = Buffer.from(parts[3], 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  if (/^\$2[aby]\$/.test(storedHash)) {
    try {
      return bcrypt.compareSync(password, storedHash);
    } catch {
      return false;
    }
  }
  return false;
}

function getSessionSecret(): Buffer {
  const explicit = process.env.SESSION_SECRET?.trim();
  const base = explicit || getAdminPasswordHash() || 'fallback-dev-secret';
  return crypto.createHmac('sha256', 'homelab-dashboard-session-v1').update(base).digest();
}

export function createSessionToken(username = 'admin'): string {
  const payloadObj = { u: username, exp: Date.now() + SESSION_TTL_MS };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token?: string): { valid: boolean; user?: string } {
  if (!token) return { valid: false };
  const dot = token.indexOf('.');
  if (dot <= 0) return { valid: false };
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payloadB64 || !sig) return { valid: false };

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      u?: string;
      exp?: number;
    };
    if (!decoded.exp || Date.now() > decoded.exp) {
      return { valid: false };
    }
    return { valid: true, user: decoded.u || 'admin' };
  } catch {
    return { valid: false };
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export interface AuthEvaluation {
  authenticated: boolean;
  mode: 'none' | 'proxy' | 'password';
  user?: string;
  reason?: string;
}

export function evaluateRequestAuth(req: IncomingMessage): AuthEvaluation {
  const trustProxy = isTrustProxyAuth();
  const passwordHash = getAdminPasswordHash();

  if (!trustProxy && !passwordHash) {
    return { authenticated: true, mode: 'none' };
  }

  if (trustProxy) {
    const proxyUser = extractProxyUser(req);
    if (proxyUser) {
      return { authenticated: true, mode: 'proxy', user: proxyUser };
    }
    if (!passwordHash) {
      return {
        authenticated: false,
        mode: 'proxy',
        reason: 'Missing ForwardAuth identity header (Remote-User / Tailscale-User-Login)',
      };
    }
  }

  if (passwordHash) {
    const cookies = parseCookieHeader(req.headers.cookie);
    const session = verifySessionToken(cookies[SESSION_COOKIE_NAME]);
    if (session.valid) {
      return { authenticated: true, mode: 'password', user: session.user };
    }
    return {
      authenticated: false,
      mode: 'password',
      reason: 'Authentication required',
    };
  }

  return { authenticated: false, mode: trustProxy ? 'proxy' : 'password', reason: 'Unauthorized' };
}

export function isAllowedWsOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    return process.env.REQUIRE_WS_ORIGIN !== 'true';
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  const allowedEnv = process.env.ALLOWED_ORIGINS?.trim();
  if (allowedEnv) {
    const allowed = allowedEnv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowed.some((item) => item === origin || item === parsedOrigin.host || item === parsedOrigin.hostname)) {
      return true;
    }
  }

  const hostHeader = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  if (!hostHeader) return false;
  const requestHostname = hostHeader.split(':')[0].toLowerCase();
  return (
    parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase() ||
    parsedOrigin.hostname.toLowerCase() === requestHostname
  );
}
