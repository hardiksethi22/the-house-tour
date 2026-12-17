import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/** Probe bodies are small JSON/HTML documents; anything larger is truncated. */
export const MAX_PROBE_BODY_BYTES = 512 * 1024;

const BENIGN_HEADER_NAMES = new Set(['accept', 'accept-language', 'user-agent', 'content-type', 'cache-control']);

const SELF_SIGNED_CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

export interface HttpProbeResult {
  ok: boolean;
  status: number;
  bodyText?: string;
  selfSigned?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

function extractCauseCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.cause?.code || e.code;
}

function extractCauseMessage(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err);
  const e = err as { message?: string; cause?: { message?: string } };
  return e.cause?.message || e.message || String(err);
}

/** True for loopback, RFC1918, link-local, Tailscale CGNAT (100.64/10) and IPv6 ULA/link-local addresses. */
export function isPrivateOrTailnetIp(address: string): boolean {
  let ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) ip = mapped[1];
  const family = net.isIP(ip);
  if (family === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (family === 6) {
    if (ip === '::1') return true;
    const first = parseInt(ip.split(':')[0] || '0', 16);
    // fc00::/7 (ULA, includes Tailscale fd7a:115c:a1e0::/48) and fe80::/10 (link-local)
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

export function sendsCredentialHeaders(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((name) => !BENIGN_HEADER_NAMES.has(name.toLowerCase()));
}

export type TlsFallbackDecision =
  | { allowed: true; pinnedAddress?: { address: string; family: number } }
  | { allowed: false; reason: string };

/**
 * Decide whether a request that failed TLS verification may be retried with
 * verification disabled. Self-signed certificates are common on LAN/tailnet
 * services, but sending credentials over an unverified connection to a public
 * address would hand them to anyone able to intercept the route. The retry is
 * therefore allowed only when every resolved address is private/tailnet (and the
 * connection is pinned to that address to avoid DNS rebinding), or when the
 * request carries no credentials (a plain reachability probe).
 */
export function decideTlsFallback(
  resolved: Array<{ address: string; family: number }>,
  headers: Record<string, string>,
): TlsFallbackDecision {
  if (resolved.length > 0 && resolved.every((r) => isPrivateOrTailnetIp(r.address))) {
    return { allowed: true, pinnedAddress: resolved[0] };
  }
  if (!sendsCredentialHeaders(headers)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: 'TLS certificate not trusted and host is not on a private or tailnet address; credentials were not sent',
  };
}

async function resolveHostAddresses(hostname: string): Promise<Array<{ address: string; family: number }>> {
  const bare = hostname.replace(/^\[|\]$/g, '');
  const family = net.isIP(bare);
  if (family) return [{ address: bare, family }];
  try {
    return await dns.promises.lookup(bare, { all: true });
  } catch {
    return [];
  }
}

async function readResponseBodyBounded(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining));
        total = maxBytes;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function requestWithNodeHttps(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs: number,
  readBody: boolean,
  pinnedAddress?: { address: string; family: number },
): Promise<HttpProbeResult> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      resolve({ ok: false, status: 0, errorMessage: 'Invalid URL' });
      return;
    }

    const transport = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (res: HttpProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers,
        timeout: timeoutMs,
        ...(parsed.protocol === 'https:' ? { rejectUnauthorized: false } : {}),
        ...(pinnedAddress
          ? {
              lookup: ((_host: string, opts: dns.LookupOptions, cb: (...args: unknown[]) => void) => {
                if (opts?.all) cb(null, [pinnedAddress]);
                else cb(null, pinnedAddress.address, pinnedAddress.family);
              }) as unknown as typeof dns.lookup,
            }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (!readBody) {
          res.resume();
          finish({ ok: status > 0 && status < 400, status, selfSigned: parsed.protocol === 'https:' });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          const remaining = MAX_PROBE_BODY_BYTES - total;
          if (chunk.length >= remaining) {
            chunks.push(chunk.subarray(0, remaining));
            total = MAX_PROBE_BODY_BYTES;
            finish({
              ok: status >= 200 && status < 300,
              status,
              bodyText: Buffer.concat(chunks).toString('utf8'),
              selfSigned: parsed.protocol === 'https:',
            });
            res.destroy();
            return;
          }
          chunks.push(chunk);
          total += chunk.length;
        });
        res.on('end', () => {
          finish({
            ok: status >= 200 && status < 300,
            status,
            bodyText: Buffer.concat(chunks).toString('utf8'),
            selfSigned: parsed.protocol === 'https:',
          });
        });
        res.on('error', (err) => {
          finish({
            ok: false,
            status: 0,
            errorCode: extractCauseCode(err),
            errorMessage: extractCauseMessage(err),
          });
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error(`Timeout (${(timeoutMs / 1000).toFixed(1)}s)`));
    }, timeoutMs);

    req.on('timeout', () => {
      req.destroy(new Error(`Timeout (${(timeoutMs / 1000).toFixed(1)}s)`));
    });

    req.on('error', (err) => {
      finish({
        ok: false,
        status: 0,
        errorCode: extractCauseCode(err),
        errorMessage: extractCauseMessage(err),
      });
    });

    req.end();
  });
}

export async function probeHttpEndpoint(
  url: string,
  options: {
    timeoutMs?: number;
    headers?: Record<string, string>;
    readBody?: boolean;
    allowSelfSignedFallback?: boolean;
  } = {},
): Promise<HttpProbeResult> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const headers = options.headers ?? {};
  const readBody = options.readBody ?? false;
  const allowSelfSignedFallback = options.allowSelfSignedFallback ?? true;

  // fetch() also resolves data: and blob: URLs; probes are only meaningful over HTTP(S).
  let scheme: string;
  try {
    scheme = new URL(url).protocol;
  } catch {
    return { ok: false, status: 0, errorCode: 'INVALID_URL', errorMessage: 'Invalid probe URL' };
  }
  if (scheme !== 'http:' && scheme !== 'https:') {
    return { ok: false, status: 0, errorCode: 'UNSUPPORTED_SCHEME', errorMessage: `Unsupported URL scheme ${scheme}` };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'manual',
    });
    let bodyText: string | undefined;
    // The abort timer stays armed while the body is read so a slow-drip response cannot stall polling.
    if (readBody && res.status >= 200 && res.status < 300) {
      bodyText = await readResponseBodyBounded(res, MAX_PROBE_BODY_BYTES);
    } else {
      await res.body?.cancel().catch(() => {});
    }
    clearTimeout(timer);
    return {
      ok: res.status > 0 && res.status < 400,
      status: res.status,
      bodyText,
      selfSigned: false,
    };
  } catch (err) {
    clearTimeout(timer);
    const code = extractCauseCode(err);
    const msg = extractCauseMessage(err);

    if (allowSelfSignedFallback && url.startsWith('https://')) {
      let hostname: string;
      try {
        hostname = new URL(url).hostname;
      } catch {
        hostname = '';
      }
      const isTlsError =
        (code && SELF_SIGNED_CERT_CODES.has(code)) ||
        /self[- ]signed|certificate|altname/i.test(msg);
      if (isTlsError && hostname) {
        const decision = decideTlsFallback(await resolveHostAddresses(hostname), headers);
        if (decision.allowed) {
          return requestWithNodeHttps(url, headers, timeoutMs, readBody, decision.pinnedAddress);
        }
        return { ok: false, status: 0, errorCode: code || 'TLS_UNTRUSTED', errorMessage: decision.reason };
      }
    }

    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      errorCode: isAbort ? 'ABORT_ERR' : code,
      errorMessage: isAbort ? `Timeout (${(timeoutMs / 1000).toFixed(1)}s)` : code || msg,
    };
  }
}
