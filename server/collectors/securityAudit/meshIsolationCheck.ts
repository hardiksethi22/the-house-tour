import net from 'node:net';
import type {
  AuditFinding,
  HomelabConfig,
  ServerConfig,
  TailmeshIsolationSummary,
  TailscaleExpectedIsolationRule,
} from '../../../shared/types.js';
import { execSshRaw } from '../../sshClient.js';
import { PortSchema, TargetHostSchema } from '../../validation.js';
import { recordIsolationProbeResults } from '../tailmesh/collector.js';

export type TcpProbeStatus = 'connected' | 'refused' | 'timeout' | 'unsupported' | 'error';

export interface TcpProbeOutcome {
  status: TcpProbeStatus;
  latencyMs?: number;
  detail: string;
}

export function probeTcpLocal(host: string, port: number, timeoutMs = 3000): Promise<TcpProbeOutcome> {
  const safeHost = TargetHostSchema.parse(host);
  const safePort = PortSchema.parse(port);

  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host: safeHost, port: safePort });
    let settled = false;

    const finish = (outcome: TcpProbeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      finish({
        status: 'timeout',
        detail: `TCP connect to ${safeHost}:${safePort} timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    socket.once('connect', () => {
      finish({
        status: 'connected',
        latencyMs: Date.now() - started,
        detail: `TCP handshake to ${safeHost}:${safePort} succeeded in ${Date.now() - started}ms`,
      });
    });

    socket.once('error', (err) => {
      const code = (err as { code?: string }).code;
      if (code === 'ECONNREFUSED') {
        finish({
          status: 'refused',
          detail: `TCP connect to ${safeHost}:${safePort} refused (ECONNREFUSED)`,
        });
      } else if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
        finish({
          status: 'timeout',
          detail: `TCP connect to ${safeHost}:${safePort} unreachable (${code})`,
        });
      } else {
        finish({
          status: 'error',
          detail: `TCP probe error for ${safeHost}:${safePort}: ${err.message}`,
        });
      }
    });
  });
}

export function buildRemoteTcpProbeCommand(host: string, port: number): string {
  const safeHost = TargetHostSchema.parse(host);
  const safePort = PortSchema.parse(port);
  const pyScript = Buffer.from(
    [
      'import socket, sys, time',
      'h, p = sys.argv[1], int(sys.argv[2])',
      't0 = time.monotonic()',
      'try:',
      '    s = socket.create_connection((h, p), timeout=3.0)',
      '    s.close()',
      '    print(f"__PROBE_OK__:{(time.monotonic()-t0)*1000:.1f}")',
      'except ConnectionRefusedError:',
      '    print("__PROBE_REFUSED__")',
      'except (TimeoutError, socket.timeout, OSError) as e:',
      '    print(f"__PROBE_TIMEOUT__:{e}")',
    ].join('\n'),
    'utf8',
  ).toString('base64');

  // Wrap probes with timeout 4 and portable fallbacks (python3 -> nc -> bash /dev/tcp)
  return [
    `if command -v python3 >/dev/null 2>&1; then`,
    `  timeout 4 python3 -c "import base64,sys;exec(base64.b64decode('${pyScript}'))" '${safeHost}' '${safePort}' 2>/dev/null || echo "__PROBE_TIMEOUT__"`,
    `elif command -v nc >/dev/null 2>&1; then`,
    `  timeout 4 nc -zv -w 3 '${safeHost}' '${safePort}' >/dev/null 2>&1 && echo "__PROBE_OK__:0" || echo "__PROBE_TIMEOUT__:nc"`,
    `elif command -v bash >/dev/null 2>&1; then`,
    `  timeout 4 bash -c "exec 3<>/dev/tcp/${safeHost}/${safePort}" >/dev/null 2>&1 && echo "__PROBE_OK__:0" || echo "__PROBE_TIMEOUT__:bash"`,
    `else`,
    `  echo "__PROBE_UNSUPPORTED__"`,
    `fi`,
  ].join(' ');
}

export function parseRemoteTcpProbeOutput(raw: string, host: string, port: number): TcpProbeOutcome {
  const trimmed = raw.trim();
  const okMatch = trimmed.match(/__PROBE_OK__:(\d+(?:\.\d+)?)/);
  if (okMatch) {
    const latencyMs = Math.round(Number(okMatch[1]) || 0);
    return {
      status: 'connected',
      latencyMs,
      detail: `TCP handshake to ${host}:${port} succeeded${latencyMs > 0 ? ` in ${latencyMs}ms` : ''}`,
    };
  }
  if (trimmed.includes('__PROBE_REFUSED__')) {
    return {
      status: 'refused',
      detail: `TCP connect to ${host}:${port} refused (ECONNREFUSED)`,
    };
  }
  if (trimmed.includes('__PROBE_UNSUPPORTED__')) {
    return {
      status: 'unsupported',
      detail: `No python3, nc, or bash /dev/tcp probe binary available on source host`,
    };
  }
  if (trimmed.includes('__PROBE_TIMEOUT__')) {
    return {
      status: 'timeout',
      detail: `TCP connect to ${host}:${port} timed out / dropped`,
    };
  }
  return {
    status: 'error',
    detail: trimmed || `Unexpected probe output for ${host}:${port}`,
  };
}

export function evaluateIsolationProbeOutcome(
  rule: TailscaleExpectedIsolationRule,
  fromNodeLabel: string,
  outcome: TcpProbeOutcome,
  checkedAt: string,
): { finding: AuditFinding; summary: TailmeshIsolationSummary } {
  const isBlockedOutcome = outcome.status === 'timeout' || outcome.status === 'refused';
  const isConnectedOutcome = outcome.status === 'connected';

  if (outcome.status === 'unsupported' || outcome.status === 'error') {
    return {
      summary: {
        id: rule.id,
        name: rule.name,
        fromNodeId: rule.fromNodeId,
        targetHost: rule.targetHost,
        port: rule.port,
        expect: rule.expect,
        status: 'unverified',
        detail: outcome.detail,
        checkedAt,
        description: rule.description,
      },
      finding: {
        id: `isolation:${rule.id}`,
        nodeId: rule.fromNodeId,
        nodeLabel: fromNodeLabel,
        category: 'mesh-isolation',
        layer: 'tailnet-mesh',
        severity: 'warn',
        title: `Isolation assertion "${rule.name}" could not be verified`,
        summary: outcome.detail,
        evidence: `${rule.fromNodeId} -> ${rule.targetHost}:${rule.port} (expect: ${rule.expect})\n${outcome.detail}`,
        checkedAt,
      },
    };
  }

  if (rule.expect === 'blocked') {
    if (isBlockedOutcome) {
      return {
        summary: {
          id: rule.id,
          name: rule.name,
          fromNodeId: rule.fromNodeId,
          targetHost: rule.targetHost,
          port: rule.port,
          expect: rule.expect,
          status: 'pass',
          detail: outcome.detail,
          checkedAt,
          description: rule.description,
        },
        finding: {
          id: `isolation:${rule.id}`,
          nodeId: rule.fromNodeId,
          nodeLabel: fromNodeLabel,
          category: 'mesh-isolation',
          layer: 'tailnet-mesh',
          severity: 'pass',
          title: `Verified blocked: ${rule.name}`,
          summary: `${fromNodeLabel} -> ${rule.targetHost}:${rule.port} blocked as expected (${outcome.status}).`,
          evidence: `${rule.description ? `${rule.description}\n` : ''}${outcome.detail}`,
          checkedAt,
        },
      };
    }

    return {
      summary: {
        id: rule.id,
        name: rule.name,
        fromNodeId: rule.fromNodeId,
        targetHost: rule.targetHost,
        port: rule.port,
        expect: rule.expect,
        status: 'fail',
        detail: outcome.detail,
        checkedAt,
        description: rule.description,
      },
      finding: {
        id: `isolation:${rule.id}`,
        nodeId: rule.fromNodeId,
        nodeLabel: fromNodeLabel,
        category: 'mesh-isolation',
        layer: 'tailnet-mesh',
        severity: 'crit',
        title: `Isolation breach: ${rule.name}`,
        summary: `Expected ${fromNodeLabel} -> ${rule.targetHost}:${rule.port} to be BLOCKED, but TCP connection succeeded!`,
        evidence: `${rule.description ? `${rule.description}\n` : ''}${outcome.detail}`,
        remediation: {
          explanation:
            'Tighten your Tailscale ACLs/grants or host UFW rules so this source node cannot reach the restricted port.',
          verifyCommand: `tailscale status && nc -zv -w 3 ${rule.targetHost} ${rule.port}`,
        },
        checkedAt,
      },
    };
  }

  // expect === 'allowed'
  if (isConnectedOutcome) {
    return {
      summary: {
        id: rule.id,
        name: rule.name,
        fromNodeId: rule.fromNodeId,
        targetHost: rule.targetHost,
        port: rule.port,
        expect: rule.expect,
        status: 'pass',
        detail: outcome.detail,
        checkedAt,
        description: rule.description,
      },
      finding: {
        id: `isolation:${rule.id}`,
        nodeId: rule.fromNodeId,
        nodeLabel: fromNodeLabel,
        category: 'mesh-isolation',
        layer: 'tailnet-mesh',
        severity: 'pass',
        title: `Verified allowed: ${rule.name}`,
        summary: `${fromNodeLabel} -> ${rule.targetHost}:${rule.port} reachable as required.`,
        evidence: `${rule.description ? `${rule.description}\n` : ''}${outcome.detail}`,
        checkedAt,
      },
    };
  }

  return {
    summary: {
      id: rule.id,
      name: rule.name,
      fromNodeId: rule.fromNodeId,
      targetHost: rule.targetHost,
      port: rule.port,
      expect: rule.expect,
      status: 'fail',
      detail: outcome.detail,
      checkedAt,
      description: rule.description,
    },
    finding: {
      id: `isolation:${rule.id}`,
      nodeId: rule.fromNodeId,
      nodeLabel: fromNodeLabel,
      category: 'mesh-isolation',
      layer: 'tailnet-mesh',
      severity: 'crit',
      title: `Required service path broken: ${rule.name}`,
      summary: `Expected ${fromNodeLabel} -> ${rule.targetHost}:${rule.port} to be ALLOWED, but probe failed (${outcome.status}).`,
      evidence: `${rule.description ? `${rule.description}\n` : ''}${outcome.detail}`,
      remediation: {
        explanation:
          'Verify the target service is listening on the Tailscale interface and permitted in Tailscale ACLs and host firewall.',
        verifyCommand: `nc -zv -w 3 ${rule.targetHost} ${rule.port}`,
      },
      checkedAt,
    },
  };
}

async function runSingleIsolationProbe(
  fromServer: ServerConfig | undefined,
  rule: TailscaleExpectedIsolationRule,
): Promise<TcpProbeOutcome> {
  if (!fromServer) {
    return {
      status: 'error',
      detail: `Configured fromNodeId "${rule.fromNodeId}" not found in servers list`,
    };
  }

  if (fromServer.metricsMode === 'local-linux' && process.platform === 'linux') {
    return probeTcpLocal(rule.targetHost, rule.port, 3000);
  }

  if (fromServer.ssh?.enabled && fromServer.ssh.host) {
    try {
      const cmd = buildRemoteTcpProbeCommand(rule.targetHost, rule.port);
      const res = await execSshRaw(fromServer, cmd, { timeoutMs: 5500, allowNonZero: true });
      return parseRemoteTcpProbeOutput(res.stdout.toString('utf8'), rule.targetHost, rule.port);
    } catch (err) {
      return {
        status: 'error',
        detail: `SSH probe error from ${fromServer.id}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return {
    status: 'error',
    detail: `No local Linux or SSH probe transport available for ${fromServer.id}`,
  };
}

export async function runMeshIsolationChecks(
  config: HomelabConfig,
  filterNodeIds?: Set<string>,
): Promise<AuditFinding[]> {
  const rules = (config.tailscale?.expectedIsolation || []).filter(
    (r) => !filterNodeIds || filterNodeIds.has(r.fromNodeId),
  );
  if (rules.length === 0) return [];

  const checkedAt = new Date().toISOString();
  const summaries: TailmeshIsolationSummary[] = [];
  const findings: AuditFinding[] = [];

  await Promise.all(
    rules.map(async (rule) => {
      const fromServer = config.servers.find((s) => s.id === rule.fromNodeId);
      const outcome = await runSingleIsolationProbe(fromServer, rule);
      const evaluated = evaluateIsolationProbeOutcome(
        rule,
        fromServer?.name || rule.fromNodeId,
        outcome,
        checkedAt,
      );
      summaries.push(evaluated.summary);
      findings.push(evaluated.finding);
    }),
  );

  recordIsolationProbeResults(summaries);
  return findings;
}
