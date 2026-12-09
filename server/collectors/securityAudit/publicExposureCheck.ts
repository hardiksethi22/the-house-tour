import type { AuditFinding, HomelabConfig, SecurityAuditNodeOverride } from '../../../shared/types.js';
import { IpAddressSchema, PortSchema } from '../../validation.js';
import { probeTcpLocal, type TcpProbeOutcome } from './meshIsolationCheck.js';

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
        summary: `External TCP probe to ${publicIp}:${port} failed (${outcome.status}) as expected.`,
        evidence: outcome.detail,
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
        summary: `TCP ${publicIp}:${port} accepted connection from external probe!`,
        evidence: `TCP ${publicIp}:${port} accepted connection from external probe (${outcome.detail})`,
        remediation: {
          explanation: `Block public ingress to TCP port ${port} in your cloud VCN Security List / Security Group and host firewall so administrative access stays Tailscale-only.`,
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
      evidence: outcome.detail,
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
    evidence: outcome.detail,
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
