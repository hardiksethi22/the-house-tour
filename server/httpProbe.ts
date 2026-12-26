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
  headers?: Headers | http.IncomingHttpHeaders;
  selfSigned?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface BinaryHttpResult {
  ok: boolean;
  status: number;
  headers: Headers | http.IncomingHttpHeaders;
  data: Buffer;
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
  options: { hasBody?: boolean } = {},
): TlsFallbackDecision {
  if (resolved.length > 0 && resolved.every((r) => isPrivateOrTailnetIp(r.address))) {
    return { allowed: true, pinnedAddress: resolved[0] };
  }
  if (!options.hasBody && !sendsCredentialHeaders(headers)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: 'TLS certificate not trusted and host is not on a private or tailnet address; credentials were not sent',
  };
}

export function isTlsCertError(code: string | undefined, message: string): boolean {
  return (
    Boolean(code && SELF_SIGNED_CERT_CODES.has(code)) ||
    /self[- ]signed|certificate|altname/i.test(message)
  );
}

/**
 * Fetches a raw binary HTTP(S) resource with the same private/tailnet self-signed
 * TLS fallback policy as `probeHttpEndpoint`, rejecting bodies above `maxBytes`.
 */
export function fetchBinaryWithPinnedTls(
  url: URL,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
  pinnedAddress?: { address: string; family: number },
  options: { readBody?: boolean; truncate?: boolean; method?: 'GET' | 'POST'; body?: string } = {},
): Promise<BinaryHttpResult | null> {
  const readBody = options.readBody ?? true;
  const truncate = options.truncate ?? false;
  const method = options.method ?? 'GET';
  const body = options.body;
  return new Promise((resolve) => {
    const transport = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (res: BinaryHttpResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const req = transport.request(
      url,
      {
        method,
        headers,
        timeout: timeoutMs,
        ...(url.protocol === 'https:' ? { rejectUnauthorized: false } : {}),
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
          finish({ ok: status > 0 && status < 400, status, headers: res.headers, data: Buffer.alloc(0) });
          return;
        }
        const contentLen = Number(res.headers['content-length']);
        if (!truncate && Number.isFinite(contentLen) && contentLen > maxBytes) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          if (truncate) {
            const remaining = maxBytes - total;
            if (chunk.length >= remaining) {
              chunks.push(chunk.subarray(0, remaining));
              total = maxBytes;
              finish({
                ok: status >= 200 && status < 300,
                status,
                headers: res.headers,
                data: Buffer.concat(chunks),
              });
              res.destroy();
              return;
            }
            chunks.push(chunk);
            total += chunk.length;
            return;
          }
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish({
            ok: status >= 200 && status < 300,
            status,
            headers: res.headers,
            data: Buffer.concat(chunks),
          });
        });
        res.on('error', () => finish(null));
      },
    );

    const timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => finish(null));
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

export async function resolveHostAddresses(hostname: string): Promise<Array<{ address: string; family: number }>> {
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

async function requestWithNodeHttps(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs: number,
  readBody: boolean,
  pinnedAddress?: { address: string; family: number },
  method: 'GET' | 'POST' = 'GET',
  body?: string,
): Promise<HttpProbeResult> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, status: 0, errorMessage: 'Invalid URL' };
  }
  const res = await fetchBinaryWithPinnedTls(parsed, headers, timeoutMs, MAX_PROBE_BODY_BYTES, pinnedAddress, {
    readBody,
    truncate: true,
    method,
    body,
  });
  if (!res) {
    return { ok: false, status: 0, errorMessage: `Timeout (${(timeoutMs / 1000).toFixed(1)}s)` };
  }
  if (!readBody) {
    return {
      ok: res.status > 0 && res.status < 400,
      status: res.status,
      headers: res.headers,
      selfSigned: parsed.protocol === 'https:',
    };
  }
  return {
    ok: res.ok,
    status: res.status,
    bodyText: res.data.toString('utf8'),
    headers: res.headers,
    selfSigned: parsed.protocol === 'https:',
  };
}

export async function probeHttpEndpoint(
  url: string,
  options: {
    timeoutMs?: number;
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    readBody?: boolean;
    allowSelfSignedFallback?: boolean;
  } = {},
): Promise<HttpProbeResult> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const method = options.method ?? 'GET';
  const headers = options.headers ?? {};
  const body = options.body;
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
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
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
      headers: res.headers,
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
        const decision = decideTlsFallback(await resolveHostAddresses(hostname), headers, {
          hasBody: body !== undefined && body.length > 0,
        });
        if (decision.allowed) {
          return requestWithNodeHttps(url, headers, timeoutMs, readBody, decision.pinnedAddress, method, body);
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
