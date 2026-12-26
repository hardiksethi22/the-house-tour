// Multi-server scheduled job discovery & management (systemd timers + user crontab).
import crypto from 'node:crypto';
import type {
  CreateJobRequest,
  HomelabConfig,
  JobAction,
  JobLogsResponse,
  JobScriptResponse,
  JobsSnapshot,
  ManagedJob,
  ServerConfig,
  UpdateJobRequest,
} from '../shared/types.js';
import { isSystemTimerUnit, isValidCronSchedule } from '../shared/jobs.js';
import { isSensitiveFileReadAllowed, isSensitiveFilename } from './files.js';
import { execSshCommand } from './sshClient.js';

const SYSTEMD_UNIT_RE = /^[A-Za-z0-9@._:-]+\.(timer|service)$/;
const CRON_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const SAFE_LOG_PATH_RE = /^\/[A-Za-z0-9._/-]+$/;
const SAFE_SCRIPT_PATH_RE = /^(?:\$HOME|~)?\/[A-Za-z0-9._/-]+\.(?:sh|bash|py|mjs|js)$/;
const HT_META_RE = /^#\s*house-tour-job:([a-z0-9][a-z0-9_-]{0,47})(?:\s*\|\s*(.*))?$/;
const DISABLED_PREFIX_RE = /^#\s*DISABLED_BY_HT:\s*/;
const STATE_DIR = '$HOME/.local/state/house-tour-jobs';
const SCRIPTS_DIR = '$HOME/.local/state/house-tour-jobs/scripts';
const MAX_SCRIPT_BYTES = 64 * 1024;

export function detectScriptLanguage(filePath: string): 'bash' | 'python' | 'sh' | 'node' {
  if (/\.py$/i.test(filePath)) return 'python';
  if (/\.(?:mjs|js)$/i.test(filePath)) return 'node';
  if (/\.bash$/i.test(filePath)) return 'bash';
  return 'sh';
}

function scriptExtensionFor(lang: 'bash' | 'python' | 'sh' | 'node'): string {
  if (lang === 'python') return 'py';
  if (lang === 'node') return 'mjs';
  return 'sh';
}

function scriptRunnerFor(lang: 'bash' | 'python' | 'sh' | 'node', scriptPath: string): string {
  if (lang === 'python') return `/usr/bin/python3 ${scriptPath}`;
  if (lang === 'node') return `node ${scriptPath}`;
  if (lang === 'sh') return `/bin/sh ${scriptPath}`;
  return `/bin/bash ${scriptPath}`;
}

export function isSafeScriptPath(rawPath: string): boolean {
  const p = rawPath.trim();
  return Boolean(p) && SAFE_SCRIPT_PATH_RE.test(p) && !p.includes('..');
}

export function extractScriptPath(command: string): string | undefined {
  const clean = command.replace(/>>.*$/, '').replace(/2>&1/g, '').trim();
  const match = clean.match(/((?:\$HOME|~)?\/[A-Za-z0-9._/-]+\.(?:sh|bash|py|mjs|js))\b/);
  const candidate = match?.[1];
  return candidate && isSafeScriptPath(candidate) ? candidate : undefined;
}

function normalizeRemoteScriptExpr(scriptPath: string): string {
  const p = scriptPath.trim();
  if (p.startsWith('$HOME/')) return `"$HOME"/${shellSingleQuote(p.slice('$HOME/'.length))}`;
  if (p.startsWith('~/')) return `"$HOME"/${shellSingleQuote(p.slice('~/'.length))}`;
  return shellSingleQuote(p);
}

export function validateScriptContent(content: string): string {
  if (typeof content !== 'string') throw new Error('Script content must be text');
  if (content.includes('\0')) throw new Error('Script cannot contain NUL bytes');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes === 0) throw new Error('Script content cannot be empty');
  if (bytes > MAX_SCRIPT_BYTES) throw new Error(`Script exceeds ${MAX_SCRIPT_BYTES / 1024} KB limit`);
  return content.replace(/\r\n/g, '\n');
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function isValidSystemdUnit(unit: string): boolean {
  return SYSTEMD_UNIT_RE.test(unit) && !unit.includes('..');
}

export function isValidCronId(id: string): boolean {
  return CRON_ID_RE.test(id);
}

export function validateJobCommand(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) throw new Error('Command is required');
  if (trimmed.length > 1024) throw new Error('Command must be 1024 characters or fewer');
  if (/[\0\r\n]/.test(trimmed)) throw new Error('Command must be a single line');
  return trimmed;
}

export function validateLogFilePath(logFile?: string): string | undefined {
  if (!logFile) return undefined;
  const trimmed = logFile.trim();
  if (!trimmed) return undefined;
  if (!SAFE_LOG_PATH_RE.test(trimmed) || trimmed.includes('..')) {
    throw new Error('Log file must be a safe absolute POSIX path (e.g. /var/log/my-job.log)');
  }
  return trimmed;
}

export function slugifyJobName(name: string): string {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  let start = 0;
  let end = base.length;
  while (start < end && base[start] === '-') start++;
  while (end > start && base[end - 1] === '-') end--;
  base = base.slice(start, end).slice(0, 36);
  if (base && CRON_ID_RE.test(base)) return base;
  return `job-${crypto.createHash('sha1').update(name || 'job').digest('hex').slice(0, 8)}`;
}

function stableCronTarget(line: string): string {
  return `cron-${crypto.createHash('sha1').update(line.trim()).digest('hex').slice(0, 10)}`;
}

/** Removes only a trailing stdout/stderr log redirect so chained commands (`&&`, `;`) stay intact. */
export function stripTrailingLogRedirect(command: string): string {
  return command
    .replace(/\s*>>?\s*(?:"[^"]+"|'[^']+'|\/[A-Za-z0-9._/$~-]+)(?:\s+2>&1)?\s*$/, '')
    .trim();
}

function extractLogRedirect(command: string): string | undefined {
  const m = command.match(/>>?\s*(?:"([^"]+)"|'([^']+)'|(\/[A-Za-z0-9._/-]+))/);
  const candidate = m?.[1] || m?.[2] || m?.[3];
  if (!candidate) return undefined;
  const expanded = candidate.replace(/^\$HOME\//, '');
  if (expanded.startsWith('/') && SAFE_LOG_PATH_RE.test(expanded) && !expanded.includes('..')) {
    return expanded;
  }
  return undefined;
}

function deriveFriendlyCronName(command: string): string {
  const clean = command.replace(/>>.*$/, '').replace(/2>&1/g, '').trim();
  const scriptMatch = clean.match(/\/([A-Za-z0-9._-]+\.(?:py|sh|mjs|js))\b/);
  if (scriptMatch) return scriptMatch[1].replace(/\.(py|sh|mjs|js)$/, '');
  const firstBin = clean.split(/\s+/)[0]?.split('/').pop() || 'cron-job';
  if (firstBin === 'rsync') return 'rsync-backup';
  return firstBin;
}

function parseMetaFields(raw: string | undefined): { name?: string; desc?: string; schedule?: string } {
  if (!raw) return {};
  const out: { name?: string; desc?: string; schedule?: string } = {};
  for (const part of raw.split('|')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key === 'name' && val) out.name = val;
    else if (key === 'desc' && val) out.desc = val;
    else if (key === 'schedule' && val) out.schedule = val;
  }
  return out;
}

function parseCronLine(rawLine: string): { schedule: string; command: string } | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  if (trimmed.startsWith('@')) {
    const sp = trimmed.indexOf(' ');
    if (sp <= 0) return null;
    const schedule = trimmed.slice(0, sp).trim();
    const command = trimmed.slice(sp + 1).trim();
    if (!isValidCronSchedule(schedule) || !command) return null;
    return { schedule, command };
  }
  const match = trimmed.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
  if (!match) return null;
  if (!isValidCronSchedule(match[1])) return null;
  return { schedule: match[1], command: match[2].trim() };
}

function normalizeSystemdTimestamp(raw?: string): string | undefined {
  const v = (raw || '').trim();
  if (!v || v === 'n/a' || v === '-') return undefined;
  const parsed = Date.parse(v.replace(/\s+UTC$/i, 'Z'));
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  return v;
}

export function buildJobsProbeScript(): string {
  return [
    'echo "__JOBS_TIMERS__"',
    'if command -v systemctl >/dev/null 2>&1; then',
    '  systemctl list-timers --all --no-pager --plain --no-legend 2>/dev/null | awk \'{print $0}\' || true',
    '  echo "__JOBS_TIMER_META__"',
    '  units=$(systemctl list-timers --all --no-pager --plain --no-legend 2>/dev/null | awk \'{for(i=1;i<=NF;i++) if($i ~ /\\.timer$/) {print $i; break}}\' | sort -u)',
    '  for u in $units; do',
    '    echo "__UNIT__:$u"',
    '    systemctl show "$u" -p Description,ActiveState,SubState,UnitFileState,Triggers,NextElapseUSecRealtime,LastTriggerUSec --no-pager 2>/dev/null || true',
    '    svc=$(systemctl show "$u" -p Triggers --value --no-pager 2>/dev/null | awk \'{print $1}\')',
    '    if [ -n "$svc" ]; then',
    '      echo "__SVC__:$svc"',
    '      systemctl show "$svc" -p ActiveState,SubState,Result,ExecMainStatus,ExecMainExitTimestamp,ExecStart --no-pager 2>/dev/null || true',
    '    fi',
    '  done',
    'fi',
    'echo "__JOBS_CRON__"',
    'crontab -l 2>/dev/null || true',
    'echo "__JOBS_PIDS__"',
    `if [ -d ${STATE_DIR} ]; then`,
    `  for pf in ${STATE_DIR}/*.pid; do`,
    '    [ -f "$pf" ] || continue',
    '    id=$(basename "$pf" .pid)',
    '    pid=$(tr -cd "0-9" < "$pf")',
    '    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then',
    '      echo "$id=$pid"',
    '    fi',
    '  done',
    'fi',
  ].join('\n');
}

interface ParsedCronRecord {
  target: string;
  name: string;
  description?: string;
  schedule: string;
  command: string;
  enabled: boolean;
  managedByUi: boolean;
  logFile?: string;
  lineIndex: number;
  metaLineIndex: number | null;
}

function parseCronSection(raw: string): ParsedCronRecord[] {
  const lines = raw.split(/\r?\n/);
  const records: ParsedCronRecord[] = [];
  let pendingMeta: { target: string; name?: string; desc?: string; lineIndex: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      pendingMeta = null;
      continue;
    }

    const metaMatch = trimmed.match(HT_META_RE);
    if (metaMatch) {
      const fields = parseMetaFields(metaMatch[2]);
      pendingMeta = {
        target: metaMatch[1],
        name: fields.name,
        desc: fields.desc,
        lineIndex: i,
      };
      continue;
    }

    let enabled = true;
    let body = trimmed;
    if (DISABLED_PREFIX_RE.test(trimmed)) {
      enabled = false;
      body = trimmed.replace(DISABLED_PREFIX_RE, '').trim();
    } else if (trimmed.startsWith('#')) {
      pendingMeta = null;
      continue;
    }

    const parsed = parseCronLine(body);
    if (!parsed) {
      pendingMeta = null;
      continue;
    }

    const target = pendingMeta?.target || stableCronTarget(`${parsed.schedule} ${parsed.command}`);
    const name = pendingMeta?.name || deriveFriendlyCronName(parsed.command);
    const managedByUi = Boolean(pendingMeta);
    const logFile = extractLogRedirect(parsed.command);

    records.push({
      target,
      name,
      description: pendingMeta?.desc,
      schedule: parsed.schedule,
      command: parsed.command,
      enabled,
      managedByUi,
      logFile,
      lineIndex: i,
      metaLineIndex: pendingMeta?.lineIndex ?? null,
    });
    pendingMeta = null;
  }
  return records;
}

function parseKeyValues(lines: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return out;
}

function parseExecStartPath(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = raw.match(/argv\[\]=([^;]+)/);
  return m?.[1]?.trim() || undefined;
}

export function parseJobsProbeOutput(raw: string, server: Pick<ServerConfig, 'id' | 'name'>): ManagedJob[] {
  const sections: Record<string, string[]> = {};
  let current = '';
  for (const line of raw.split(/\r?\n/)) {
    if (
      line === '__JOBS_TIMERS__' ||
      line === '__JOBS_TIMER_META__' ||
      line === '__JOBS_CRON__' ||
      line === '__JOBS_PIDS__'
    ) {
      current = line;
      sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
  }

  const runningPids = new Map<string, number>();
  for (const line of sections.__JOBS_PIDS__ || []) {
    const m = line.trim().match(/^([a-z0-9][a-z0-9_-]{0,47})=(\d+)$/);
    if (m) runningPids.set(m[1], Number(m[2]));
  }

  const jobs: ManagedJob[] = [];

  // Parse systemd timers from metadata blocks
  const metaLines = sections.__JOBS_TIMER_META__ || [];
  let curUnit = '';
  let curMode: 'unit' | 'svc' = 'unit';
  let unitLines: string[] = [];
  let svcName = '';
  let svcLines: string[] = [];

  const flushUnit = () => {
    if (!curUnit) return;
    const uKv = parseKeyValues(unitLines);
    const sKv = parseKeyValues(svcLines);
    const timerActive = uKv.ActiveState === 'active';
    const enabled = uKv.UnitFileState === 'enabled' || timerActive;
    const svcActive = sKv.ActiveState === 'activating' || sKv.ActiveState === 'active';
    const svcFailed = sKv.ActiveState === 'failed' || (sKv.Result && sKv.Result !== 'success' && sKv.Result !== 'n/a');
    const exitCodeRaw = sKv.ExecMainStatus;
    const exitCode = exitCodeRaw !== undefined && exitCodeRaw !== '' ? Number(exitCodeRaw) : undefined;
    const serviceUnit = svcName || uKv.Triggers?.split(/\s+/)[0] || curUnit.replace(/\.timer$/, '.service');

    let status: ManagedJob['status'];
    if (svcActive) status = 'running';
    else if (svcFailed) status = 'failed';
    else if (!enabled || uKv.UnitFileState === 'disabled' || uKv.UnitFileState === 'masked') status = 'disabled';
    else if (timerActive) status = 'active';
    else status = 'unknown';

    const scheduleFallback =
      curUnit === 'docker-autoupdate.timer'
        ? 'Sun *-*-* 03:30:00 UTC'
        : uKv.NextElapseUSecRealtime && uKv.NextElapseUSecRealtime !== 'n/a'
          ? 'Scheduled timer'
          : 'Unscheduled';

    const execCmd = parseExecStartPath(sKv.ExecStart) || serviceUnit;
    jobs.push({
      id: `${server.id}:systemd-timer:${curUnit}`,
      serverId: server.id,
      serverName: server.name,
      name: curUnit.replace(/\.timer$/, ''),
      kind: 'systemd-timer',
      scope: 'system',
      schedule: uKv.Description?.match(/\bevery\b.*$/i)?.[0] || scheduleFallback,
      command: execCmd,
      target: curUnit,
      serviceUnit,
      enabled,
      status,
      isSystem: isSystemTimerUnit(curUnit),
      managedByUi: false,
      nextRunAt: normalizeSystemdTimestamp(uKv.NextElapseUSecRealtime),
      lastRunAt: normalizeSystemdTimestamp(uKv.LastTriggerUSec || sKv.ExecMainExitTimestamp),
      lastResult: sKv.Result && sKv.Result !== 'n/a' ? sKv.Result : undefined,
      lastExitCode: exitCode !== undefined && Number.isFinite(exitCode) ? exitCode : undefined,
      scriptPath: extractScriptPath(execCmd),
      description: uKv.Description || undefined,
    });

    curUnit = '';
    curMode = 'unit';
    unitLines = [];
    svcName = '';
    svcLines = [];
  };

  for (const line of metaLines) {
    if (line.startsWith('__UNIT__:')) {
      flushUnit();
      curUnit = line.slice('__UNIT__:'.length).trim();
      curMode = 'unit';
      continue;
    }
    if (line.startsWith('__SVC__:')) {
      svcName = line.slice('__SVC__:'.length).trim();
      curMode = 'svc';
      continue;
    }
    if (curMode === 'unit') unitLines.push(line);
    else svcLines.push(line);
  }
  flushUnit();

  // Parse user crontab entries
  const cronRaw = (sections.__JOBS_CRON__ || []).join('\n');
  for (const rec of parseCronSection(cronRaw)) {
    const pid = runningPids.get(rec.target);
    jobs.push({
      id: `${server.id}:cron:${rec.target}`,
      serverId: server.id,
      serverName: server.name,
      name: rec.name,
      kind: 'cron',
      scope: 'user',
      schedule: rec.schedule,
      command: rec.command,
      target: rec.target,
      enabled: rec.enabled,
      status: pid ? 'running' : rec.enabled ? 'active' : 'disabled',
      isSystem: false,
      managedByUi: rec.managedByUi,
      runningPid: pid,
      logFile: rec.logFile,
      scriptPath: extractScriptPath(rec.command),
      description: rec.description,
    });
  }

  return jobs.sort((a, b) => {
    if (a.isSystem !== b.isSystem) return a.isSystem ? 1 : -1;
    if (a.status === 'running' && b.status !== 'running') return -1;
    if (b.status === 'running' && a.status !== 'running') return 1;
    if (a.status === 'failed' && b.status !== 'failed') return -1;
    if (b.status === 'failed' && a.status !== 'failed') return 1;
    return a.name.localeCompare(b.name);
  });
}

function getEligibleJobServers(config: HomelabConfig): ServerConfig[] {
  return config.servers.filter(
    (s) =>
      s.ssh?.enabled &&
      (s.metricsMode === 'local-linux' || s.metricsMode === 'ssh-linux' || !s.metricsMode),
  );
}

export async function collectJobsSnapshot(config: HomelabConfig): Promise<JobsSnapshot> {
  const servers = getEligibleJobServers(config);
  const serverErrors: Record<string, string> = {};
  const probeScript = buildJobsProbeScript();

  const results = await Promise.allSettled(
    servers.map(async (srv) => {
      const out = await execSshCommand(srv, probeScript, 9000);
      return parseJobsProbeOutput(out, srv);
    }),
  );

  const jobs: ManagedJob[] = [];
  results.forEach((res, idx) => {
    const srv = servers[idx];
    if (res.status === 'fulfilled') {
      jobs.push(...res.value);
    } else {
      serverErrors[srv.id] = res.reason instanceof Error ? res.reason.message : String(res.reason);
    }
  });

  return {
    jobs,
    serverErrors,
    collectedAt: new Date().toISOString(),
    source: 'live',
  };
}

function requireJobServer(config: HomelabConfig, serverId: string): ServerConfig {
  const srv = config.servers.find((s) => s.id === serverId);
  if (!srv || !srv.ssh?.enabled) {
    throw new Error(`SSH-enabled Linux server '${serverId}' not found`);
  }
  return srv;
}

async function readRemoteCrontab(server: ServerConfig): Promise<string> {
  const out = await execSshCommand(server, 'crontab -l 2>/dev/null || true', 7000);
  return out.replace(/\r\n/g, '\n');
}

async function writeRemoteCrontab(server: ServerConfig, content: string): Promise<void> {
  const normalized = content.endsWith('\n') || content === '' ? content : `${content}\n`;
  const b64 = Buffer.from(normalized, 'utf8').toString('base64');
  const script = [
    `mkdir -p ${STATE_DIR}`,
    `crontab -l > ${STATE_DIR}/crontab.bak.$(date -u +%Y%m%d%H%M%S) 2>/dev/null || true`,
    `printf %s ${shellSingleQuote(b64)} | base64 -d | crontab -`,
  ].join(' && ');
  await execSshCommand(server, script, 8000);
}

function buildMetaComment(id: string, name: string, description?: string): string {
  const cleanName = name.replace(/[|\r\n]/g, ' ').trim();
  const cleanDesc = (description || '').replace(/[|\r\n]/g, ' ').trim();
  return cleanDesc
    ? `# house-tour-job:${id} | name=${cleanName} | desc=${cleanDesc}`
    : `# house-tour-job:${id} | name=${cleanName}`;
}

function composeCronCommand(command: string, logFile?: string): string {
  const cleanCmd = validateJobCommand(command);
  const safeLog = validateLogFilePath(logFile);
  if (safeLog && !extractLogRedirect(cleanCmd)) {
    return `${cleanCmd} >> ${safeLog} 2>&1`;
  }
  return cleanCmd;
}

export async function writeJobScript(
  config: HomelabConfig,
  serverId: string,
  scriptPath: string,
  content: string,
): Promise<{ path: string; bytes: number }> {
  if (!isSafeScriptPath(scriptPath)) {
    throw new Error('Unsafe script path. Use an absolute or ~/ path ending in .sh, .bash, .py, .mjs, or .js');
  }
  if (!isSensitiveFileReadAllowed() && isSensitiveFilename(scriptPath)) {
    throw new Error(`Refusing to modify sensitive script path: ${scriptPath}`);
  }
  const normalized = validateScriptContent(content);
  const server = requireJobServer(config, serverId);
  const pathExpr = normalizeRemoteScriptExpr(scriptPath);
  const b64 = Buffer.from(normalized.endsWith('\n') ? normalized : `${normalized}\n`, 'utf8').toString('base64');
  const script = [
    `target=${pathExpr}`,
    `dir=$(dirname "$target")`,
    `mkdir -p "$dir"`,
    `if [ -L "$target" ]; then echo "REFUSE_SYMLINK"; exit 42; fi`,
    `if [ -f "$target" ]; then cp -p "$target" "$target.bak.$(date -u +%Y%m%d%H%M%S)" 2>/dev/null || true; fi`,
    `tmp="$dir/.ht-script.$$.tmp"`,
    `printf %s ${shellSingleQuote(b64)} | base64 -d > "$tmp"`,
    `chmod 0755 "$tmp"`,
    `mv -f "$tmp" "$target"`,
    `echo "SAVED=$target"`,
  ].join('\n');
  try {
    const out = await execSshCommand(server, script, 10000);
    if (out.includes('REFUSE_SYMLINK')) throw new Error('Refusing to overwrite a symlink');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/permission denied|read-only/i.test(msg)) {
      throw new Error(`No write permission for ${scriptPath} on ${server.name}`, { cause: err });
    }
    throw err;
  }
  return { path: scriptPath.trim(), bytes: Buffer.byteLength(normalized, 'utf8') };
}

export async function readJobScript(
  config: HomelabConfig,
  serverId: string,
  scriptPath: string,
  jobId = '',
): Promise<JobScriptResponse> {
  if (!isSafeScriptPath(scriptPath)) {
    throw new Error('Unsafe script path');
  }
  if (!isSensitiveFileReadAllowed() && isSensitiveFilename(scriptPath)) {
    throw new Error(`Refusing to read sensitive script path: ${scriptPath}`);
  }
  const server = requireJobServer(config, serverId);
  const pathExpr = normalizeRemoteScriptExpr(scriptPath);
  const probe = [
    `target=${pathExpr}`,
    `if [ ! -e "$target" ]; then echo "__HT_MISSING__"; exit 0; fi`,
    `if [ -L "$target" ] || [ ! -f "$target" ]; then echo "__HT_INVALID__"; exit 0; fi`,
    `if [ -w "$target" ]; then echo "__HT_WRITABLE__=1"; else echo "__HT_WRITABLE__=0"; fi`,
    `echo "__HT_CONTENT__"`,
    `head -c ${MAX_SCRIPT_BYTES} "$target"`,
  ].join('\n');
  const out = await execSshCommand(server, probe, 9000);
  if (out.includes('__HT_MISSING__')) {
    return {
      jobId,
      serverId: server.id,
      path: scriptPath.trim(),
      content: '',
      writable: true,
      exists: false,
      language: detectScriptLanguage(scriptPath),
      source: 'live',
    };
  }
  if (out.includes('__HT_INVALID__')) {
    throw new Error('Target script path is not a regular file');
  }
  const writable = /__HT_WRITABLE__=1/.test(out);
  const marker = '__HT_CONTENT__\n';
  const idx = out.indexOf(marker);
  const content = idx >= 0 ? out.slice(idx + marker.length) : '';
  return {
    jobId,
    serverId: server.id,
    path: scriptPath.trim(),
    content,
    writable,
    exists: true,
    language: detectScriptLanguage(scriptPath),
    source: 'live',
  };
}

export async function createCronJob(config: HomelabConfig, req: CreateJobRequest): Promise<ManagedJob> {
  const server = requireJobServer(config, req.serverId);
  const name = req.name.trim();
  if (!name || name.length > 80) throw new Error('Job name must be 1–80 characters');
  if (!isValidCronSchedule(req.schedule)) {
    throw new Error('Invalid cron schedule (expected 5 fields or @hourly/@daily/@weekly/@monthly/@reboot)');
  }
  const existing = await readRemoteCrontab(server);
  const existingTargets = new Set(parseCronSection(existing).map((r) => r.target));

  let slug = slugifyJobName(name);
  let suffix = 2;
  while (existingTargets.has(slug)) {
    slug = `${slugifyJobName(name).slice(0, 42)}-${suffix++}`;
  }

  let effectiveCommand = req.command;
  let savedScriptPath: string | undefined;
  if (req.scriptContent !== undefined && req.scriptContent.trim().length > 0) {
    const lang = req.scriptLanguage || 'bash';
    const ext = scriptExtensionFor(lang);
    savedScriptPath = `${SCRIPTS_DIR}/${slug}.${ext}`;
    await writeJobScript(config, server.id, savedScriptPath, req.scriptContent);
    effectiveCommand = scriptRunnerFor(lang, savedScriptPath);
  }
  const command = composeCronCommand(effectiveCommand, req.logFile);

  const enabled = req.enabled !== false;
  const metaLine = buildMetaComment(slug, name, req.description);
  const entryLine = `${enabled ? '' : '# DISABLED_BY_HT: '}${req.schedule.trim()} ${command}`;
  const trimmedExisting = existing.replace(/\n+$/, '');
  const next = trimmedExisting ? `${trimmedExisting}\n${metaLine}\n${entryLine}\n` : `${metaLine}\n${entryLine}\n`;
  await writeRemoteCrontab(server, next);

  return {
    id: `${server.id}:cron:${slug}`,
    serverId: server.id,
    serverName: server.name,
    name,
    kind: 'cron',
    scope: 'user',
    schedule: req.schedule.trim(),
    command,
    target: slug,
    enabled,
    status: enabled ? 'active' : 'disabled',
    isSystem: false,
    managedByUi: true,
    logFile: extractLogRedirect(command),
    scriptPath: savedScriptPath || extractScriptPath(command),
    description: req.description?.trim() || undefined,
  };
}

export async function updateCronJob(
  config: HomelabConfig,
  serverId: string,
  cronId: string,
  req: UpdateJobRequest,
): Promise<ManagedJob> {
  if (!isValidCronId(cronId)) throw new Error('Invalid cron job identifier');
  const server = requireJobServer(config, serverId);
  const raw = await readRemoteCrontab(server);
  const records = parseCronSection(raw);
  const target = records.find((r) => r.target === cronId);
  if (!target) throw new Error(`Cron job '${cronId}' not found on ${server.name}`);

  const nextSchedule = (req.schedule ?? target.schedule).trim();
  if (!isValidCronSchedule(nextSchedule)) throw new Error('Invalid cron schedule');
  const nextName = (req.name ?? target.name).trim();
  if (!nextName || nextName.length > 80) throw new Error('Job name must be 1–80 characters');
  const nextDesc = req.description !== undefined ? req.description.trim() : target.description;
  const nextCommand =
    req.command !== undefined || req.logFile !== undefined
      ? composeCronCommand(
          req.command ?? stripTrailingLogRedirect(target.command),
          req.logFile ?? target.logFile,
        )
      : target.command;
  const nextEnabled = req.enabled ?? target.enabled;

  const lines = raw.split('\n');
  const metaLine = buildMetaComment(cronId, nextName, nextDesc);
  const entryLine = `${nextEnabled ? '' : '# DISABLED_BY_HT: '}${nextSchedule} ${nextCommand}`;

  if (target.metaLineIndex !== null) {
    lines[target.metaLineIndex] = metaLine;
    lines[target.lineIndex] = entryLine;
  } else {
    lines.splice(target.lineIndex, 1, metaLine, entryLine);
  }

  await writeRemoteCrontab(server, lines.join('\n'));

  return {
    id: `${server.id}:cron:${cronId}`,
    serverId: server.id,
    serverName: server.name,
    name: nextName,
    kind: 'cron',
    scope: 'user',
    schedule: nextSchedule,
    command: nextCommand,
    target: cronId,
    enabled: nextEnabled,
    status: nextEnabled ? 'active' : 'disabled',
    isSystem: false,
    managedByUi: true,
    logFile: extractLogRedirect(nextCommand),
    description: nextDesc || undefined,
  };
}

export async function performJobAction(
  config: HomelabConfig,
  serverId: string,
  kind: 'systemd-timer' | 'cron',
  target: string,
  action: JobAction,
): Promise<string> {
  const server = requireJobServer(config, serverId);

  if (kind === 'systemd-timer') {
    if (!isValidSystemdUnit(target)) throw new Error('Invalid systemd unit name');
    if (action === 'delete') {
      throw new Error('Deleting systemd unit files from the UI is disabled for safety; disable the timer instead.');
    }
    const timerUnit = target.endsWith('.timer') ? target : `${target}.timer`;
    const serviceUnit = timerUnit.replace(/\.timer$/, '.service');
    let cmd = '';
    if (action === 'trigger') cmd = `sudo -n systemctl start --no-block ${shellSingleQuote(serviceUnit)}`;
    else if (action === 'stop') cmd = `sudo -n systemctl stop ${shellSingleQuote(serviceUnit)}`;
    else if (action === 'enable') cmd = `sudo -n systemctl enable --now ${shellSingleQuote(timerUnit)}`;
    else if (action === 'disable') cmd = `sudo -n systemctl disable --now ${shellSingleQuote(timerUnit)}`;

    try {
      await execSshCommand(server, cmd, 12000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/password|sudo/i.test(msg)) {
        throw new Error(
          `Passwordless sudo is required on ${server.name} to control systemd units (${action}).`,
          { cause: err },
        );
      }
      throw err;
    }
    return `${action === 'trigger' ? 'Triggered' : action === 'stop' ? 'Stopped' : action === 'enable' ? 'Enabled' : 'Disabled'} ${
      action === 'trigger' || action === 'stop' ? serviceUnit : timerUnit
    } on ${server.name}`;
  }

  // Cron actions
  if (!isValidCronId(target)) throw new Error('Invalid cron job identifier');
  const raw = await readRemoteCrontab(server);
  const records = parseCronSection(raw);
  const rec = records.find((r) => r.target === target);
  if (!rec) throw new Error(`Cron job '${target}' not found on ${server.name}`);

  if (action === 'trigger') {
    const pidFile = `${STATE_DIR}/${target}.pid`;
    const fallbackLog = `${STATE_DIR}/${target}.log`;
    const runBody = extractLogRedirect(rec.command)
      ? rec.command
      : `${rec.command} >> ${fallbackLog} 2>&1`;
    const cmd = [
      `mkdir -p ${STATE_DIR}`,
      `if [ -f ${pidFile} ]; then oldpid=$(tr -cd "0-9" < ${pidFile}); if [ -n "$oldpid" ] && kill -0 "$oldpid" 2>/dev/null; then echo "ALREADY_RUNNING=$oldpid"; exit 0; fi; fi`,
      `printf "\\n=== Manual trigger $(date -u +%%Y-%%m-%%dT%%H:%%M:%%SZ) ===\\n" >> ${rec.logFile ? shellSingleQuote(rec.logFile) : fallbackLog}`,
      `setsid nohup /bin/bash -lc ${shellSingleQuote(runBody)} >/dev/null 2>&1 < /dev/null & echo $! > ${pidFile}`,
      `echo "STARTED=$(cat ${pidFile})"`,
    ].join(' && ');
    const out = await execSshCommand(server, cmd, 10000);
    if (out.includes('ALREADY_RUNNING=')) return `${rec.name} is already running on ${server.name}`;
    return `Triggered ${rec.name} on ${server.name}`;
  }

  if (action === 'stop') {
    const pidFile = `${STATE_DIR}/${target}.pid`;
    const cmd = [
      `if [ -f ${pidFile} ]; then`,
      `  pid=$(tr -cd "0-9" < ${pidFile})`,
      `  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then`,
      `    kill -TERM -- -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true`,
      `    sleep 0.3`,
      `    kill -0 "$pid" 2>/dev/null && (kill -KILL -- -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true) || true`,
      `  fi`,
      `  rm -f ${pidFile}`,
      `  echo "STOPPED"`,
      `else echo "NOT_RUNNING"; fi`,
    ].join('\n');
    const out = await execSshCommand(server, cmd, 8000);
    return out.includes('STOPPED')
      ? `Stopped ${rec.name} on ${server.name}`
      : `${rec.name} was not running (manual run tracker cleared)`;
  }

  if (action === 'enable' || action === 'disable') {
    const lines = raw.split('\n');
    const enable = action === 'enable';
    lines[rec.lineIndex] = `${enable ? '' : '# DISABLED_BY_HT: '}${rec.schedule} ${rec.command}`;
    await writeRemoteCrontab(server, lines.join('\n'));
    return `${enable ? 'Enabled' : 'Paused'} ${rec.name} on ${server.name}`;
  }

  if (action === 'delete') {
    const lines = raw.split('\n');
    if (rec.metaLineIndex !== null && rec.metaLineIndex === rec.lineIndex - 1) {
      lines.splice(rec.metaLineIndex, 2);
    } else {
      lines.splice(rec.lineIndex, 1);
    }
    await writeRemoteCrontab(server, lines.join('\n'));
    await execSshCommand(server, `rm -f ${STATE_DIR}/${target}.pid`, 5000).catch(() => {});
    return `Deleted ${rec.name} on ${server.name}`;
  }

  throw new Error(`Unsupported action: ${String(action)}`);
}

export async function readJobLogs(
  config: HomelabConfig,
  serverId: string,
  kind: 'systemd-timer' | 'cron',
  target: string,
  tail = 200,
): Promise<JobLogsResponse> {
  const safeTail = Math.max(20, Math.min(1000, Math.round(tail)));
  const server = requireJobServer(config, serverId);

  if (kind === 'systemd-timer') {
    if (!isValidSystemdUnit(target)) throw new Error('Invalid systemd unit name');
    const serviceUnit = target.endsWith('.timer') ? target.replace(/\.timer$/, '.service') : target;
    const cmd = `(journalctl -u ${shellSingleQuote(serviceUnit)} -n ${safeTail} --no-pager -o short-iso 2>/dev/null || sudo -n journalctl -u ${shellSingleQuote(serviceUnit)} -n ${safeTail} --no-pager -o short-iso 2>&1 || true)`;
    const out = await execSshCommand(server, cmd, 10000);
    const lines = out.split(/\r?\n/).filter((l) => l.length > 0);
    return {
      jobId: `${server.id}:systemd-timer:${target}`,
      lines: lines.length > 0 ? lines : [`No journal entries for ${serviceUnit}.`],
      source: 'journalctl',
      logTarget: serviceUnit,
    };
  }

  if (!isValidCronId(target)) throw new Error('Invalid cron job identifier');
  const raw = await readRemoteCrontab(server);
  const rec = parseCronSection(raw).find((r) => r.target === target);
  const manualLog = `${STATE_DIR}/${target}.log`;
  const candidate = rec?.logFile ? shellSingleQuote(rec.logFile) : '';
  const cmd = candidate
    ? `if [ -r ${candidate} ]; then tail -n ${safeTail} ${candidate}; elif [ -r ${manualLog} ]; then tail -n ${safeTail} ${manualLog}; else echo "No log file found yet for ${target}."; fi`
    : `if [ -r ${manualLog} ]; then tail -n ${safeTail} ${manualLog}; else echo "No manual run log yet. Trigger this job to capture stdout/stderr."; fi`;
  const out = await execSshCommand(server, cmd, 8000);
  return {
    jobId: `${server.id}:cron:${target}`,
    lines: out.split(/\r?\n/).filter((l) => l.length > 0),
    source: 'logfile',
    logTarget: rec?.logFile || `${STATE_DIR.replace('$HOME', '~')}/${target}.log`,
  };
}
