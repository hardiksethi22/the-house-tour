import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { AppConfig } from '../shared/types.js';
import { decideTlsFallback } from './httpProbe.js';

/** Upper bound on fetched icon payloads and HTML documents scanned for icon links. */
export const MAX_ICON_BYTES = 256 * 1024;
const MAX_HTML_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const MAX_CANDIDATES_PER_BASE = 6;
const REQUEST_TIMEOUT_MS = 3000;
const HIT_TTL_MS = 60 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 128;

const SELF_SIGNED_CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const FALLBACK_ICON_PATHS = ['/favicon.svg', '/apple-touch-icon.png', '/favicon.png', '/favicon.ico'] as const;

const ICON_ACCEPT_HEADER = 'image/svg+xml,image/png,image/webp,image/gif,image/jpeg,image/x-icon,image/*;q=0.8,*/*;q=0.1';

export interface AppIconAsset {
  data: Buffer;
  contentType: string;
}

interface CacheEntry {
  asset: AppIconAsset | null;
  expiresAt: number;
}

interface BinaryFetchResult {
  ok: boolean;
  status: number;
  headers: Headers | http.IncomingHttpHeaders;
  data: Buffer;
}

const iconCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<AppIconAsset | null>>();

export function clearAppIconCache(): void {
  iconCache.clear();
  inFlight.clear();
}

function getHeaderValue(headers: Headers | http.IncomingHttpHeaders, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const val = headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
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

/**
 * Identifies raster/vector icon formats purely by magic bytes so apps that omit
 * Content-Type (or return text/plain error bodies on /favicon.ico) are handled accurately.
 */
export function detectImageMimeType(buf: Buffer): string | null {
  if (buf.length === 0) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a / GIF89a
  if (buf.length >= 6) {
    const sig = buf.subarray(0, 6).toString('ascii');
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'image/gif';
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // ICO: 00 00 01 00 + non-zero image count (bytes 4..5 LE)
  if (
    buf.length >= 6 &&
    buf[0] === 0x00 &&
    buf[1] === 0x00 &&
    buf[2] === 0x01 &&
    buf[3] === 0x00 &&
    buf.readUInt16LE(4) > 0
  ) {
    return 'image/x-icon';
  }

  // SVG: skip optional UTF-8 BOM, whitespace, XML prolog, and leading comments
  let text = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8').replace(/^\uFEFF/, '');
  for (let i = 0; i < 6; i++) {
    const trimmed = text.trimStart();
    if (trimmed.startsWith('<?xml')) {
      const end = trimmed.indexOf('?>');
      if (end < 0) return null;
      text = trimmed.slice(end + 2);
      continue;
    }
    if (trimmed.startsWith('<!--')) {
      const end = trimmed.indexOf('-->');
      if (end < 0) return null;
      text = trimmed.slice(end + 3);
      continue;
    }
    text = trimmed;
    break;
  }
  if (/^<svg(?=[\s>/])/i.test(text)) {
    return 'image/svg+xml';
  }

  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function parseAttributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (let m = attrRe.exec(tag); m !== null; m = attrRe.exec(tag)) {
    const key = m[1].toLowerCase();
    const val = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    if (!attrs.has(key)) attrs.set(key, val);
  }
  return attrs;
}

function parseMaxIconSize(sizes: string | undefined): number {
  if (!sizes) return 0;
  let best = 0;
  for (const part of sizes.toLowerCase().split(/\s+/)) {
    if (part === 'any') return 512;
    const match = part.match(/^(\d+)x(\d+)$/);
    if (match) best = Math.max(best, Number(match[1]), Number(match[2]));
  }
  return best;
}

function decodeDataImageUri(uri: string): AppIconAsset | null {
  if (!uri.toLowerCase().startsWith('data:image/')) return null;
  const comma = uri.indexOf(',');
  if (comma < 0) return null;
  const meta = uri.slice(5, comma).toLowerCase();
  const payload = uri.slice(comma + 1);
  // Guard against oversized payloads before decoding.
  if (payload.length > MAX_ICON_BYTES * 2) return null;
  let data: Buffer;
  try {
    data = meta.includes(';base64')
      ? Buffer.from(payload, 'base64')
      : Buffer.from(decodeURIComponent(payload), 'utf8');
  } catch {
    return null;
  }
  if (data.length === 0 || data.length > MAX_ICON_BYTES) return null;
  const contentType = detectImageMimeType(data);
  return contentType ? { data, contentType } : null;
}

function parseHttpUrl(raw: string, base?: string): URL | null {
  try {
    const parsed = base ? new URL(raw, base) : new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Parses `<link rel="*icon*">` tags from HTML, ranks SVG and high-res touch/PNG icons
 * ahead of legacy favicons, and appends standard fallback paths on the same host.
 */
export function extractIconCandidates(html: string, baseUrl: string): string[] {
  const base = parseHttpUrl(baseUrl);
  if (!base) return [];

  const ranked: Array<{ url: string; score: number }> = [];
  const linkRe = /<link\b[^>]*>/gi;
  for (let m = linkRe.exec(html); m !== null; m = linkRe.exec(html)) {
    const attrs = parseAttributes(m[0]);
    const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const href = (attrs.get('href') ?? '').trim();
    if (!href) continue;

    const isApple = rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed');
    const isIcon = rel.includes('icon');
    if (!isIcon && !isApple) continue;
    // Skip monochrome Safari pinned-tab masks.
    if (rel.includes('mask-icon')) continue;

    const type = (attrs.get('type') ?? '').toLowerCase();
    const size = parseMaxIconSize(attrs.get('sizes'));

    if (href.toLowerCase().startsWith('data:image/')) {
      const score = type.includes('svg') || href.toLowerCase().startsWith('data:image/svg+xml') ? 105 : 70;
      ranked.push({ url: href, score });
      continue;
    }

    const resolved = parseHttpUrl(href, base.href);
    if (!resolved || resolved.hostname.toLowerCase() !== base.hostname.toLowerCase()) continue;

    const pathLower = resolved.pathname.toLowerCase();
    let score = 40;
    if (type.includes('svg') || pathLower.endsWith('.svg')) {
      score = 100;
    } else if (isApple) {
      score = 80 + Math.min(15, Math.floor(size / 32));
    } else if (type.includes('png') || type.includes('webp') || pathLower.endsWith('.png') || pathLower.endsWith('.webp')) {
      score = 60 + Math.min(20, Math.floor(size / 16));
    }
    ranked.push({ url: resolved.href, score });
  }

  ranked.sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of ranked) {
    if (!seen.has(item.url)) {
      seen.add(item.url);
      out.push(item.url);
    }
  }
  for (const fallback of FALLBACK_ICON_PATHS) {
    const resolved = parseHttpUrl(fallback, base.href);
    if (resolved && !seen.has(resolved.href)) {
      seen.add(resolved.href);
      out.push(resolved.href);
    }
  }
  return out;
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

async function readStreamBounded(res: Response, maxBytes: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function fetchBinaryNode(
  url: URL,
  accept: string,
  maxBytes: number,
  pinnedAddress?: { address: string; family: number },
): Promise<BinaryFetchResult | null> {
  return new Promise((resolve) => {
    const transport = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (res: BinaryFetchResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const req = transport.request(
      url,
      {
        method: 'GET',
        headers: { accept },
        timeout: REQUEST_TIMEOUT_MS,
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
        const contentLen = Number(res.headers['content-length']);
        if (Number.isFinite(contentLen) && contentLen > maxBytes) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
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

    const timer = setTimeout(() => req.destroy(new Error('timeout')), REQUEST_TIMEOUT_MS);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => finish(null));
    req.end();
  });
}

async function fetchHop(url: URL, accept: string, maxBytes: number): Promise<BinaryFetchResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url.href, {
      method: 'GET',
      headers: { accept },
      signal: controller.signal,
      redirect: 'manual',
    });
    const contentLen = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, headers: res.headers, data: Buffer.alloc(0) };
    }
    const data = await readStreamBounded(res, maxBytes);
    if (data === null) return null;
    return { ok: res.ok, status: res.status, headers: res.headers, data };
  } catch (err) {
    clearTimeout(timer);
    if (url.protocol === 'https:') {
      const code = extractCauseCode(err);
      const msg = extractCauseMessage(err);
      const isTlsError =
        (code && SELF_SIGNED_CERT_CODES.has(code)) ||
        /self[- ]signed|certificate|altname/i.test(msg);
      if (isTlsError) {
        const decision = decideTlsFallback(await resolveHostAddresses(url.hostname), { accept });
        if (decision.allowed) {
          return fetchBinaryNode(url, accept, maxBytes, decision.pinnedAddress);
        }
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSameHost(
  startUrl: URL,
  accept: string,
  maxBytes: number,
): Promise<{ finalUrl: URL; res: BinaryFetchResult } | null> {
  const originHost = startUrl.hostname.toLowerCase();
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchHop(current, accept, maxBytes);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400 && hop < MAX_REDIRECTS) {
      const loc = getHeaderValue(res.headers, 'location');
      if (!loc) return null;
      const next = parseHttpUrl(loc, current.href);
      if (!next || next.hostname.toLowerCase() !== originHost) return null;
      current = next;
      continue;
    }
    return { finalUrl: current, res };
  }
  return null;
}

async function fetchIconFromBaseUrl(baseUrl: string): Promise<AppIconAsset | null> {
  const start = parseHttpUrl(baseUrl);
  if (!start) return null;

  let candidates: string[] = [];
  let htmlFinalUrl = start;
  const page = await fetchSameHost(start, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', MAX_HTML_BYTES);
  if (page) {
    htmlFinalUrl = page.finalUrl;
    const contentType = (getHeaderValue(page.res.headers, 'content-type') ?? '').toLowerCase();
    if (page.res.ok && page.res.data.length > 0 && (!contentType || contentType.includes('html'))) {
      candidates = extractIconCandidates(page.res.data.toString('utf8'), page.finalUrl.href);
    }
  }
  if (candidates.length === 0) {
    candidates = extractIconCandidates('', htmlFinalUrl.href);
  }

  let attempts = 0;
  for (const candidate of candidates) {
    if (candidate.toLowerCase().startsWith('data:image/')) {
      const inline = decodeDataImageUri(candidate);
      if (inline) return inline;
      continue;
    }
    if (attempts >= MAX_CANDIDATES_PER_BASE) break;
    const parsed = parseHttpUrl(candidate);
    if (!parsed || parsed.hostname.toLowerCase() !== htmlFinalUrl.hostname.toLowerCase()) continue;
    attempts += 1;

    const fetched = await fetchSameHost(parsed, ICON_ACCEPT_HEADER, MAX_ICON_BYTES);
    if (!fetched || !fetched.res.ok || fetched.res.data.length === 0) continue;
    const contentType = detectImageMimeType(fetched.res.data);
    if (contentType) {
      return { data: fetched.res.data, contentType };
    }
  }

  return null;
}

function setCached(key: string, asset: AppIconAsset | null): void {
  if (iconCache.has(key)) iconCache.delete(key);
  while (iconCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = iconCache.keys().next().value;
    if (oldest === undefined) break;
    iconCache.delete(oldest);
  }
  iconCache.set(key, {
    asset,
    expiresAt: Date.now() + (asset ? HIT_TTL_MS : MISS_TTL_MS),
  });
}

export async function fetchAppIcon(app: AppConfig): Promise<AppIconAsset | null> {
  const baseUrls = Array.from(
    new Set([app.url, app.altUrl].filter((u): u is string => typeof u === 'string' && u.length > 0)),
  );
  if (baseUrls.length === 0) return null;

  const cacheKey = `${app.id}::${baseUrls.join('||')}`;
  const cached = iconCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.asset;
  }

  const existing = inFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    try {
      for (const baseUrl of baseUrls) {
        const icon = await fetchIconFromBaseUrl(baseUrl);
        if (icon) {
          setCached(cacheKey, icon);
          return icon;
        }
      }
      setCached(cacheKey, null);
      return null;
    } finally {
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, task);
  return task;
}
