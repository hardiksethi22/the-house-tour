#!/usr/bin/env node
// Writes .br and .gz siblings for built client assets so the server can send
// compressed files without runtime CPU cost (see server/staticAssets.ts).
// Usage: node scripts/precompress.mjs [dist/client]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(process.argv[2] || 'dist/client');
const assetsDir = path.join(root, 'assets');
const COMPRESSIBLE = new Set(['.js', '.css', '.svg', '.json']);
const MIN_BYTES = 1024;

if (!fs.existsSync(assetsDir)) {
  console.error(`precompress: ${assetsDir} not found; run the client build first.`);
  process.exit(1);
}

let raw = 0;
let br = 0;
let gz = 0;
for (const name of fs.readdirSync(assetsDir)) {
  const file = path.join(assetsDir, name);
  if (!COMPRESSIBLE.has(path.extname(name))) continue;
  const fd = fs.openSync(file, 'r');
  let input;
  try {
    if (!fs.fstatSync(fd).isFile()) continue;
    input = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (input.length < MIN_BYTES) continue;
  const brotli = zlib.brotliCompressSync(input, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length,
    },
  });
  const gzip = zlib.gzipSync(input, { level: 9 });
  fs.writeFileSync(`${file}.br`, brotli);
  fs.writeFileSync(`${file}.gz`, gzip);
  raw += input.length;
  br += brotli.length;
  gz += gzip.length;
}
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
console.log(`precompress: ${kb(raw)} -> ${kb(gz)} gzip, ${kb(br)} brotli`);
