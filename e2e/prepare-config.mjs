#!/usr/bin/env node
// Derives the E2E config from config/config.example.yaml, swapping its
// identifiers for distinctive "sensitive" values. The shipped example already
// uses Privacy Mode's own aliases (cloud-arm-01, 100.64.0.10, ...), so testing
// redaction against it would pass even if nothing were masked.
import fs from 'node:fs';
import path from 'node:path';

// Keep in sync with SENSITIVE_E2E_VALUES in e2e/fixtures.ts.
export const REPLACEMENTS = [
  ['cloud-arm-01', 'zz-alpha-cloud'],
  ['cloud-control', 'zz-alpha-ctl'],
  ['home-node-01', 'zz-bravo-home'],
  ['home-vault', 'zz-bravo-vault'],
  ['edge-node-01', 'zz-charlie-edge'],
  ['mobile-edge', 'zz-charlie-mobile'],
  ['100.64.0.10', '100.77.10.41'],
  ['100.64.0.20', '100.77.20.42'],
  ['100.64.0.30', '100.77.30.43'],
];
const TAILNET = 'zz-private-tailnet.ts.net';

const source = fs.readFileSync('config/config.example.yaml', 'utf8');
let out = source;
for (const [from, to] of REPLACEMENTS) {
  if (!out.includes(from)) throw new Error(`config.example.yaml no longer contains "${from}"; update e2e/prepare-config.mjs`);
  out = out.split(from).join(to);
}
out += `\ntailscale:\n  tailnetName: ${TAILNET}\n`;

const target = path.resolve('test-results/e2e-data/config.yaml');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, out);
console.log(`e2e config written to ${path.relative(process.cwd(), target)}`);
