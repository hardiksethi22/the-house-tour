import http from 'node:http';
import https from 'node:https';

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

function isPrivateOrTailnetHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local') || h.endsWith('.ts.net')) {
    return true;
  }
  const ipv4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function requestWithNodeHttps(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs: number,
  readBody: boolean,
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
          if (total < 512 * 1024) {
            chunks.push(chunk);
            total += chunk.length;
          }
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'manual',
    });
    clearTimeout(timer);
    let bodyText: string | undefined;
    if (readBody && res.status >= 200 && res.status < 300) {
      bodyText = await res.text();
    } else {
      await res.body?.cancel().catch(() => {});
    }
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
      if (isTlsError && (isPrivateOrTailnetHost(hostname) || Boolean(code))) {
        return requestWithNodeHttps(url, headers, timeoutMs, readBody);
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
