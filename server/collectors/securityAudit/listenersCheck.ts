import type {
  AuditFinding,
  SecurityAuditNodeOverride,
  ServerConfig,
} from '../../../shared/types.js';
import { execReadOnlyOnNode, getAuditLayerForNode } from './nodeExec.js';

export interface ParsedListener {
  proto: string;
  localAddr: string;
  port: number;
  processName?: string;
  isWildcard: boolean;
  isIpv6Wildcard: boolean;
  isTailscaleIp: boolean;
  isLoopback: boolean;
  rawLine: string;
}

const SENSITIVE_WILDCARD_PORTS = new Set([22, 111, 139, 445, 2049, 2375]);

function isWildcardAddress(addr: string): boolean {
  const clean = addr.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  return clean === '0.0.0.0' || clean === '::' || clean === '*' || clean === '::ffff:0.0.0.0';
}

function isIpv6WildcardAddress(addr: string): boolean {
  const clean = addr.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  return clean === '::' || clean === '*';
}

function isTailscaleAddress(addr: string): boolean {
  const clean = addr.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(clean)) return true;
  if (clean.startsWith('fd7a:115c:a1e0:')) return true;
  return false;
}

function isLoopbackAddress(addr: string): boolean {
  const clean = addr.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean.startsWith('127.');
}

function splitHostPort(endpoint: string): { addr: string; port: number } | null {
  const trimmed = endpoint.trim();
  // [::]:22 or [fd7a::1]%tailscale0:2049
  const bracketed = trimmed.match(/^\[([^\]]+)\]:(\d+|\*)$/);
  if (bracketed) {
    const port = Number(bracketed[2]);
    return Number.isNaN(port) ? null : { addr: bracketed[1], port };
  }
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon <= 0) return null;
  const addr = trimmed.slice(0, lastColon).replace(/%[^:]+$/, '');
  const port = Number(trimmed.slice(lastColon + 1));
  if (Number.isNaN(port)) return null;
  return { addr, port };
}

export function parseSsOutput(raw: string): ParsedListener[] {
  const listeners: ParsedListener[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^(Netid|Proto|State)\b/i.test(trimmed)) continue;

    const cols = trimmed.split(/\s+/);
    if (cols.length < 5) continue;

    const proto = cols[0].toLowerCase();
    if (!/^(tcp|udp|tcp6|udp6|raw)$/.test(proto)) continue;

    // ss output: Netid State Recv-Q Send-Q Local-Address:Port Peer-Address:Port [Process]
    const localToken = cols[4];
    const hp = splitHostPort(localToken);
    if (!hp || hp.port <= 0) continue;

    const procMatch = trimmed.match(/users:\(\("([^"]+)"/);
    const processName = procMatch ? procMatch[1] : undefined;

    listeners.push({
      proto,
      localAddr: hp.addr,
      port: hp.port,
      processName,
      isWildcard: isWildcardAddress(hp.addr),
      isIpv6Wildcard: isIpv6WildcardAddress(hp.addr),
      isTailscaleIp: isTailscaleAddress(hp.addr),
      isLoopback: isLoopbackAddress(hp.addr),
      rawLine: trimmed,
    });
  }

  return listeners;
}

export interface ListenersEvalResult {
  listeners: ParsedListener[];
  hasWildcardIpv6Listeners: boolean;
  findings: AuditFinding[];
  ssRaw?: string;
  checkedAt?: string;
}

export function evaluateListeners(input: {
  serverId: string;
  nodeLabel: string;
  layer: AuditFinding['layer'];
  ssRaw: string;
  override?: SecurityAuditNodeOverride;
  isFirewallConfirmedActive?: boolean;
  checkedAt: string;
}): ListenersEvalResult {
  const {
    serverId,
    nodeLabel,
    layer,
    ssRaw,
    override,
    isFirewallConfirmedActive,
    checkedAt,
  } = input;

  const listeners = parseSsOutput(ssRaw);
  const hasWildcardIpv6Listeners = listeners.some((l) => l.isIpv6Wildcard);
  const findings: AuditFinding[] = [];

  if (!ssRaw.trim()) {
    return {
      listeners,
      hasWildcardIpv6Listeners: false,
      findings: [
        {
          id: `${serverId}:listeners:unavailable`,
          nodeId: serverId,
          nodeLabel,
          category: 'listeners',
          layer,
          severity: 'info',
          title: 'Socket listener inspection unavailable',
          summary: '`ss -tuln` produced no output on this host.',
          checkedAt,
        },
      ],
    };
  }

  const wildcardSensitive = listeners.filter(
    (l) => l.isWildcard && SENSITIVE_WILDCARD_PORTS.has(l.port),
  );

  // Separate critical Docker API (2375) and RPC/SMB/NFS from SSH wildcard
  const dockerApiWildcard = wildcardSensitive.filter((l) => l.port === 2375);
  const nfsSmbRpcWildcard = wildcardSensitive.filter((l) =>
    [111, 139, 445, 2049].includes(l.port),
  );
  const sshWildcard = wildcardSensitive.filter((l) => l.port === 22);

  if (dockerApiWildcard.length > 0) {
    findings.push({
      id: `${serverId}:listeners:docker-api-wildcard`,
      nodeId: serverId,
      nodeLabel,
      category: 'listeners',
      layer,
      severity: 'crit',
      title: 'Unauthenticated Docker TCP API (:2375) bound to wildcard address',
      summary: `Port 2375 is listening on ${dockerApiWildcard.map((l) => l.localAddr).join(', ')} instead of 127.0.0.1 or Tailscale IP.`,
      evidence: dockerApiWildcard.map((l) => l.rawLine).join('\n'),
      remediation: {
        explanation:
          'Bind docker-socket-proxy or Docker TCP API exclusively to 127.0.0.1 or the Tailscale interface IP.',
        commands: [
          'Update docker-compose.yml ports: "127.0.0.1:2375:2375" (or "<TAILSCALE_IP>:2375:2375")',
          'docker compose up -d docker-socket-proxy',
        ],
        verifyCommand: 'ss -tulnp | grep 2375',
      },
      checkedAt,
    });
  }

  if (nfsSmbRpcWildcard.length > 0) {
    const severity: AuditFinding['severity'] =
      isFirewallConfirmedActive || override?.ignoreUfwInactive ? 'warn' : 'crit';
    findings.push({
      id: `${serverId}:listeners:storage-wildcard`,
      nodeId: serverId,
      nodeLabel,
      category: 'listeners',
      layer,
      severity,
      title: `Storage/RPC ports (${Array.from(new Set(nfsSmbRpcWildcard.map((l) => l.port))).join(', ')}) bound to wildcard`,
      summary: `${nfsSmbRpcWildcard.length} storage/RPC listener(s) bound to 0.0.0.0 / [::] instead of Tailscale or LAN IP.`,
      evidence: nfsSmbRpcWildcard.map((l) => l.rawLine).join('\n'),
      remediation: {
        explanation:
          'Restrict NFS/SMB/rpcbind listeners to your Tailscale IP or local subnet, or ensure UFW denies ingress on non-Tailscale interfaces.',
        commands: [
          'sudo ufw allow in on tailscale0 to any port 2049 proto tcp',
          'sudo ufw deny 2049',
        ],
        verifyCommand: 'ss -tulnp | grep -E ":(111|139|445|2049)\\b"',
      },
      checkedAt,
    });
  }

  if (sshWildcard.length > 0) {
    const severity: AuditFinding['severity'] = override?.ignoreUfwInactive ? 'info' : 'warn';
    findings.push({
      id: `${serverId}:listeners:ssh-wildcard`,
      nodeId: serverId,
      nodeLabel,
      category: 'listeners',
      layer,
      severity,
      title: 'SSH daemon (:22) listening on wildcard interface',
      summary: override?.ignoreUfwInactive
        ? 'SSH bound to 0.0.0.0 / [::]; relies on cloud VCN / security group to block public ingress.'
        : 'SSH bound to 0.0.0.0 / [::] instead of specific Tailscale / LAN ListenAddress.',
      evidence: sshWildcard.map((l) => l.rawLine).join('\n'),
      remediation: {
        explanation:
          'Optionally bind sshd exclusively to your Tailscale IP (and LAN IP if desired) via ListenAddress.',
        commands: [
          'echo "ListenAddress <TAILSCALE_IP>" | sudo tee /etc/ssh/sshd_config.d/01-listen.conf',
          'sudo sshd -t && sudo systemctl reload ssh',
        ],
        verifyCommand: 'ss -tulnp | grep ":22\\b"',
      },
      checkedAt,
    });
  }

  // Bind drift detection: process (or host) binds some listeners to Tailscale IP and leaks others on wildcard
  const byProc = new Map<string, ParsedListener[]>();
  for (const l of listeners) {
    if (!l.processName) continue;
    const list = byProc.get(l.processName) || [];
    list.push(l);
    byProc.set(l.processName, list);
  }

  const driftDetails: string[] = [];
  for (const [proc, items] of byProc.entries()) {
    const tsItems = items.filter((i) => i.isTailscaleIp);
    const wildItems = items.filter((i) => i.isWildcard && !isLoopbackAddress(i.localAddr));
    if (tsItems.length > 0 && wildItems.length > 0) {
      driftDetails.push(
        `Process "${proc}" binds Tailscale IP (${tsItems.map((i) => `${i.localAddr}:${i.port}`).join(', ')}) while leaking wildcard (${wildItems.map((i) => `${i.localAddr}:${i.port}`).join(', ')})`,
      );
    }
  }

  // Also detect host-level bind drift when process names are absent (non-root `ss -tuln`):
  // e.g. node/service binds some ports to 100.64.x.y while non-web admin ports (2375, 2049, 8080, 9000, 9443, 8888, 3000) bind wildcard
  if (driftDetails.length === 0) {
    const tsListeners = listeners.filter((l) => l.isTailscaleIp);
    const nonStandardWildcards = listeners.filter(
      (l) => l.isWildcard && ![53, 68, 80, 443, 5353, 41641].includes(l.port) && !SENSITIVE_WILDCARD_PORTS.has(l.port),
    );
    if (tsListeners.length > 0 && nonStandardWildcards.length > 0) {
      driftDetails.push(
        `Mixed interface bindings: Tailscale-scoped (${tsListeners.map((i) => `${i.localAddr}:${i.port}`).slice(0, 4).join(', ')}) alongside wildcard non-HTTP listeners (${nonStandardWildcards.map((i) => `${i.localAddr}:${i.port}`).slice(0, 6).join(', ')})`,
      );
    }
  }

  if (driftDetails.length > 0) {
    findings.push({
      id: `${serverId}:listeners:bind-drift`,
      nodeId: serverId,
      nodeLabel,
      category: 'listeners',
      layer,
      severity: 'warn',
      title: 'Listener bind drift detected (Tailscale-scoped + wildcard mix)',
      summary: driftDetails[0],
      evidence: [
        ...driftDetails,
        '--- Raw listeners sample ---',
        ...listeners.slice(0, 20).map((l) => l.rawLine),
      ].join('\n'),
      remediation: {
        explanation:
          'Standardize service bind addresses so internal dashboards, APIs, and proxies listen only on 127.0.0.1 or the Tailscale interface IP.',
        verifyCommand: 'ss -tulnp',
      },
      checkedAt,
    });
  }

  if (findings.length === 0) {
    const wildcardCount = listeners.filter((l) => l.isWildcard).length;
    findings.push({
      id: `${serverId}:listeners:clean`,
      nodeId: serverId,
      nodeLabel,
      category: 'listeners',
      layer,
      severity: 'pass',
      title: 'No risky wildcard daemon bindings or bind drift',
      summary: `Inspected ${listeners.length} socket listeners (${wildcardCount} wildcard non-sensitive; 0 sensitive wildcards).`,
      evidence: listeners.slice(0, 15).map((l) => l.rawLine).join('\n'),
      checkedAt,
    });
  }

  return {
    listeners,
    hasWildcardIpv6Listeners,
    findings,
    ssRaw,
    checkedAt,
  };
}

export async function runListenersCheck(
  server: ServerConfig,
  override?: SecurityAuditNodeOverride,
  isFirewallConfirmedActive = false,
): Promise<ListenersEvalResult> {
  const checkedAt = new Date().toISOString();
  const layer = getAuditLayerForNode(server);

  const cmd = 'sudo -n ss -tulnp 2>/dev/null || ss -tulnp 2>/dev/null || ss -tuln 2>/dev/null || true';
  // Transport failures (SSH refused, timeout, no route) propagate so the runner reports the host as
  // unreachable instead of inferring posture from missing output. Empty output from a successful
  // command still yields the "inspection unavailable" finding.
  const res = await execReadOnlyOnNode(server, cmd, 5000);
  const ssRaw = res.stdout;

  return evaluateListeners({
    serverId: server.id,
    nodeLabel: server.name,
    layer,
    ssRaw,
    override,
    isFirewallConfirmedActive,
    checkedAt,
  });
}
