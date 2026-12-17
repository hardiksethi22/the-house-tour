import fs from 'node:fs';
import path from 'node:path';
import type { RequestHandler } from 'express';

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

type Encoding = 'br' | 'gzip';

interface Variants {
  contentType: string;
  br?: string;
  gzip?: string;
}

/** True when the Accept-Encoding header allows `encoding` (a q=0 entry explicitly refuses it). */
export function acceptsEncoding(header: string | undefined, encoding: Encoding): boolean {
  if (!header) return false;
  return header.split(',').some((part) => {
    const [token, ...params] = part.trim().split(';');
    if (token.trim().toLowerCase() !== encoding) return false;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

/** Content-hashed build output under /assets/ never changes for a given URL. */
export function isHashedAsset(clientDist: string, filePath: string): boolean {
  return filePath.startsWith(path.join(clientDist, 'assets') + path.sep);
}

/**
 * Serves the .br/.gz files written by scripts/precompress.mjs. Lookups use an
 * allowlist built at startup from the assets directory, so request paths are
 * never joined onto the filesystem here. Requests that cannot use a compressed
 * variant fall through to express.static.
 */
export function precompressedAssets(clientDist: string): RequestHandler {
  const assetsDir = path.join(clientDist, 'assets');
  const variants = new Map<string, Variants>();
  if (fs.existsSync(assetsDir)) {
    for (const name of fs.readdirSync(assetsDir)) {
      const contentType = CONTENT_TYPES[path.extname(name)];
      if (!contentType) continue;
      const file = path.join(assetsDir, name);
      const entry: Variants = {
        contentType,
        br: fs.existsSync(`${file}.br`) ? `${file}.br` : undefined,
        gzip: fs.existsSync(`${file}.gz`) ? `${file}.gz` : undefined,
      };
      if (entry.br || entry.gzip) variants.set(`/assets/${name}`, entry);
    }
  }

  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const entry = variants.get(req.path);
    if (!entry) return next();
    res.vary('Accept-Encoding');
    const accept = req.headers['accept-encoding'];
    const encoding: Encoding | null =
      entry.br && acceptsEncoding(accept, 'br') ? 'br' : entry.gzip && acceptsEncoding(accept, 'gzip') ? 'gzip' : null;
    if (!encoding) return next();
    res.setHeader('Content-Encoding', encoding);
    res.setHeader('Content-Type', entry.contentType);
    res.sendFile(encoding === 'br' ? entry.br! : entry.gzip!, { maxAge: '1y', immutable: true }, (err) => {
      if (err && !res.headersSent) next(err);
    });
  };
}
