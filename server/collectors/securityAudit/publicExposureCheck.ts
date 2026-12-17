import type { AuditFinding, HomelabConfig, SecurityAuditNodeOverride } from '../../../shared/types.js';
import { IpAddressSchema, PortSchema } from '../../validation.js';
import { probeTcpLocal, type TcpProbeOutcome } from './meshIsolationCheck.js';

/**
 * Probes originate from the House Tour server, not from an independent internet vantage point.
 * Cloud NAT hairpinning or running on the probed host can make results differ from the open internet.
 */
export const PUBLIC_PROBE_LIMITATION =
  'Probe origin: the House Tour server. Results can differ from the open internet (for example with cloud NAT hairpinning or when the dashboard runs on the probed host); confirm from an outside network.';

function withLimitation(detail: string): string {
  return `${detail}\n${PUBLIC_PROBE_LIMITATION}`;
}

export function evaluatePublicExposureProbe(input: {
  serverId: string;
  nodeLabel: string;
  publicIp: string;
  port: number;
  expectedState: 'closed' | 'open';
  outcome: TcpProbeOutcome;
  checkedAt: string;
}): AuditFinding {
  const { serverId, nodeLabel, publicIp, port, expectedState, outcome, checkedAt } = input;

  if (expectedState === 'closed') {
    if (outcome.status === 'timeout' || outcome.status === 'refused') {
      return {
        id: `${serverId}:public-exposure:closed-${port}`,
        nodeId: serverId,
        nodeLabel,
        category: 'public-exposure',
        layer: 'public-internet',
        severity: 'pass',
        title: `Public port :${port} unreachable (${outcome.status})`,
        summary: `TCP probe to ${publicIp}:${port} failed (${outcome.status}), as expected for a closed port.`,
        evidence: withLimitation(outcome.detail),
        checkedAt,
      };
    }

    if (outcome.status === 'connected') {
      return {
        id: `${serverId}:public-exposure:open-${port}`,
        nodeId: serverId,
        nodeLabel,
        category: 'public-exposure',
        layer: 'public-internet',
        severity: 'crit',
        title: `Public port :${port} exposed on ${publicIp}`,
        summary: `TCP ${publicIp}:${port} accepted a connection although it is configured as expected-closed.`,
        evidence: withLimitation(`TCP ${publicIp}:${port} accepted a connection (${outcome.detail})`),
        remediation: {
          explanation: `Block public ingress to TCP port ${port} in your cloud VCN Security List / Security Group and host firewall so administrative access stays Tailscale-only. Run the verify command from a network outside your cloud and LAN.`,
          verifyCommand: `nc -zv -w 3 ${publicIp} ${port}`,
        },
        checkedAt,
      };
    }

    return {
      id: `${serverId}:public-exposure:err-${port}`,
      nodeId: serverId,
      nodeLabel,
      category: 'public-exposure',
      layer: 'public-internet',
      severity: 'info',
      title: `Public port :${port} probe inconclusive`,
      summary: outcome.detail,
      evidence: PUBLIC_PROBE_LIMITATION,
      checkedAt,
    };
  }

  // expectedState === 'open'
  if (outcome.status === 'connected') {
    return {
      id: `${serverId}:public-exposure:expected-open-${port}`,
      nodeId: serverId,
      nodeLabel,
      category: 'public-exposure',
      layer: 'public-internet',
      severity: 'pass',
      title: `Expected public ingress :${port} reachable`,
      summary: `Public TCP ${publicIp}:${port} responded in ${outcome.latencyMs ?? 0}ms.`,
      evidence: withLimitation(outcome.detail),
      checkedAt,
    };
  }

  return {
    id: `${serverId}:public-exposure:expected-open-down-${port}`,
    nodeId: serverId,
    nodeLabel,
    category: 'public-exposure',
    layer: 'public-internet',
    severity: 'warn',
    title: `Expected public port :${port} unreachable`,
    summary: `Public TCP ${publicIp}:${port} did not accept connections (${outcome.status}).`,
    evidence: withLimitation(outcome.detail),
    checkedAt,
  };
}

export async function runPublicExposureChecks(
  config: HomelabConfig,
  filterNodeIds?: Set<string>,
): Promise<AuditFinding[]> {
  const overrides = config.securityAudit?.nodeOverrides || {};
  const checkedAt = new Date().toISOString();
  const tasks: Array<Promise<AuditFinding>> = [];

  for (const [nodeId, override] of Object.entries(overrides) as Array<
    [string, SecurityAuditNodeOverride]
  >) {
    if (filterNodeIds && !filterNodeIds.has(nodeId)) continue;
    if (!override.publicIp) continue;

    const publicIp = IpAddressSchema.parse(override.publicIp);
    const server = config.servers.find((s) => s.id === nodeId);
    const nodeLabel = server?.name || nodeId;

    const closedPorts = override.expectedClosedPublicPorts ?? [22];
    for (const rawPort of closedPorts) {
      const port = PortSchema.parse(rawPort);
      tasks.push(
        probeTcpLocal(publicIp, port, 3000).then((outcome) =>
          evaluatePublicExposureProbe({
            serverId: nodeId,
            nodeLabel,
            publicIp,
            port,
            expectedState: 'closed',
            outcome,
            checkedAt,
          }),
        ),
      );
    }

    const openPorts = override.expectedOpenPublicPorts ?? [];
    for (const rawPort of openPorts) {
      const port = PortSchema.parse(rawPort);
      tasks.push(
        probeTcpLocal(publicIp, port, 3000).then((outcome) =>
          evaluatePublicExposureProbe({
            serverId: nodeId,
            nodeLabel,
            publicIp,
            port,
            expectedState: 'open',
            outcome,
            checkedAt,
          }),
        ),
      );
    }
  }

  return Promise.all(tasks);
}
