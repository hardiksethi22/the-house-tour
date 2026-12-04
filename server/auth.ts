import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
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

export function extractProxyUser(req: IncomingMessage): string | undefined {
  if (!isTrustProxyAuth()) return undefined;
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
