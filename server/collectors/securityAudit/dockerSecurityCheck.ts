import type {
  AuditFinding,
  ContainerInfo,
  SecurityAuditNodeOverride,
  ServerConfig,
} from '../../../shared/types.js';
import { createDockerClient } from '../../collectors.js';
import { getAuditLayerForNode } from './nodeExec.js';

const SENSITIVE_CONTAINER_PORTS = new Set([2375, 3306, 5432, 6379, 27017]);
const ADMIN_CONTAINER_PORTS = new Set([2375, 3000, 3002, 8088, 8090, 8888, 9000, 9443]);

export function evaluateDockerSecurity(input: {
  server: ServerConfig;
  containers: ContainerInfo[];
  override?: SecurityAuditNodeOverride;
  checkedAt: string;
}): AuditFinding[] {
  const { server, containers, override, checkedAt } = input;
  const layer = getAuditLayerForNode(server);

  if (server.docker.mode === 'none') {
    return [
      {
        id: `${server.id}:docker:not-applicable`,
        nodeId: server.id,
        nodeLabel: server.name,
        category: 'docker',
        layer,
        severity: 'pass',
        title: 'Docker engine not deployed on this host',
        summary: 'Node is configured with docker.mode=none; container attack surface is absent.',
        checkedAt,
      },
    ];
  }

  const running = containers.filter((c) => c.state === 'running');
  if (running.length === 0) {
    return [
      {
        id: `${server.id}:docker:none-running`,
        nodeId: server.id,
        nodeLabel: server.name,
        category: 'docker',
        layer,
        severity: 'info',
        title: 'No running Docker containers inspected',
        summary: 'Docker daemon returned zero running containers or was unreachable during audit.',
        checkedAt,
      },
    ];
  }

  const findings: AuditFinding[] = [];

  // 1. Wildcard published ports (0.0.0.0 / ::) — Docker iptables bypasses UFW
  const wildcardContainers: Array<{ name: string; bindings: string[]; hasSensitivePort: boolean }> = [];
  for (const c of running) {
    const bindings: string[] = [];
    let hasSensitivePort = false;

    if (c.portBindings && c.portBindings.length > 0) {
      for (const b of c.portBindings) {
        if (!b.publicPort) continue;
        const ip = (b.ip || '0.0.0.0').trim();
        if (ip === '0.0.0.0' || ip === '::' || ip === '') {
          bindings.push(`${ip || '0.0.0.0'}:${b.publicPort}->${b.privatePort}/${b.type}`);
          if (SENSITIVE_CONTAINER_PORTS.has(b.publicPort) || SENSITIVE_CONTAINER_PORTS.has(b.privatePort)) {
            hasSensitivePort = true;
          }
        }
      }
    } else {
      for (const p of c.ports) {
        // SSH format `0.0.0.0:8083->80/tcp` or API format `8083:80/tcp` (without explicit IP)
        const cliMatch = p.match(/^(\[[^\]]+\]|[\d.]+):(\d+)->(\d+)\/(tcp|udp)$/i);
        if (cliMatch) {
          const ip = cliMatch[1].replace(/^\[|\]$/g, '');
          const pub = Number(cliMatch[2]);
          if (ip === '0.0.0.0' || ip === '::') {
            bindings.push(p);
            if (SENSITIVE_CONTAINER_PORTS.has(pub)) hasSensitivePort = true;
          }
        } else {
          const apiMatch = p.match(/^(\d+):(\d+)\/(tcp|udp)$/i);
          if (apiMatch) {
            const pub = Number(apiMatch[1]);
            bindings.push(`0.0.0.0:${p}`);
            if (SENSITIVE_CONTAINER_PORTS.has(pub)) hasSensitivePort = true;
          }
        }
      }
    }

    if (bindings.length > 0) {
      wildcardContainers.push({ name: c.name, bindings: Array.from(new Set(bindings)), hasSensitivePort });
    }
  }

  if (wildcardContainers.length > 0) {
    const behindPerimeter = Boolean(override?.ignoreUfwInactive || server.lanIp);
    const anySensitive = wildcardContainers.some((wc) => wc.hasSensitivePort);
    const severity: AuditFinding['severity'] = anySensitive && !behindPerimeter ? 'crit' : 'warn';

    findings.push({
      id: `${server.id}:docker:wildcard-ports`,
      nodeId: server.id,
      nodeLabel: server.name,
      category: 'docker',
      layer,
      severity,
      title: `Docker containers publishing wildcard ports (${wildcardContainers.length})`,
      summary: behindPerimeter
        ? `${wildcardContainers.length} container(s) bind 0.0.0.0/:: (Docker iptables bypasses UFW, mitigated by ${override?.ignoreUfwInactive ? 'cloud VCN firewall' : 'LAN NAT'}).`
        : `${wildcardContainers.length} container(s) publish ports on 0.0.0.0/:: — Docker iptables chains bypass UFW rules.`,
      evidence: wildcardContainers
        .map((wc) => `${wc.name}: ${wc.bindings.join(', ')}`)
        .join('\n'),
      remediation: {
        explanation:
          'Bind published Docker ports explicitly to 127.0.0.1 or your Tailscale IP in Compose (e.g. "${TAILSCALE_IP}:8096:8096") because Docker manipulates iptables directly and bypasses UFW.',
        commands: [
          `# Example in docker-compose.yml:\nports:\n  - "${server.tailscaleIp}:8080:8080"`,
          'docker compose up -d',
        ],
        verifyCommand: 'docker ps --format "table {{.Names}}\\t{{.Ports}}"',
      },
      checkedAt,
    });
  }

  // 2. Raw /var/run/docker.sock bind mounts (excluding socket-proxy containers)
  const rawSockContainers = running.filter((c) => {
    const isSocketProxy = /socket[-_]?proxy|dockerproxy/i.test(c.name) || /socket[-_]?proxy/i.test(c.image);
    if (isSocketProxy) return false;
    return c.mounts.some((m) => m.includes('/var/run/docker.sock'));
  });

  if (rawSockContainers.length > 0) {
    findings.push({
      id: `${server.id}:docker:raw-socket-mount`,
      nodeId: server.id,
      nodeLabel: server.name,
      category: 'docker',
      layer,
      severity: 'warn',
      title: `Raw Docker socket mounted in ${rawSockContainers.length} container(s)`,
      summary:
        'Containers mounting /var/run/docker.sock directly hold root-equivalent control over the host Docker daemon.',
      evidence: rawSockContainers
        .map((c) => `${c.name} (${c.image}): ${c.mounts.filter((m) => m.includes('docker.sock')).join(', ')}`)
        .join('\n'),
      remediation: {
        explanation:
          'Replace direct /var/run/docker.sock mounts with a read-only docker-socket-proxy (CONTAINERS=1, POST=0) bound to 127.0.0.1:2375.',
        commands: [
          'docker compose --profile docker-proxy up -d',
          '# Point app DOCKER_HOST=tcp://127.0.0.1:2375 instead of /var/run/docker.sock',
        ],
        verifyCommand: 'docker ps --filter volume=/var/run/docker.sock --format "{{.Names}}"',
      },
      checkedAt,
    });
  }

  // 3. --privileged containers
  const privilegedContainers = running.filter((c) => c.privileged === true);
  if (privilegedContainers.length > 0) {
    findings.push({
      id: `${server.id}:docker:privileged`,
      nodeId: server.id,
      nodeLabel: server.name,
      category: 'docker',
      layer,
      severity: 'crit',
      title: `Privileged container(s) running (${privilegedContainers.length})`,
      summary: `${privilegedContainers.map((c) => c.name).join(', ')} running with --privileged (full host kernel capabilities).`,
      evidence: privilegedContainers.map((c) => `${c.name} (${c.image}) privileged=true`).join('\n'),
      remediation: {
        explanation:
          'Remove `privileged: true` and grant only the minimal Linux capabilities needed (e.g. `cap_add: [NET_ADMIN]`).',
        verifyCommand: 'docker inspect --format "{{.Name}} privileged={{.HostConfig.Privileged}}" $(docker ps -q)',
      },
      checkedAt,
    });
  }

  // 4. network_mode: host + exposed admin ports
  const hostAdminContainers = running.filter((c) => {
    const isHostNet =
      c.networkMode === 'host' || c.restartPolicy === 'host' || c.networks.includes('host');
    if (!isHostNet) return false;
    const ports = (c.portBindings || []).flatMap((b) => [b.publicPort, b.privatePort]).filter(Boolean) as number[];
    const parsedFromStrings = c.ports
      .map((p) => Number(p.match(/(\d+)/)?.[1]))
      .filter((n) => !Number.isNaN(n));
    return [...ports, ...parsedFromStrings].some((p) => ADMIN_CONTAINER_PORTS.has(p));
  });

  if (hostAdminContainers.length > 0) {
    findings.push({
      id: `${server.id}:docker:host-network-admin`,
      nodeId: server.id,
      nodeLabel: server.name,
      category: 'docker',
      layer,
      severity: 'warn',
      title: `Host-networked container(s) exposing admin ports (${hostAdminContainers.length})`,
      summary: `${hostAdminContainers.map((c) => c.name).join(', ')} use network_mode=host while serving admin/control-plane ports.`,
      evidence: hostAdminContainers
        .map((c) => `${c.name}: network=host, ports=[${c.ports.join(', ')}]`)
        .join('\n'),
      remediation: {
        explanation:
          'Ensure host-networked admin containers bind to 127.0.0.1 or Tailscale IP, or verify upstream firewall blocks public ingress.',
        verifyCommand: 'ss -tulnp | grep -E ":(2375|3000|8088|8090|8888|9000|9443)\\b"',
      },
      checkedAt,
    });
  }

  if (findings.length === 0) {
    findings.push({
      id: `${server.id}:docker:hardened`,
      nodeId: server.id,
      nodeLabel: server.name,
      category: 'docker',
      layer,
      severity: 'pass',
      title: 'Docker container bindings and isolation hardened',
      summary: `Audited ${running.length} running container(s): no wildcard exposures, raw socket mounts, or privileged flags.`,
      checkedAt,
    });
  }

  return findings;
}

export async function runDockerSecurityCheck(
  server: ServerConfig,
  overviewContainers: ContainerInfo[],
  override?: SecurityAuditNodeOverride,
): Promise<AuditFinding[]> {
  const checkedAt = new Date().toISOString();
  let containers = overviewContainers.filter((c) => c.serverId === server.id);

  // Enrich privileged flag via live Docker API if accessible (best effort, 1.5s cap)
  if (server.docker.mode !== 'none' && containers.length > 0) {
    const docker = createDockerClient(server);
    if (docker) {
      await Promise.allSettled(
        containers
          .filter((c) => c.state === 'running' && c.privileged === undefined)
          .slice(0, 16)
          .map(async (c) => {
            try {
              const info = await Promise.race([
                docker.getContainer(c.name).inspect(),
                new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500)),
              ]);
              c.privileged = Boolean(info.HostConfig?.Privileged);
            } catch {
              // Socket proxy may restrict /inspect
            }
          }),
      );
      containers = [...containers];
    }
  }

  return evaluateDockerSecurity({
    server,
    containers,
    override,
    checkedAt,
  });
}
