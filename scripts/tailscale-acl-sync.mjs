#!/usr/bin/env node
/**
 * Safe Tailscale ACL synchronization helper for `the-house-tour`.
 *
 * Defaults to --dry-run (fetches current ACL, computes minimal changes, validates via Tailscale API).
 * Pass --apply with TAILSCALE_API_KEY set to back up and apply the ACL policy update.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Strips // line comments, /* block comments * /, and trailing commas from HuJSON strings.
 */
export function stripHujsonComments(input) {
  let noComments = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') i++;
      if (i < input.length && input[i] === '\n') noComments += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        if (input[i] === '\n') noComments += '\n';
        i++;
      }
      i++;
      continue;
    }

    noComments += ch;
  }

  let out = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) j++;
      if (noComments[j] === ']' || noComments[j] === '}') continue;
    }
    out += ch;
  }
  return out;
}

function parsePortTokenSpec(portSpec) {
  const clean = portSpec.trim();
  if (clean === '*') return ['*'];
  const ports = new Set();
  for (const seg of clean.split(',')) {
    const part = seg.trim();
    if (!part) continue;
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      const s = Number(startStr);
      const e = Number(endStr);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e >= s && e - s <= 200) {
        for (let p = s; p <= e; p++) ports.add(String(p));
      } else {
        ports.add(part);
      }
    } else {
      ports.add(part);
    }
  }
  return Array.from(ports);
}

function splitAclTargetAndPorts(dstToken) {
  if (dstToken.startsWith('[')) {
    const closeIdx = dstToken.indexOf(']:');
    if (closeIdx > 0) {
      return {
        target: dstToken.slice(1, closeIdx),
        ports: parsePortTokenSpec(dstToken.slice(closeIdx + 2)),
      };
    }
    return { target: dstToken.replace(/^\[|\]$/g, ''), ports: ['*'] };
  }
  if (/^[0-9a-fA-F:]+$/.test(dstToken) || /^(tag|group|autogroup):[^:]+$/i.test(dstToken)) {
    return { target: dstToken, ports: ['*'] };
  }
  const lastColon = dstToken.lastIndexOf(':');
  if (lastColon <= 0) return { target: dstToken, ports: ['*'] };
  return {
    target: dstToken.slice(0, lastColon),
    ports: parsePortTokenSpec(dstToken.slice(lastColon + 1)),
  };
}

function aclAllowsTargetPort(rule, src, dst, port) {
  if (!rule || rule.action !== 'accept') return false;
  const srcs = Array.isArray(rule.src) ? rule.src : [];
  if (!srcs.includes(src) && !srcs.includes('*')) return false;
  if (rule.proto && rule.proto !== 'tcp') return false;
  const dsts = Array.isArray(rule.dst) ? rule.dst : [];
  for (const rawDst of dsts) {
    if (rawDst === '*:*' || rawDst === '*') return true;
    const parsed = splitAclTargetAndPorts(String(rawDst));
    if (parsed.target !== dst && parsed.target !== '*') continue;
    if (parsed.ports.includes('*') || parsed.ports.includes(String(port))) return true;
  }
  return false;
}

function grantAllowsTargetPort(grant, src, dst, port) {
  if (!grant) return false;
  const srcs = Array.isArray(grant.src) ? grant.src : [];
  const dsts = Array.isArray(grant.dst) ? grant.dst : [];
  if (!srcs.includes(src) && !srcs.includes('*')) return false;
  if (!dsts.includes(dst) && !dsts.includes('*')) return false;
  const ips = Array.isArray(grant.ip) ? grant.ip : [];
  if (ips.length === 0) return false;
  for (const token of ips) {
    const t = String(token).trim().toLowerCase();
    if (t === '*' || t === 'tcp:*') return true;
    if (!t.startsWith('tcp:') && t.includes(':')) continue;
    const clean = t.startsWith('tcp:') ? t.slice(4) : t;
    if (parsePortTokenSpec(clean).includes(String(port))) return true;
  }
  return false;
}

/**
 * Merges desired TCP port access rules into a parsed Tailscale policy object without clobbering existing rules.
 */
export function mergeTailscaleAclPolicy(policy, desiredSpecs) {
  const clone = globalThis.structuredClone(policy || {});
  const useGrantsOnly = Array.isArray(clone.grants) && !Array.isArray(clone.acls);
  const added = [];
  const skipped = [];

  if (!useGrantsOnly && !Array.isArray(clone.acls)) {
    clone.acls = [];
  }
  if (useGrantsOnly && !Array.isArray(clone.grants)) {
    clone.grants = [];
  }

  for (const spec of desiredSpecs) {
    const { src, dst, ports, comment } = spec;
    const missingPorts = ports.filter((port) => {
      const coveredByAcl = Array.isArray(clone.acls)
        ? clone.acls.some((rule) => aclAllowsTargetPort(rule, src, dst, port))
        : false;
      const coveredByGrant = Array.isArray(clone.grants)
        ? clone.grants.some((grant) => grantAllowsTargetPort(grant, src, dst, port))
        : false;
      return !coveredByAcl && !coveredByGrant;
    });

    if (missingPorts.length === 0) {
      skipped.push({ src, dst, ports });
      continue;
    }

    if (useGrantsOnly) {
      const entry = {
        src: [src],
        dst: [dst],
        ip: missingPorts.map((p) => `tcp:${p}`),
      };
      clone.grants.push(entry);
      added.push({ kind: 'grant', src, dst, ports: missingPorts, comment });
    } else {
      const entry = {
        action: 'accept',
        proto: 'tcp',
        src: [src],
        dst: [`${dst}:${missingPorts.join(',')}`],
      };
      clone.acls.push(entry);
      added.push({ kind: 'acl', src, dst, ports: missingPorts, comment });
    }
  }

  return {
    updatedPolicy: clone,
    changed: added.length > 0,
    added,
    skipped,
  };
}

function readTailscaleApiKeyFromDisk(cwd = process.cwd()) {
  if (process.env.TAILSCALE_API_KEY?.trim()) {
    return process.env.TAILSCALE_API_KEY.trim();
  }
  const envPath = path.resolve(cwd, '.env');
  if (fs.existsSync(envPath)) {
    for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const t = rawLine.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq > 0 && t.slice(0, eq).trim() === 'TAILSCALE_API_KEY') {
        const val = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (val) return val;
      }
    }
  }
  for (const candidate of [
    process.env.HOMELAB_SECRETS,
    path.resolve(cwd, 'config/secrets.json'),
    path.resolve(cwd, 'data/secrets.override.json'),
  ].filter(Boolean)) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (typeof parsed.TAILSCALE_API_KEY === 'string' && parsed.TAILSCALE_API_KEY.trim()) {
        return parsed.TAILSCALE_API_KEY.trim();
      }
    } catch {
      // Ignore unreadable or invalid secrets file
    }
  }
  return null;
}

function parseCliArgs(argv) {
  const opts = {
    apply: false,
    help: false,
    tailnet: '-',
    src: 'tag:cloud',
    dst: 'tag:homeserver',
    ports: ['22', '8083'],
    includeNord: false,
    nordIp: '',
    backupPath: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--dry-run') opts.apply = false;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--include-nord') opts.includeNord = true;
    else if (a === '--tailnet' && argv[i + 1]) opts.tailnet = argv[++i];
    else if (a === '--src' && argv[i + 1]) opts.src = argv[++i];
    else if (a === '--dst' && argv[i + 1]) opts.dst = argv[++i];
    else if (a === '--ports' && argv[i + 1]) {
      opts.ports = argv[++i]
        .split(',')
        .map((p) => p.trim())
        .filter((p) => /^\d+$/.test(p));
    } else if (a === '--nord-ip' && argv[i + 1]) {
      opts.nordIp = argv[++i].trim();
      opts.includeNord = true;
    } else if (a === '--backup' && argv[i + 1]) {
      opts.backupPath = argv[++i];
    }
  }
  return opts;
}

async function tailscaleApiRequest(apiKey, apiPath, options = {}) {
  const res = await globalThis.fetch(`https://api.tailscale.com/api/v2${apiPath}`, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: options.accept || 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.ifMatch ? { 'If-Match': options.ifMatch } : {}),
    },
    body: options.body,
    signal: globalThis.AbortSignal.timeout(12000),
  });
  const text = await res.text();
  return {
    ok: res.ok,
    status: res.status,
    etag: res.headers.get('etag') || undefined,
    text,
  };
}

function printUsage(src, dst, ports) {
  console.log(`Usage: TAILSCALE_API_KEY="tskey-api-..." node scripts/tailscale-acl-sync.mjs [options]

Options:
  --dry-run             Preview and validate changes via Tailscale API (default)
  --apply               Back up current ACL to data/ and apply updated policy
  --tailnet <name>      Tailnet name (default: "-" for key's own tailnet)
  --src <tag/user>      Source ACL identity (default: "${src}")
  --dst <tag/host>      Destination ACL identity (default: "${dst}")
  --ports <csv>         TCP ports to allow from src -> dst (default: "${ports.join(',')}")
  --include-nord        Also allow src -> nord (:8022 SSH, :8099 status)
  --nord-ip <ip>        Explicit Tailscale IP for nord (auto-detected if omitted)
  --backup <path>       Custom path to write pre-apply ACL backup
  -h, --help            Show this help message`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage(opts.src, opts.dst, opts.ports);
    return;
  }

  const apiKey = readTailscaleApiKeyFromDisk();
  if (!apiKey) {
    console.error(
      'TAILSCALE_API_KEY not found in environment, .env, config/secrets.json, or data/secrets.override.json.',
    );
    console.error('\n1) Create a Tailscale API access token in Tailscale Admin -> Settings -> Keys.');
    console.error(
      '2) Run dry-run preview first:\n   TAILSCALE_API_KEY="tskey-api-..." node scripts/tailscale-acl-sync.mjs --dry-run',
    );
    console.error(
      '3) Apply when satisfied:\n   TAILSCALE_API_KEY="tskey-api-..." node scripts/tailscale-acl-sync.mjs --apply',
    );
    console.error('\nEquivalent ACL rule snippet for Tailscale Admin -> Access Controls:');
    console.error(
      JSON.stringify(
        {
          action: 'accept',
          proto: 'tcp',
          src: [opts.src],
          dst: [`${opts.dst}:${opts.ports.join(',')}`],
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  const tailnetEsc = encodeURIComponent(opts.tailnet);
  const aclGet = await tailscaleApiRequest(apiKey, `/tailnet/${tailnetEsc}/acl`);
  if (!aclGet.ok) {
    throw new Error(`Failed to fetch Tailscale ACL (HTTP ${aclGet.status}): ${aclGet.text}`);
  }

  const rawText = aclGet.text;
  const policy = JSON.parse(stripHujsonComments(rawText));
  const desiredSpecs = [
    {
      src: opts.src,
      dst: opts.dst,
      ports: opts.ports,
      comment: 'Allow dashboard host to reach home server SSH/ProxyJump and AdGuard API',
    },
  ];

  if (opts.includeNord) {
    let nordTarget = opts.nordIp;
    if (!nordTarget) {
      const devRes = await tailscaleApiRequest(apiKey, `/tailnet/${tailnetEsc}/devices`);
      if (devRes.ok) {
        const devJson = JSON.parse(devRes.text);
        const devices = Array.isArray(devJson.devices) ? devJson.devices : [];
        const nordDev = devices.find((d) =>
          /nord/i.test(`${d.hostname || ''} ${d.name || ''}`),
        );
        nordTarget = (nordDev?.addresses || []).find((ip) => !ip.includes(':')) || '';
      }
    }
    if (!nordTarget) {
      throw new Error('Could not resolve nord Tailscale IP; pass --nord-ip <100.x>');
    }
    desiredSpecs.push({
      src: opts.src,
      dst: nordTarget,
      ports: ['8022', '8099'],
      comment: 'Allow dashboard host to reach nord Termux SSH and edge archive server directly',
    });
  }

  const merged = mergeTailscaleAclPolicy(policy, desiredSpecs);
  if (!merged.changed) {
    console.log('Tailscale ACL already allows all requested rules. No changes needed.');
    return;
  }

  console.log('Planned Tailscale ACL additions:');
  for (const item of merged.added) {
    console.log(`  + [${item.kind}] ${item.src} -> ${item.dst} tcp:${item.ports.join(',')} (${item.comment})`);
  }

  const nextBody = JSON.stringify(merged.updatedPolicy, null, 2);
  const valRes = await tailscaleApiRequest(apiKey, `/tailnet/${tailnetEsc}/acl/validate`, {
    method: 'POST',
    body: nextBody,
  });
  if (!valRes.ok) {
    throw new Error(`Tailscale ACL validation failed (HTTP ${valRes.status}): ${valRes.text}`);
  }
  console.log('Tailscale ACL syntax validation: PASSED');

  if (!opts.apply) {
    console.log('\nDry-run complete (no changes applied). Re-run with --apply to update Tailscale.');
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const cwd = path.resolve(process.cwd());
  const backupFile = opts.backupPath
    ? path.resolve(cwd, opts.backupPath)
    : path.resolve(cwd, 'data', `tailscale-acl-backup-${stamp}.json`);
  if (backupFile !== cwd && !backupFile.startsWith(`${cwd}${path.sep}`)) {
    throw new Error(`Backup path must stay inside repository directory: ${backupFile}`);
  }
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.writeFileSync(backupFile, rawText, { mode: 0o600, flag: 'wx' });
  console.log(`Saved pre-update ACL backup to: ${backupFile}`);

  const applyRes = await tailscaleApiRequest(apiKey, `/tailnet/${tailnetEsc}/acl`, {
    method: 'POST',
    body: nextBody,
    ifMatch: aclGet.etag,
  });
  if (!applyRes.ok) {
    throw new Error(`Failed to apply Tailscale ACL (HTTP ${applyRes.status}): ${applyRes.text}`);
  }
  console.log('Tailscale ACL updated successfully.');
}

const isDirectCli =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectCli) {
  main().catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
