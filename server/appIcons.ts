import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { AppConfig, ServerConfig } from '../shared/types.js';
import { writeFileAtomicSync } from './atomicWrite.js';
import { isReadOnlyMode } from './auth.js';
import {
  decideTlsFallback,
  fetchBinaryWithPinnedTls,
  isTlsCertError,
  resolveHostAddresses,
  type BinaryHttpResult,
} from './httpProbe.js';
import { execSshRaw } from './sshClient.js';

/** Upper bound on fetched icon payloads and HTML documents scanned for icon links. */
export const MAX_ICON_BYTES = 256 * 1024;
const MAX_HTML_BYTES = 256 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;
const MAX_CANDIDATES_PER_BASE = 8;
const REQUEST_TIMEOUT_MS = 3000;
const HIT_TTL_MS = 60 * 60 * 1000;
const MISS_TTL_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 128;

const FALLBACK_ICON_PATHS = ['favicon.svg', 'apple-touch-icon.png', 'favicon.png', 'favicon.ico'] as const;

const ICON_ACCEPT_HEADER = 'image/svg+xml,image/png,image/webp,image/gif,image/jpeg,image/x-icon,image/*;q=0.8,*/*;q=0.1';

const HTML_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['quot', '"'],
  ['#39', "'"],
  ['apos', "'"],
  ['lt', '<'],
  ['gt', '>'],
]);

const ALLOWED_CACHED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/x-icon',
  'image/svg+xml',
]);

export interface AppIconAsset {
  data: Buffer;
  contentType: string;
}

interface CacheEntry {
  asset: AppIconAsset | null;
  expiresAt: number;
}

interface DiskCacheRecord {
  contentType: string;
  dataB64: string;
  cachedAt: number;
}

const iconCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<AppIconAsset | null>>();

export function resolveIconCacheDir(cwd = process.cwd()): string {
  if (process.env.ICON_CACHE_DIR?.trim()) {
    return path.resolve(process.env.ICON_CACHE_DIR.trim());
  }
  if (fs.existsSync('/app/data')) {
    return '/app/data/icon-cache';
  }
  return path.resolve(cwd, 'data/icon-cache');
}

function diskCacheFileForKey(cacheKey: string): string {
  const hash = crypto.createHash('sha256').update(cacheKey).digest('hex').slice(0, 32);
  return path.join(resolveIconCacheDir(), `${hash}.json`);
}

function readDiskCachedIcon(cacheKey: string): DiskCacheRecord | null {
  try {
    const filePath = diskCacheFileForKey(cacheKey);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DiskCacheRecord>;
    if (
      typeof parsed.contentType !== 'string' ||
      !ALLOWED_CACHED_MIME_TYPES.has(parsed.contentType) ||
      typeof parsed.dataB64 !== 'string' ||
      typeof parsed.cachedAt !== 'number'
    ) {
      return null;
    }
    const buf = Buffer.from(parsed.dataB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_ICON_BYTES) return null;
    const detected = detectImageMimeType(buf);
    if (!detected) return null;
    return { contentType: detected, dataB64: parsed.dataB64, cachedAt: parsed.cachedAt };
  } catch {
    return null;
  }
}

function pruneDiskCacheDir(dir: string): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^[a-f0-9]{32}\.json$/.test(f))
      .map((name) => {
        const full = path.join(dir, name);
        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    while (files.length >= MAX_CACHE_ENTRIES) {
      const oldest = files.shift();
      if (!oldest) break;
      try {
        fs.unlinkSync(oldest.full);
      } catch {
        // ignore concurrent deletion
      }
    }
  } catch {
    // ignore unreadable cache dir
  }
}

function writeDiskCachedIcon(cacheKey: string, asset: AppIconAsset): void {
  if (isReadOnlyMode()) return;
  try {
    const filePath = diskCacheFileForKey(cacheKey);
    const dir = path.dirname(filePath);
    if (fs.existsSync(dir)) pruneDiskCacheDir(dir);
    const payload: DiskCacheRecord = {
      contentType: asset.contentType,
      dataB64: asset.data.toString('base64'),
      cachedAt: Date.now(),
    };
    writeFileAtomicSync(filePath, JSON.stringify(payload));
  } catch {
    // Read-only mounts or unwriteable data dirs degrade cleanly to memory-only caching.
  }
}

export function clearAppIconCache(options: { clearDisk?: boolean } = {}): void {
  iconCache.clear();
  inFlight.clear();
  if (options.clearDisk) {
    try {
      const dir = resolveIconCacheDir();
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir)) {
          if (/^[a-f0-9]{32}\.json$/.test(entry)) {
            fs.unlinkSync(path.join(dir, entry));
          }
        }
      }
    } catch {
      // ignore cleanup failures
    }
  }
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

  // SVG: skip optional UTF-8 BOM, whitespace, XML prolog, comments, and simple <!DOCTYPE svg ...>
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
    if (/^<!doctype\s+svg(?=[\s>])/i.test(trimmed)) {
      const end = trimmed.indexOf('>');
      const openBracket = trimmed.indexOf('[');
      if (end < 0 || (openBracket >= 0 && openBracket < end)) return null;
      text = trimmed.slice(end + 1);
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
  return input.replace(/&(amp|quot|#39|apos|lt|gt);/gi, (match, name: string) => HTML_ENTITIES.get(name.toLowerCase()) ?? match);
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

function isSameOrigin(target: URL, origin: URL): boolean {
  return target.origin === origin.origin;
}

function buildFallbackUrls(base: URL): string[] {
  const prefixes: string[] = [];
  const lastSlash = base.pathname.lastIndexOf('/');
  const dirPath = lastSlash >= 0 ? base.pathname.slice(0, lastSlash + 1) : '/';
  if (dirPath !== '/') {
    prefixes.push(dirPath);
  }
  prefixes.push('/');

  const out: string[] = [];
  const seen = new Set<string>();
  for (const prefix of prefixes) {
    for (const file of FALLBACK_ICON_PATHS) {
      const resolved = parseHttpUrl(`${prefix}${file}`, base.href);
      if (resolved && isSameOrigin(resolved, base) && !seen.has(resolved.href)) {
        seen.add(resolved.href);
        out.push(resolved.href);
      }
    }
  }
  return out;
}

function scoreIconCandidate(
  urlPathLower: string,
  typeLower: string,
  size: number,
  options: { isApple?: boolean; isMaskableOnly?: boolean } = {},
): number {
  let score = 40;
  if (typeLower.includes('svg') || urlPathLower.endsWith('.svg')) {
    score = 100;
  } else if (options.isApple) {
    score = 80 + Math.min(15, Math.floor(size / 32));
  } else if (
    typeLower.includes('png') ||
    typeLower.includes('webp') ||
    urlPathLower.endsWith('.png') ||
    urlPathLower.endsWith('.webp')
  ) {
    score = 60 + Math.min(20, Math.floor(size / 16));
  }
  if (options.isMaskableOnly) {
    score -= 10;
  }
  return score;
}

/**
 * Extracts a same-origin `<link rel="manifest">` URL from HTML when present.
 */
export function extractManifestUrl(html: string, baseUrl: string): string | null {
  const base = parseHttpUrl(baseUrl);
  if (!base) return null;

  const linkRe = /<link\b[^>]*>/gi;
  for (let m = linkRe.exec(html); m !== null; m = linkRe.exec(html)) {
    const attrs = parseAttributes(m[0]);
    const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!rel.includes('manifest')) continue;
    const href = (attrs.get('href') ?? '').trim();
    if (!href) continue;
    const resolved = parseHttpUrl(href, base.href);
    if (resolved && isSameOrigin(resolved, base)) {
      return resolved.href;
    }
  }
  return null;
}

/**
 * Parses a Web App Manifest JSON body into ranked same-origin icon URLs.
 */
export function extractManifestIconCandidates(
  manifestJson: string,
  manifestUrl: string,
): Array<{ url: string; score: number }> {
  const base = parseHttpUrl(manifestUrl);
  if (!base) return [];

  let parsed: { icons?: unknown };
  try {
    parsed = JSON.parse(manifestJson) as { icons?: unknown };
  } catch {
    return [];
  }
  if (!Array.isArray(parsed.icons)) return [];

  const ranked: Array<{ url: string; score: number }> = [];
  for (const rawIcon of parsed.icons) {
    if (!rawIcon || typeof rawIcon !== 'object') continue;
    const icon = rawIcon as { src?: unknown; type?: unknown; sizes?: unknown; purpose?: unknown };
    if (typeof icon.src !== 'string' || !icon.src.trim()) continue;
    const resolved = parseHttpUrl(icon.src.trim(), base.href);
    if (!resolved || !isSameOrigin(resolved, base)) continue;

    const type = typeof icon.type === 'string' ? icon.type.toLowerCase() : '';
    const sizes = typeof icon.sizes === 'string' ? icon.sizes : undefined;
    const purposeTokens = typeof icon.purpose === 'string' ? icon.purpose.toLowerCase().split(/\s+/).filter(Boolean) : [];
    const isMaskableOnly = purposeTokens.length > 0 && purposeTokens.includes('maskable') && !purposeTokens.includes('any');
    const score = scoreIconCandidate(resolved.pathname.toLowerCase(), type, parseMaxIconSize(sizes), {
      isMaskableOnly,
    });
    ranked.push({ url: resolved.href, score });
  }
  return ranked;
}

/**
 * Parses `<link rel="*icon*">` tags from HTML, ranks SVG and high-res touch/PNG icons
 * ahead of legacy favicons, and appends standard fallback paths on the same origin.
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
    if (!resolved || !isSameOrigin(resolved, base)) continue;

    ranked.push({
      url: resolved.href,
      score: scoreIconCandidate(resolved.pathname.toLowerCase(), type, size, { isApple }),
    });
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
  for (const fallback of buildFallbackUrls(base)) {
    if (!seen.has(fallback)) {
      seen.add(fallback);
      out.push(fallback);
    }
  }
  return out;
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

async function fetchHop(url: URL, accept: string, maxBytes: number): Promise<BinaryHttpResult | null> {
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
    if (url.protocol === 'https:' && isTlsCertError(extractCauseCode(err), extractCauseMessage(err))) {
      const decision = decideTlsFallback(await resolveHostAddresses(url.hostname), { accept });
      if (decision.allowed) {
        return fetchBinaryWithPinnedTls(url, { accept }, REQUEST_TIMEOUT_MS, maxBytes, decision.pinnedAddress);
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type HopFetcher = (url: URL, accept: string, maxBytes: number) => Promise<BinaryHttpResult | null>;

const SSH_HEADER_HEADROOM_BYTES = 16 * 1024;

function normalizeHostname(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return trimmed || null;
}

function isTargetOnServer(url: URL, server?: ServerConfig): boolean {
  if (!server) return false;
  const targetHost = normalizeHostname(url.hostname);
  if (!targetHost) return false;
  if (targetHost === '127.0.0.1' || targetHost === 'localhost' || targetHost === '::1') {
    return true;
  }
  const serverHosts = new Set(
    [server.tailscaleIp, server.lanIp, server.hostname, server.ssh?.host]
      .map(normalizeHostname)
      .filter((h): h is string => Boolean(h)),
  );
  return serverHosts.has(targetHost);
}

/**
 * Parses a raw `curl --include` response buffer (headers + binary body),
 * skipping interim 1xx status blocks and rejecting bodies larger than `maxBytes`.
 */
export function parseCurlHttpResponse(raw: Buffer, maxBytes: number): BinaryHttpResult | null {
  let offset = 0;
  for (let i = 0; i < 4; i++) {
    const crlfIdx = raw.indexOf('\r\n\r\n', offset);
    const lfIdx = raw.indexOf('\n\n', offset);
    let sepIdx = -1;
    let sepLen = 0;
    if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx < lfIdx)) {
      sepIdx = crlfIdx;
      sepLen = 4;
    } else if (lfIdx >= 0) {
      sepIdx = lfIdx;
      sepLen = 2;
    }
    if (sepIdx < 0) return null;

    const headerText = raw.subarray(offset, sepIdx).toString('latin1');
    const lines = headerText.split(/\r?\n/);
    const statusMatch = (lines[0] ?? '').match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/);
    if (!statusMatch) return null;
    const status = Number(statusMatch[1]);
    offset = sepIdx + sepLen;
    if (status >= 100 && status < 200) continue;

    const headers = new Headers();
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim();
      const val = line.slice(colon + 1).trim();
      if (!name) continue;
      try {
        headers.append(name, val);
      } catch {
        // Ignore malformed header lines from non-standard servers.
      }
    }
    const body = raw.subarray(offset);
    if (body.length > maxBytes) return null;
    return { ok: status >= 200 && status < 300, status, headers, data: body };
  }
  return null;
}

async function fetchHopViaSshLoopback(
  server: ServerConfig,
  baseOrigin: string,
  url: URL,
  accept: string,
  maxBytes: number,
): Promise<BinaryHttpResult | null> {
  if (!server.ssh?.enabled || url.origin !== baseOrigin) return null;
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  const loopbackUrl = `${url.protocol}//127.0.0.1:${port}${url.pathname}${url.search}`;
  if (/[\0\r\n"\\]/.test(loopbackUrl)) return null;
  const cleanAccept = accept.replace(/[\0\r\n"\\]/g, '');

  const configLines = [
    `url = "${loopbackUrl}"`,
    'silent',
    'no-progress-meter',
    'include',
    'max-time = 3',
    `max-filesize = ${maxBytes}`,
    ...(url.protocol === 'https:' ? ['insecure'] : []),
    `header = "Accept: ${cleanAccept}"`,
  ];
  const capBytes = maxBytes + SSH_HEADER_HEADROOM_BYTES;
  try {
    const res = await execSshRaw(server, `curl -K - 2>/dev/null | head -c ${capBytes}`, {
      timeoutMs: 4500,
      stdinData: `${configLines.join('\n')}\n`,
      allowNonZero: true,
    });
    if (res.stdout.length === 0 || res.stdout.length >= capBytes) return null;
    return parseCurlHttpResponse(res.stdout, maxBytes);
  } catch {
    return null;
  }
}

async function fetchSameOrigin(
  startUrl: URL,
  accept: string,
  maxBytes: number,
  hopFetcher: HopFetcher = fetchHop,
): Promise<{ finalUrl: URL; res: BinaryHttpResult } | null> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await hopFetcher(current, accept, maxBytes);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400 && hop < MAX_REDIRECTS) {
      const loc = getHeaderValue(res.headers, 'location');
      if (!loc) return null;
      const next = parseHttpUrl(loc, current.href);
      if (!next || !isSameOrigin(next, startUrl)) return null;
      current = next;
      continue;
    }
    return { finalUrl: current, res };
  }
  return null;
}

async function fetchIconFromBaseUrl(baseUrl: string, hopFetcher: HopFetcher = fetchHop): Promise<AppIconAsset | null> {
  const start = parseHttpUrl(baseUrl);
  if (!start) return null;

  const page = await fetchSameOrigin(start, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', MAX_HTML_BYTES, hopFetcher);
  // Fail fast when the host is unreachable/stopped/ACL-blocked instead of waiting on fallback timeouts.
  if (!page) return null;

  const htmlFinalUrl = page.finalUrl;
  let candidates: string[] = [];
  const htmlContentType = (getHeaderValue(page.res.headers, 'content-type') ?? '').toLowerCase();
  const isHtml = page.res.ok && page.res.data.length > 0 && (!htmlContentType || htmlContentType.includes('html'));
  const html = isHtml ? page.res.data.toString('utf8') : '';

  if (html) {
    candidates = extractIconCandidates(html, htmlFinalUrl.href);
    const manifestHref = extractManifestUrl(html, htmlFinalUrl.href);
    if (manifestHref) {
      const manifestParsed = parseHttpUrl(manifestHref);
      if (manifestParsed && isSameOrigin(manifestParsed, htmlFinalUrl)) {
        const manifestResp = await fetchSameOrigin(
          manifestParsed,
          'application/manifest+json,application/json;q=0.9,*/*;q=0.1',
          MAX_MANIFEST_BYTES,
          hopFetcher,
        );
        if (manifestResp?.res.ok && manifestResp.res.data.length > 0) {
          const manifestIcons = extractManifestIconCandidates(
            manifestResp.res.data.toString('utf8'),
            manifestResp.finalUrl.href,
          ).sort((a, b) => b.score - a.score);
          const fallbackStartIdx = candidates.findIndex((c) => !c.startsWith('data:') && FALLBACK_ICON_PATHS.some((f) => c.endsWith(`/${f}`)));
          const head = fallbackStartIdx >= 0 ? candidates.slice(0, fallbackStartIdx) : candidates;
          const tail = fallbackStartIdx >= 0 ? candidates.slice(fallbackStartIdx) : [];
          const seen = new Set<string>(head);
          const mergedManifest: string[] = [];
          for (const item of manifestIcons) {
            if (!seen.has(item.url)) {
              seen.add(item.url);
              mergedManifest.push(item.url);
            }
          }
          candidates = [...head, ...mergedManifest, ...tail.filter((u) => !seen.has(u))];
        }
      }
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
    if (!parsed || !isSameOrigin(parsed, htmlFinalUrl)) continue;
    attempts += 1;

    const fetched = await fetchSameOrigin(parsed, ICON_ACCEPT_HEADER, MAX_ICON_BYTES, hopFetcher);
    if (!fetched || !fetched.res.ok || fetched.res.data.length === 0) continue;
    const contentType = detectImageMimeType(fetched.res.data);
    if (contentType) {
      return { data: fetched.res.data, contentType };
    }
  }

  return null;
}

function setCached(key: string, asset: AppIconAsset | null, persistToDisk = true): void {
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
  if (asset && persistToDisk) {
    writeDiskCachedIcon(key, asset);
  }
}

export async function fetchAppIcon(app: AppConfig, server?: ServerConfig): Promise<AppIconAsset | null> {
  const baseUrls = Array.from(
    new Set([app.url, app.altUrl].filter((u): u is string => typeof u === 'string' && u.length > 0)),
  );
  if (baseUrls.length === 0) return null;

  const cacheKey = `${app.id}::${baseUrls.join('||')}`;
  const cached = iconCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.asset;
  }

  const diskEntry = readDiskCachedIcon(cacheKey);
  if (diskEntry && Date.now() - diskEntry.cachedAt < HIT_TTL_MS) {
    const asset: AppIconAsset = {
      data: Buffer.from(diskEntry.dataB64, 'base64'),
      contentType: diskEntry.contentType,
    };
    setCached(cacheKey, asset, false);
    return asset;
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
      // Fall back to SSH loopback curl when direct HTTP is blocked by tailnet ACLs/firewalls.
      if (server?.ssh?.enabled) {
        for (const baseUrl of baseUrls) {
          const parsed = parseHttpUrl(baseUrl);
          if (!parsed || !isTargetOnServer(parsed, server)) continue;
          const icon = await fetchIconFromBaseUrl(baseUrl, (url, accept, maxBytes) =>
            fetchHopViaSshLoopback(server, parsed.origin, url, accept, maxBytes),
          );
          if (icon) {
            setCached(cacheKey, icon);
            return icon;
          }
        }
      }
      // If a previously cached icon exists on disk and the app is temporarily down, keep showing it.
      if (diskEntry) {
        const fallbackAsset: AppIconAsset = {
          data: Buffer.from(diskEntry.dataB64, 'base64'),
          contentType: diskEntry.contentType,
        };
        setCached(cacheKey, fallbackAsset, false);
        return fallbackAsset;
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
