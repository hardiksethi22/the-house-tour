import zlib from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

/**
 * Telemetry JSON is highly repetitive (a 25-host overview is ~245 kB raw, ~12 kB gzip) and the
 * dashboard is often used over Tailscale from a phone, so API responses and event streams are
 * gzip-compressed when the client asks for it. Static assets are precompressed separately.
 *
 * BREACH does not apply in practice: responses carry no CSRF token, the session cookie is in a
 * header (not the body), and cross-site requests do not carry the SameSite=Lax cookie.
 */
const MIN_COMPRESS_BYTES = 2048;

function wantsGzip(req: Request): boolean {
  return req.acceptsEncodings('gzip', 'identity') === 'gzip';
}

/** Compresses `res.json()` bodies of at least 2 kB for clients that accept gzip. */
export function compressJsonResponses(req: Request, res: Response, next: NextFunction): void {
  const sendJson = res.json.bind(res);
  res.json = ((body?: unknown) => {
    res.vary('Accept-Encoding');
    if (res.getHeader('Content-Encoding') || !wantsGzip(req)) return sendJson(body);
    const text = JSON.stringify(body);
    if (text === undefined || Buffer.byteLength(text) < MIN_COMPRESS_BYTES) return sendJson(body);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    return res.send(zlib.gzipSync(text));
  }) as Response['json'];
  next();
}

export interface EventStream {
  /** Writes raw SSE text (e.g. `data: …\n\n`) and flushes it to the client immediately. */
  write(chunk: string): void;
  end(): void;
}

/**
 * Starts a Server-Sent Events response. With gzip, every write is followed by a sync flush so
 * each event is decodable on arrival; the shared deflate window also lets consecutive, mostly
 * identical snapshots compress against each other.
 */
export function openEventStream(req: Request, res: Response): EventStream {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.vary('Accept-Encoding');
  const isOpen = () => !res.writableEnded && !res.destroyed;

  if (!wantsGzip(req)) {
    res.flushHeaders();
    return {
      write: (chunk) => {
        if (isOpen()) res.write(chunk);
      },
      end: () => {
        if (isOpen()) res.end();
      },
    };
  }

  res.setHeader('Content-Encoding', 'gzip');
  res.flushHeaders();
  const gzip = zlib.createGzip();
  gzip.on('error', () => res.destroy());
  gzip.pipe(res);
  return {
    write: (chunk) => {
      if (!isOpen() || gzip.destroyed) return;
      gzip.write(chunk);
      gzip.flush(zlib.constants.Z_SYNC_FLUSH);
    },
    end: () => {
      if (gzip.destroyed) return;
      if (isOpen()) gzip.end();
      else gzip.destroy();
    },
  };
}
