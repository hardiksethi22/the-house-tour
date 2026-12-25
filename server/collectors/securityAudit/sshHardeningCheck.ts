import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditFinding,
  SecurityAuditNodeOverride,
  ServerConfig,
} from '../../../shared/types.js';
import { execReadOnlyOnNode, getAuditLayerForNode, resolveHostfsFilePath } from './nodeExec.js';

export interface SshDirectiveOccurrence {
  key: string;
  value: string;
  file: string;
  line: number;
}

export interface ParsedSshConfigResult {
  effective: Record<string, string>;
  winners: Record<string, SshDirectiveOccurrence>;
  overridden: Record<string, SshDirectiveOccurrence[]>;
  listenAddresses: string[];
  hasMatchBlocks: boolean;
}

export function parseSshdTOutput(raw: string): Record<string, string> {
  const effective: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^([a-z0-9_]+)\s+(.+)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (!(key in effective)) {
      effective[key] = val.toLowerCase();
    }
  }
  return effective;
}

function lexicalAsciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Parses OpenSSH drop-ins (/etc/ssh/sshd_config.d/*.conf in strict lexical order)
 * followed by /etc/ssh/sshd_config using OpenSSH first-match-wins semantics.
 */
export function parseOpenSshConfigFiles(
  files: Array<{ path: string; content: string }>,
): ParsedSshConfigResult {
  const dropIns = files
    .filter((f) => f.path.includes('sshd_config.d/'))
    .sort((a, b) => lexicalAsciiCompare(path.posix.basename(a.path), path.posix.basename(b.path)));
  const mainFiles = files.filter((f) => !f.path.includes('sshd_config.d/'));
  const ordered = [...dropIns, ...mainFiles];

  const effective: Record<string, string> = {};
  const winners: Record<string, SshDirectiveOccurrence> = {};
  const overridden: Record<string, SshDirectiveOccurrence[]> = {};
  const listenAddresses: string[] = [];
  let hasMatchBlocks = false;

  for (const file of ordered) {
    let inMatchBlock = false;
    const lines = file.content.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx++) {
      const stripped = lines[idx].replace(/#.*$/, '').trim();
      if (!stripped) continue;

      const m = stripped.match(/^([A-Za-z0-9_]+)(?:\s+|=)(.+)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const rawVal = m[2].trim().replace(/^["']|["']$/g, '');
      const val = rawVal.toLowerCase();

      if (key === 'match') {
        inMatchBlock = true;
        hasMatchBlocks = true;
        continue;
      }
      if (inMatchBlock || key === 'include') {
        continue;
      }

      if (key === 'listenaddress') {
        listenAddresses.push(rawVal);
        continue;
      }

      const occ: SshDirectiveOccurrence = {
        key,
        value: val,
        file: file.path,
        line: idx + 1,
      };

      if (!(key in effective)) {
        effective[key] = val;
        winners[key] = occ;
      } else {
        if (!overridden[key]) overridden[key] = [];
        overridden[key].push(occ);
      }
    }
  }

  return {
    effective,
    winners,
    overridden,
    listenAddresses,
    hasMatchBlocks,
  };
}

function isPrivateOrTailnetListenAddress(addr: string): boolean {
  const host = addr.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1').replace(/:\d+$/, '').trim();
  if (host === '127.0.0.1' || host === '::1') return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  if (/^192\.168\./.test(host) || /^10\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

export interface SshHardeningEvalInput {
  serverId: string;
  nodeLabel: string;
  layer: AuditFinding['layer'];
  isTermux?: boolean;
  sshdTRaw?: string;
  configFiles: Array<{ path: string; content: string }>;
  checkedAt: string;
}

export function evaluateSshHardening(input: SshHardeningEvalInput): AuditFinding[] {
  const { serverId, nodeLabel, layer, isTermux, sshdTRaw, configFiles, checkedAt } = input;
  const parsedFiles = parseOpenSshConfigFiles(configFiles);
  const sshdTMap = sshdTRaw?.trim() ? parseSshdTOutput(sshdTRaw) : {};
  const hasSshdT = Object.keys(sshdTMap).length > 0;

  // Prefer live `sshd -T` effective directives when available, otherwise use OpenSSH first-match-wins file parse.
  // Default OpenSSH values: PasswordAuthentication=yes, KbdInteractiveAuthentication=yes, PermitRootLogin=prohibit-password
  const passAuth =
    sshdTMap.passwordauthentication ??
    parsedFiles.effective.passwordauthentication ??
    (configFiles.length > 0 ? 'yes' : undefined);
  const kbdAuth =
    sshdTMap.kbdinteractiveauthentication ??
    sshdTMap.challengeresponseauthentication ??
    parsedFiles.effective.kbdinteractiveauthentication ??
    parsedFiles.effective.challengeresponseauthentication ??
    (configFiles.length > 0 ? 'yes' : undefined);
  const rootLogin =
    sshdTMap.permitrootlogin ??
    parsedFiles.effective.permitrootlogin ??
    (configFiles.length > 0 ? 'prohibit-password' : undefined);
  const pubkeyAuth =
    sshdTMap.pubkeyauthentication ??
    parsedFiles.effective.pubkeyauthentication ??
    'yes';

  if (!hasSshdT && configFiles.length === 0) {
    return [
      {
        id: `${serverId}:ssh:unreadable`,
        nodeId: serverId,
        nodeLabel,
        category: 'ssh',
        layer,
        severity: 'warn',
        title: 'SSH configuration could not be inspected',
        summary: 'Neither `sudo -n sshd -T` nor readable sshd_config files were accessible.',
        remediation: {
          explanation: 'Verify sshd_config permissions or run `sudo sshd -T` manually on the host.',
          verifyCommand: 'sudo sshd -T | grep -E "passwordauthentication|kbdinteractive|permitrootlogin"',
        },
        checkedAt,
      },
    ];
  }

  const privateOnlyListen =
    parsedFiles.listenAddresses.length > 0 &&
    parsedFiles.listenAddresses.every(isPrivateOrTailnetListenAddress);

  const issues: string[] = [];
  const trapMessages: string[] = [];
  const trapRenameHints: string[] = [];

  const checkPrecedenceTrap = (key: string, badVal: string, goodVal: string) => {
    const win = parsedFiles.winners[key];
    const later = (parsedFiles.overridden[key] || []).find((o) => o.value === goodVal);
    if (win && win.value === badVal && later) {
      const winBase = path.posix.basename(win.file);
      const laterBase = path.posix.basename(later.file);
      trapMessages.push(
        `Drop-in precedence trap: ${winBase}:${win.line} sets ${key}=${win.value} BEFORE ${laterBase}:${later.line} sets ${later.value} (OpenSSH first-match-wins).`,
      );
      if (win.file.includes('sshd_config.d/') && later.file.includes('sshd_config.d/')) {
        trapRenameHints.push(
          `sudo mv ${later.file} /etc/ssh/sshd_config.d/00-hardening.conf`,
        );
      }
    }
  };

  if (passAuth === 'yes') {
    issues.push('PasswordAuthentication yes');
    checkPrecedenceTrap('passwordauthentication', 'yes', 'no');
  }
  if (kbdAuth === 'yes') {
    issues.push('KbdInteractiveAuthentication yes');
    checkPrecedenceTrap('kbdinteractiveauthentication', 'yes', 'no');
  }
  if (rootLogin === 'yes') {
    issues.push('PermitRootLogin yes');
    checkPrecedenceTrap('permitrootlogin', 'yes', 'no');
  }

  const evidenceParts = [
    `Source: ${hasSshdT ? 'sshd -T (effective runtime config)' : 'OpenSSH config file parser (first-match-wins)'}`,
    `PasswordAuthentication = ${passAuth ?? 'unknown'}${parsedFiles.winners.passwordauthentication ? ` (${parsedFiles.winners.passwordauthentication.file}:${parsedFiles.winners.passwordauthentication.line})` : ''}`,
    `KbdInteractiveAuthentication = ${kbdAuth ?? 'unknown'}${parsedFiles.winners.kbdinteractiveauthentication ? ` (${parsedFiles.winners.kbdinteractiveauthentication.file}:${parsedFiles.winners.kbdinteractiveauthentication.line})` : ''}`,
    `PermitRootLogin = ${rootLogin ?? 'unknown'}${parsedFiles.winners.permitrootlogin ? ` (${parsedFiles.winners.permitrootlogin.file}:${parsedFiles.winners.permitrootlogin.line})` : ''}`,
    `PubkeyAuthentication = ${pubkeyAuth}`,
  ];
  if (parsedFiles.listenAddresses.length > 0) {
    evidenceParts.push(`ListenAddress = ${parsedFiles.listenAddresses.join(', ')}`);
  }
  if (trapMessages.length > 0) {
    evidenceParts.push(...trapMessages);
  }

  if (issues.length > 0) {
    const severity: AuditFinding['severity'] = privateOnlyListen ? 'warn' : 'crit';

    const remediation = isTermux
      ? {
          explanation:
            'Disable SSH password authentication in Termux ($PREFIX/etc/ssh/sshd_config) and restart sshd detached so active SSH sessions are not dropped abruptly.',
          commands: [
            'sed -i "s/^#*PasswordAuthentication.*/PasswordAuthentication no/" $PREFIX/etc/ssh/sshd_config',
            'grep -q "^PasswordAuthentication" $PREFIX/etc/ssh/sshd_config || echo "PasswordAuthentication no" >> $PREFIX/etc/ssh/sshd_config',
            'pkill sshd; setsid sshd >/dev/null 2>&1 </dev/null &',
          ],
          verifyCommand: 'grep -E "^(PasswordAuthentication|KbdInteractiveAuthentication|PermitRootLogin)" $PREFIX/etc/ssh/sshd_config',
        }
      : trapMessages.length > 0
        ? {
            explanation:
              'OpenSSH evaluates directives using first-match-wins across /etc/ssh/sshd_config.d/*.conf in lexical order. Rename your hardening drop-in to 00-hardening.conf so it wins before 50-cloud-init.conf.',
            commands: [
              ...(trapRenameHints.length > 0
                ? Array.from(new Set(trapRenameHints))
                : [
                    'printf "PasswordAuthentication no\\nKbdInteractiveAuthentication no\\nPermitRootLogin no\\n" | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf',
                  ]),
              'sudo sshd -t && sudo systemctl reload ssh',
            ],
            verifyCommand: 'sudo sshd -T | grep -E "passwordauthentication|kbdinteractive|permitrootlogin"',
          }
        : {
            explanation:
              'Enforce key-only SSH authentication in /etc/ssh/sshd_config.d/00-hardening.conf (loaded first under OpenSSH first-match-wins precedence) and validate before reloading.',
            commands: [
              'printf "PasswordAuthentication no\\nKbdInteractiveAuthentication no\\nPermitRootLogin no\\n" | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf',
              'sudo sshd -t && sudo systemctl reload ssh',
            ],
            verifyCommand: 'sudo sshd -T | grep -E "passwordauthentication|kbdinteractive|permitrootlogin"',
          };

    return [
      {
        id: `${serverId}:ssh:weak-auth`,
        nodeId: serverId,
        nodeLabel,
        category: 'ssh',
        layer,
        severity,
        title: trapMessages.length > 0
          ? 'SSH hardening overridden by drop-in precedence trap'
          : 'SSH password or root password login enabled',
        summary:
          trapMessages[0] ||
          `Insecure SSH settings active (${issues.join(', ')})${privateOnlyListen ? ' — restricted to private ListenAddress' : ''}.`,
        evidence: evidenceParts.join('\n'),
        remediation,
        checkedAt,
      },
    ];
  }

  const winningDropIn = parsedFiles.winners.passwordauthentication?.file;
  const winningLabel = winningDropIn ? ` (${path.posix.basename(winningDropIn)} precedence)` : '';

  return [
    {
      id: `${serverId}:ssh:key-only`,
      nodeId: serverId,
      nodeLabel,
      category: 'ssh',
      layer,
      severity: 'pass',
      title: `SSH key-only authentication enforced${winningLabel}`,
      summary: `PasswordAuthentication=no, KbdInteractiveAuthentication=${kbdAuth}, PermitRootLogin=${rootLogin}.`,
      evidence: evidenceParts.join('\n'),
      checkedAt,
    },
  ];
}

export async function runSshHardeningCheck(
  server: ServerConfig,
  override?: SecurityAuditNodeOverride,
): Promise<AuditFinding[]> {
  const checkedAt = new Date().toISOString();
  const layer = getAuditLayerForNode(server);
  const isTermux = Boolean(override?.isTermux || server.metricsMode === 'ssh-termux');

  if (isTermux) {
    const cmd = [
      'echo "__FILE__:$PREFIX/etc/ssh/sshd_config"',
      'cat "$PREFIX/etc/ssh/sshd_config" 2>/dev/null || cat /data/data/com.termux/files/usr/etc/ssh/sshd_config 2>/dev/null || true',
    ].join('; ');
    const res = await execReadOnlyOnNode(server, cmd, 5000);
    const content = res.stdout.replace(/^__FILE__:.*\n?/, '');
    return evaluateSshHardening({
      serverId: server.id,
      nodeLabel: server.name,
      layer,
      isTermux: true,
      configFiles: content.trim()
        ? [{ path: '$PREFIX/etc/ssh/sshd_config', content }]
        : [],
      checkedAt,
    });
  }

  const cmd = [
    'echo "__SSHD_T__"; sudo -n sshd -T 2>/dev/null || true',
    'for f in /etc/ssh/sshd_config.d/*.conf /etc/ssh/sshd_config; do [ -r "$f" ] && { echo "__FILE__:$f"; cat "$f"; }; done',
  ].join('; ');

  let raw = '';
  try {
    const res = await execReadOnlyOnNode(server, cmd, 5500);
    raw = res.stdout;
  } catch (err) {
    // Only local-linux nodes have a /hostfs fallback; elsewhere surface the transport failure.
    if (!(server.metricsMode === 'local-linux' && process.platform === 'linux')) throw err;
  }

  let sshdTRaw = '';
  const configFiles: Array<{ path: string; content: string }> = [];
  let mode: 'none' | 'sshd-t' | 'file' = 'none';
  let currentFilePath = '';
  let currentBuf: string[] = [];

  const flushFile = () => {
    if (currentFilePath) {
      configFiles.push({ path: currentFilePath, content: currentBuf.join('\n') });
    }
    currentFilePath = '';
    currentBuf = [];
  };

  for (const line of raw.split(/\r?\n/)) {
    if (line === '__SSHD_T__') {
      flushFile();
      mode = 'sshd-t';
      continue;
    }
    if (line.startsWith('__FILE__:')) {
      flushFile();
      mode = 'file';
      currentFilePath = line.slice('__FILE__:'.length).trim();
      continue;
    }
    if (mode === 'sshd-t') {
      sshdTRaw += (sshdTRaw ? '\n' : '') + line;
    } else if (mode === 'file') {
      currentBuf.push(line);
    }
  }
  flushFile();

  // If local-linux inside Alpine container, read host /hostfs/etc/ssh/... files directly
  if (server.metricsMode === 'local-linux' && process.platform === 'linux' && configFiles.length === 0) {
    const hostSshdDir = resolveHostfsFilePath('/etc/ssh/sshd_config.d');
    if (hostSshdDir) {
      try {
        for (const name of fs.readdirSync(hostSshdDir).filter((n) => n.endsWith('.conf')).sort(lexicalAsciiCompare)) {
          const full = path.join(hostSshdDir, name);
          let fd: number | undefined;
          try {
            fd = fs.openSync(full, 'r');
            if (fs.fstatSync(fd).isFile()) {
              configFiles.push({
                path: `/etc/ssh/sshd_config.d/${name}`,
                content: fs.readFileSync(fd, 'utf8'),
              });
            }
          } finally {
            if (fd !== undefined) fs.closeSync(fd);
          }
        }
      } catch {
        // ignore unreadable dir
      }
    }
    const hostMain = resolveHostfsFilePath('/etc/ssh/sshd_config');
    if (hostMain) {
      try {
        configFiles.push({
          path: '/etc/ssh/sshd_config',
          content: fs.readFileSync(hostMain, 'utf8'),
        });
      } catch {
        // ignore
      }
    }
    if (!sshdTRaw.trim() && server.ssh?.enabled) {
      try {
        const sshRes = await execReadOnlyOnNode(
          { ...server, metricsMode: 'ssh-linux' },
          'sudo -n sshd -T 2>/dev/null || true',
          4000,
        );
        if (sshRes.stdout.trim()) sshdTRaw = sshRes.stdout;
      } catch {
        // ignore
      }
    }
  }

  return evaluateSshHardening({
    serverId: server.id,
    nodeLabel: server.name,
    layer,
    isTermux: false,
    sshdTRaw,
    configFiles,
    checkedAt,
  });
}
