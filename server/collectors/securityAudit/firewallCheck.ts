import fs from 'node:fs';
import type {
  AuditFinding,
  SecurityAuditNodeOverride,
  ServerConfig,
} from '../../../shared/types.js';
import { execReadOnlyOnNode, getAuditLayerForNode, resolveHostfsFilePath } from './nodeExec.js';

export interface FirewallEvaluationInput {
  serverId: string;
  nodeLabel: string;
  layer: AuditFinding['layer'];
  isTermux?: boolean;
  override?: SecurityAuditNodeOverride;
  ufwStatusRaw?: string;
  ufwConfRaw?: string;
  defaultUfwRaw?: string;
  nftRaw?: string;
  ip6Raw?: string;
  hasWildcardIpv6Listeners: boolean;
  checkedAt: string;
}

export function isPublicGlobalIpv6(addr: string): boolean {
  const clean = addr.split('/')[0].trim().toLowerCase();
  if (!clean || clean === '::1' || clean.startsWith('fe80:') || clean.startsWith('::ffff:')) {
    return false;
  }
  // Exclude RFC 4193 Unique Local Addresses (fc00::/7, including Tailscale fd7a::)
  if (/^f[cd][0-9a-f]{2}:/.test(clean) || /^f[cd][0-9a-f]{0,2}$/.test(clean.split(':')[0] || '')) {
    return false;
  }
  // Global Unicast 2000::/3 (leading nibble 2 or 3)
  const firstWord = clean.split(':')[0] || '';
  if (firstWord.length === 4 && (firstWord[0] === '2' || firstWord[0] === '3')) {
    return true;
  }
  if (firstWord.length >= 1 && firstWord.length < 4) {
    // e.g. `2001:...` has length 4, `200:...` padded is `0200` (not 2000::/3), only 4-hex-digit 2xxx/3xxx is 2000::/3
    return false;
  }
  return false;
}

export function parseGlobalPublicIpv6(ip6Raw: string): string[] {
  const out: string[] = [];
  for (const line of ip6Raw.split(/\r?\n/)) {
    const m = line.match(/\binet6\s+([0-9a-fA-F:]+(?:\/\d+)?)/);
    if (!m) continue;
    const addr = m[1];
    if (isPublicGlobalIpv6(addr)) {
      out.push(addr);
    }
  }
  return Array.from(new Set(out));
}

export function evaluateFirewallPosture(input: FirewallEvaluationInput): AuditFinding[] {
  const {
    serverId,
    nodeLabel,
    layer,
    isTermux,
    override,
    ufwStatusRaw = '',
    ufwConfRaw = '',
    defaultUfwRaw = '',
    nftRaw = '',
    ip6Raw = '',
    hasWildcardIpv6Listeners,
    checkedAt,
  } = input;

  if (isTermux || override?.isTermux) {
    return [
      {
        id: `${serverId}:firewall:termux`,
        nodeId: serverId,
        nodeLabel,
        category: 'firewall',
        layer,
        severity: 'pass',
        title: 'Android / Termux non-root network isolation',
        summary: 'Non-root Termux runs inside Android app sandbox; host UFW is not applicable.',
        checkedAt,
      },
    ];
  }

  const publicIpv6 = parseGlobalPublicIpv6(ip6Raw);
  const ufwActiveByStatus = /\bStatus:\s*active\b/i.test(ufwStatusRaw);
  const ufwInactiveByStatus = /\bStatus:\s*inactive\b/i.test(ufwStatusRaw);
  const ufwEnabledByConf = /^\s*ENABLED\s*=\s*yes\b/im.test(ufwConfRaw);
  const ufwIpv6Enabled =
    /^\s*IPV6\s*=\s*yes\b/im.test(defaultUfwRaw) || /\(v6\)/i.test(ufwStatusRaw);
  const nftHasInputFilter = /\bchain\s+input\b/i.test(nftRaw) && /\b(drop|reject)\b/i.test(nftRaw);

  const ipv4Active = ufwActiveByStatus || (!ufwInactiveByStatus && ufwEnabledByConf) || nftHasInputFilter;
  const ipv6Active =
    (ufwActiveByStatus && ufwIpv6Enabled) ||
    (!ufwInactiveByStatus && ufwEnabledByConf && ufwIpv6Enabled) ||
    (/\btable\s+(?:inet|ip6)\b/i.test(nftRaw) && nftHasInputFilter);

  if (override?.ignoreUfwInactive) {
    const reason = override.ignoreUfwReason || 'Filtered by upstream cloud VCN / security group';
    return [
      {
        id: `${serverId}:firewall:override-ok`,
        nodeId: serverId,
        nodeLabel,
        category: 'firewall',
        layer,
        severity: 'pass',
        title: 'Firewall check satisfied via node override',
        summary: `UFW inactive (${reason})`,
        evidence: [
          ufwStatusRaw.trim() || `ufw.conf ENABLED=${ufwEnabledByConf ? 'yes' : 'no/unavailable'}`,
          publicIpv6.length > 0 ? `Global IPv6: ${publicIpv6.join(', ')}` : 'Global IPv6: none',
        ].join('\n'),
        checkedAt,
      },
    ];
  }

  // Critical escalation: Global public IPv6 + no IPv6 firewall + wildcard [::] listeners
  if (publicIpv6.length > 0 && !ipv6Active && hasWildcardIpv6Listeners) {
    return [
      {
        id: `${serverId}:firewall:public-ipv6-unfiltered`,
        nodeId: serverId,
        nodeLabel,
        category: 'firewall',
        layer,
        severity: 'crit',
        title: 'Global IPv6 address exposed without active IPv6 firewall',
        summary: `Host has global IPv6 (${publicIpv6.join(', ')}) and wildcard [::] listeners with IPv6 firewall inactive.`,
        evidence: [
          `Global IPv6 addresses: ${publicIpv6.join(', ')}`,
          `UFW IPv6 enabled: ${ufwIpv6Enabled ? 'yes' : 'no/unknown'}`,
          `Wildcard [::] listeners present: yes`,
          ufwStatusRaw.trim() || ufwConfRaw.trim() || 'No active firewall output collected',
        ].join('\n'),
        remediation: {
          explanation:
            'Enable IPv6 filtering in UFW (/etc/default/ufw) and reload UFW so wildcard [::] services are not reachable over public IPv6.',
          commands: [
            'sudo sed -i "s/^IPV6=.*/IPV6=yes/" /etc/default/ufw',
            'sudo ufw default deny incoming',
            'sudo ufw reload',
          ],
          verifyCommand: 'sudo ufw status verbose && ip -6 -o addr show scope global',
        },
        checkedAt,
      },
    ];
  }

  if (!ipv4Active) {
    return [
      {
        id: `${serverId}:firewall:inactive`,
        nodeId: serverId,
        nodeLabel,
        category: 'firewall',
        layer,
        severity: 'warn',
        title: 'Host firewall (UFW / nftables) is inactive or unconfirmed',
        summary: ufwInactiveByStatus
          ? 'UFW reported Status: inactive on this host.'
          : 'Could not confirm active UFW or nftables input drop policy.',
        evidence: [
          ufwStatusRaw.trim() || 'ufw status unavailable (non-root or not installed)',
          ufwConfRaw.trim() || '/etc/ufw/ufw.conf unavailable',
        ].join('\n'),
        remediation: {
          explanation:
            'Enable UFW with default-deny incoming rules (allowing Tailscale interface tailscale0), or configure securityAudit.nodeOverrides.<node>.ignoreUfwInactive if upstream VCN/LAN firewall handles filtering.',
          commands: [
            'sudo ufw default deny incoming',
            'sudo ufw allow in on tailscale0',
            'sudo ufw --force enable',
          ],
          verifyCommand: 'sudo ufw status verbose',
        },
        checkedAt,
      },
    ];
  }

  if (publicIpv6.length > 0 && !ipv6Active) {
    return [
      {
        id: `${serverId}:firewall:ipv6-disabled`,
        nodeId: serverId,
        nodeLabel,
        category: 'firewall',
        layer,
        severity: 'warn',
        title: 'IPv4 firewall active, but IPv6 filtering disabled',
        summary: `Host has global IPv6 (${publicIpv6.join(', ')}) while UFW IPV6=yes is not enabled.`,
        evidence: [
          `Global IPv6: ${publicIpv6.join(', ')}`,
          defaultUfwRaw.trim() || ufwStatusRaw.trim(),
        ].join('\n'),
        remediation: {
          explanation: 'Set IPV6=yes in /etc/default/ufw and reload UFW to protect IPv6 interfaces.',
          commands: [
            'sudo sed -i "s/^IPV6=.*/IPV6=yes/" /etc/default/ufw',
            'sudo ufw reload',
          ],
          verifyCommand: 'sudo ufw status verbose',
        },
        checkedAt,
      },
    ];
  }

  const evidenceLines = [
    ufwStatusRaw.trim()
      ? ufwStatusRaw.trim().split('\n').slice(0, 12).join('\n')
      : `ufw.conf ENABLED=yes · IPV6=${ufwIpv6Enabled ? 'yes' : 'no'}`,
    `Global public IPv6: ${publicIpv6.length > 0 ? publicIpv6.join(', ') : 'none'}`,
  ];

  return [
    {
      id: `${serverId}:firewall:active`,
      nodeId: serverId,
      nodeLabel,
      category: 'firewall',
      layer,
      severity: 'pass',
      title: ipv6Active ? 'Host firewall active (IPv4 + IPv6)' : 'Host firewall active',
      summary: ipv6Active
        ? `Firewall filtering active with IPv6 protection (${publicIpv6.length} public IPv6 addr).`
        : 'Host firewall active; no unprotected global IPv6 exposure detected.',
      evidence: evidenceLines.join('\n'),
      checkedAt,
    },
  ];
}

export async function runFirewallCheck(
  server: ServerConfig,
  hasWildcardIpv6Listeners: boolean,
  override?: SecurityAuditNodeOverride,
): Promise<AuditFinding[]> {
  const checkedAt = new Date().toISOString();
  const layer = getAuditLayerForNode(server);

  if (override?.isTermux || server.metricsMode === 'ssh-termux') {
    return evaluateFirewallPosture({
      serverId: server.id,
      nodeLabel: server.name,
      layer,
      isTermux: true,
      override,
      hasWildcardIpv6Listeners,
      checkedAt,
    });
  }

  const cmd = [
    'echo "__UFW_STATUS__"; sudo -n ufw status verbose 2>/dev/null || true',
    'echo "__UFW_CONF__"; cat /etc/ufw/ufw.conf 2>/dev/null || true',
    'echo "__UFW_DEF__"; grep -E "^IPV6=" /etc/default/ufw 2>/dev/null || true',
    'echo "__NFT__"; sudo -n nft list ruleset 2>/dev/null | head -n 60 || true',
    'echo "__IP6__"; ip -6 -o addr show scope global 2>/dev/null || true',
  ].join('; ');

  let raw = '';
  try {
    const res = await execReadOnlyOnNode(server, cmd, 5500);
    raw = res.stdout;
  } catch (err) {
    // Only local-linux nodes have a /hostfs fallback; elsewhere an unreachable host must not be
    // reported as an inactive firewall.
    if (!(server.metricsMode === 'local-linux' && process.platform === 'linux')) throw err;
  }

  const sections: Record<string, string> = {};
  let curr = '';
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^__(UFW_STATUS|UFW_CONF|UFW_DEF|NFT|IP6)__$/);
    if (m) {
      curr = m[1];
      sections[curr] = '';
    } else if (curr) {
      sections[curr] = (sections[curr] ? `${sections[curr]}\n` : '') + line;
    }
  }

  // Inside Alpine container with /hostfs mounted read-only, read host's /etc/ufw files if local command lacked them
  if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
    if (!sections.UFW_CONF?.trim()) {
      const p = resolveHostfsFilePath('/etc/ufw/ufw.conf');
      if (p) sections.UFW_CONF = fs.readFileSync(p, 'utf8');
    }
    if (!sections.UFW_DEF?.trim()) {
      const p = resolveHostfsFilePath('/etc/default/ufw');
      if (p) sections.UFW_DEF = fs.readFileSync(p, 'utf8');
    }
    // If local-linux lacks `ufw` binary (in container) and SSH is configured on loopback/tailnet, try SSH once for `sudo -n ufw status`
    if (!sections.UFW_STATUS?.trim() && server.ssh?.enabled) {
      try {
        const sshRes = await execReadOnlyOnNode(
          { ...server, metricsMode: 'ssh-linux' },
          'sudo -n ufw status verbose 2>/dev/null || true',
          4000,
        );
        if (sshRes.stdout.trim()) sections.UFW_STATUS = sshRes.stdout;
      } catch {
        // Non-fatal fallback
      }
    }
  }

  return evaluateFirewallPosture({
    serverId: server.id,
    nodeLabel: server.name,
    layer,
    override,
    ufwStatusRaw: sections.UFW_STATUS || '',
    ufwConfRaw: sections.UFW_CONF || '',
    defaultUfwRaw: sections.UFW_DEF || '',
    nftRaw: sections.NFT || '',
    ip6Raw: sections.IP6 || '',
    hasWildcardIpv6Listeners,
    checkedAt,
  });
}
