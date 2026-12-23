import type { NextFunction, Request, Response } from 'express';
import { FileExistsError, NotRegularFileError, SensitiveFileAccessError } from './files.js';

const SAFE_HOST_RE = /^[a-z0-9.\-[\]:]+$/i;

/**
 * Content-Security-Policy for the SPA and API. Every asset (scripts, fonts,
 * styles) is served from this origin, so `script-src 'self'` blocks injected
 * inline scripts and `javascript:` URLs. `style-src 'unsafe-inline'` is required
 * by React inline style props and xterm/xyflow runtime styles.
 */
export function buildContentSecurityPolicy(hostHeader?: string): string {
  const connect = ["'self'"];
  // Older Safari versions do not match ws:/wss: against 'self'; list the validated host explicitly.
  if (hostHeader && SAFE_HOST_RE.test(hostHeader)) {
    connect.push(`ws://${hostHeader}`, `wss://${hostHeader}`);
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Content-Security-Policy', buildContentSecurityPolicy(req.headers.host));
  next();
}

const INLINE_SAFE_MIME_RE = /^image\/(?:png|jpeg|gif|webp)$/i;

/**
 * Headers for serving bytes read from a monitored host. File content is
 * untrusted: only raster images may be displayed inline, everything else is a
 * forced download, and a sandbox CSP prevents HTML/SVG from running script in
 * the dashboard origin even if a browser ignores Content-Disposition.
 */
export function buildFileDownloadHeaders(
  fileName: string,
  mimeType: string,
  inlineRequested: boolean,
): Record<string, string> {
  const safeName = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'download';
  const inline = inlineRequested && INLINE_SAFE_MIME_RE.test(mimeType);
  return {
    'Content-Type': inline ? mimeType : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'no-store',
  };
}

export function fileErrorStatus(err: unknown): number {
  if (err instanceof SensitiveFileAccessError) return err.statusCode;
  if (err instanceof NotRegularFileError) return err.statusCode;
  if (err instanceof FileExistsError) return err.statusCode;
  const msg = err instanceof Error ? err.message : '';
  if (/^(?:Cannot (?:preview|download) a directory|Invalid filesystem path|Access denied)/.test(msg)) return 400;
  if (/^Path not found/.test(msg)) return 404;
  if (/^Permission denied/.test(msg)) return 403;
  if (msg.includes('exceeds ') && msg.includes(' limit')) return 413;
  return 502;
}
