import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  DiagnosticCategory,
  DiagnosticCheckResult,
  DiagnosticsReport,
  HostTelemetry,
  HomelabConfig,
  OverviewPayload,
  ServerConfig,
} from '../shared/types.js';
import { collectAdGuardSnapshot, collectSyncthingSnapshot } from './appInsights.js';
import { isReadOnlyMode } from './auth.js';
import { createDockerClient, isAndroidServer } from './collectors.js';
import { execReadOnlyOnNode } from './collectors/securityAudit/nodeExec.js';
import { HOSTNAME_RE, isValidIpAddress } from './validation.js';

const execFileAsync = promisify(execFile);

let latestDiagnosticsReport: DiagnosticsReport | null = null;

export function getLatestDiagnosticsReport(): DiagnosticsReport | null {
  return latestDiagnosticsReport;
}

export interface RunDiagnosticsOptions {
  category?: DiagnosticCategory;
  serverId?: string;
}

function makeCheckId(...parts: Array<string | undefined>): string {
  return parts
    .filter(Boolean)
    .join(':')
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, '-');
}

function shouldRunCategory(
  opt: RunDiagnosticsOptions | undefined,
  category: DiagnosticCategory,
): boolean {
  return !opt?.category || opt.category === category;
}

function shouldRunServer(opt: RunDiagnosticsOptions | undefined, serverId?: string): boolean {
  if (!opt?.serverId) return true;
  if (!serverId) return true;
  return opt.serverId === serverId;
}

async function resolveWithResolver(serverIp: string, domain: string): Promise<{
  ok: boolean;
  latencyMs: number;
  detail: string;
}> {
  const started = Date.now();
  try {
    const resolver = new dns.Resolver();
    resolver.setServers([serverIp]);
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('DNS query timeout (2s)')), 2000),
    );
    const ips = await Promise.race([resolver.resolve4(domain), timeout]);
    return {
      ok: true,
      latencyMs: Date.now() - started,
      detail: `${domain} -> ${ips.slice(0, 2).join(', ')}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runRemoteDnsProbe(
  server: ServerConfig,
  dnsServerIp: string,
  rawDomain: string,
): Promise<{ ok: boolean; latencyMs: number; output: string }> {
  const started = Date.now();
  const domain = rawDomain.replace(/\.$/, '');
  // The domain comes from Tailscale peer metadata and the resolver IP from config/AdGuard
  // discovery; both are interpolated into a remote shell, so validate before use.
  if (!isValidIpAddress(dnsServerIp) || !HOSTNAME_RE.test(domain)) {
    return { ok: false, latencyMs: 0, output: 'Skipped: invalid DNS server address or domain' };
  }
  const cmd = [
    `if command -v dig >/dev/null 2>&1; then dig +time=2 +tries=1 +short "${domain}" "@${dnsServerIp}" 2>&1;`,
    `elif command -v nslookup >/dev/null 2>&1; then nslookup "${domain}" "${dnsServerIp}" 2>&1;`,
    `else echo "__NO_DNS_TOOL__"; fi`,
  ].join(' ');
  try {
    const res = await execReadOnlyOnNode(server, cmd, 3800);
    const out = `${res.stdout}\n${res.stderr}`.trim();
    if (out.includes('__NO_DNS_TOOL__')) {
      return { ok: false, latencyMs: Date.now() - started, output: 'No dig/nslookup on node' };
    }
    const hasIp = /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(out) && !/timed out|SERVFAIL|REFUSED|connection refused/i.test(out);
    return {
      ok: hasIp && (res.exitCode === 0 || res.exitCode === null),
      latencyMs: Date.now() - started,
      output: out.split(/\r?\n/).slice(-4).join(' | '),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      output: err instanceof Error ? err.message : String(err),
    };
  }
}

async function checkDnsAndTailscale(
  config: HomelabConfig,
  overview: OverviewPayload,
  opt?: RunDiagnosticsOptions,
): Promise<DiagnosticCheckResult[]> {
  const checks: DiagnosticCheckResult[] = [];
  const adguard =
    overview.adguard ||
    (await collectAdGuardSnapshot(config, overview.containers, overview.hosts, overview.discoveredApps));

  // 1. Check Tailscale debug prefs (CorpDNS loop safety) on Linux servers
  const linuxServers = config.servers.filter(
    (s) => !isAndroidServer(s) && shouldRunServer(opt, s.id),
  );
  await Promise.all(
    linuxServers.map(async (srv) => {
      const checkedAt = new Date().toISOString();
      const started = Date.now();
      const runsDns =
        Boolean(adguard && adguard.serverId === srv.id) ||
        Boolean(overview.hosts[srv.id]?.healthChecks?.some((hc) => hc.id === 'adguard-dns'));
      try {
        const res = await execReadOnlyOnNode(
          srv,
          'tailscale debug prefs 2>/dev/null | grep -E \'"CorpDNS"|"AdvertiseRoutes"|"ControlURL"\' || true',
          3800,
        );
        const corpMatch = res.stdout.match(/"CorpDNS":\s*(true|false)/i);
        const latencyMs = Date.now() - started;
        if (!corpMatch) {
          checks.push({
            id: makeCheckId('dns-corpdns', srv.id),
            category: 'dns-tailscale',
            serverId: srv.id,
            title: `${srv.name}: Tailscale CorpDNS`,
            status: 'skipped',
            summary: 'Could not read tailscale debug prefs on node',
            command: 'tailscale debug prefs | grep CorpDNS',
            latencyMs,
            checkedAt,
          });
          return;
        }
        const corpDns = corpMatch[1].toLowerCase() === 'true';
        const status = corpDns && runsDns ? 'warn' : 'pass';
        checks.push({
          id: makeCheckId('dns-corpdns', srv.id),
          category: 'dns-tailscale',
          serverId: srv.id,
          title: `${srv.name}: Tailscale CorpDNS Flag`,
          status,
          summary: corpDns
            ? runsDns
              ? 'CorpDNS: true on DNS server — risk of Tailscale DNS forwarding loop'
              : 'CorpDNS: true (client DNS mode)'
            : 'CorpDNS: false (DNS loop safe)',
          detail: runsDns
            ? 'Nodes running AdGuard Home should keep CorpDNS: false (`tailscale up --accept-dns=false`).'
            : undefined,
          command: 'tailscale debug prefs | grep CorpDNS',
          output: res.stdout.trim(),
          remediation:
            status === 'warn'
              ? 'Run `sudo tailscale set --accept-dns=false` on the DNS server host.'
              : undefined,
          latencyMs,
          checkedAt,
        });
      } catch (err) {
        checks.push({
          id: makeCheckId('dns-corpdns', srv.id),
          category: 'dns-tailscale',
          serverId: srv.id,
          title: `${srv.name}: Tailscale CorpDNS`,
          status: 'warn',
          summary: `SSH/local check failed: ${err instanceof Error ? err.message : String(err)}`,
          checkedAt,
        });
      }
    }),
  );

  // 2. DNS Resolution Tests: MagicDNS (100.100.100.100), AdGuard Home, Public Failover (94.140.14.14)
  if (shouldRunServer(opt, adguard?.serverId || 'home-ts')) {
    const adguardHost =
      config.servers.find((s) => s.id === (adguard?.serverId || 'home-ts')) ||
      linuxServers[0];
    const adguardIp = adguardHost?.tailscaleIp || adguardHost?.lanIp;
    const matchedPeer = overview.tailscalePeers.find(
      (p) =>
        p.tailscaleIp === adguardHost?.tailscaleIp ||
        p.hostName.toLowerCase() === adguardHost?.hostname.toLowerCase(),
    );
    const magicDnsTarget =
      matchedPeer?.dnsName ||
      (config.tailscale?.tailnetName && adguardHost?.hostname
        ? `${adguardHost.hostname}.${config.tailscale.tailnetName}`
        : adguardHost?.hostname || 'localhost');
    const probeTargets = [
      { id: 'magicdns', title: 'Tailscale MagicDNS (100.100.100.100)', ip: '100.100.100.100', domain: magicDnsTarget },
      ...(adguardIp
        ? [{ id: 'adguard-dns', title: `AdGuard Home DNS (${adguardIp}:53)`, ip: adguardIp, domain: 'example.com' }]
        : []),
      { id: 'public-failover', title: 'Public Failover DNS (94.140.14.14)', ip: '94.140.14.14', domain: 'example.com' },
    ];

    const execNode = adguardHost && overview.hosts[adguardHost.id]?.online ? adguardHost : undefined;
    await Promise.all(
      probeTargets.map(async (target) => {
        const checkedAt = new Date().toISOString();
        const remote = execNode
          ? await runRemoteDnsProbe(execNode, target.ip === '100.100.100.100' ? '100.100.100.100' : target.ip, target.domain)
          : null;
        if (remote && !remote.output.includes('No dig/nslookup')) {
          checks.push({
            id: makeCheckId('dns-resolve', target.id),
            category: 'dns-tailscale',
            serverId: execNode?.id,
            title: target.title,
            status: remote.ok ? 'pass' : target.id === 'magicdns' ? 'warn' : 'fail',
            summary: remote.ok
              ? `Resolved via ${target.ip} in ${remote.latencyMs}ms`
              : `Resolution failed via ${target.ip}`,
            output: remote.output,
            latencyMs: remote.latencyMs,
            remediation:
              !remote.ok && target.id === 'adguard-dns'
                ? 'Verify AdGuard container port 53 UDP/TCP and firewall allow rules for tailscale0.'
                : undefined,
            checkedAt,
          });
          return;
        }
        const localRes = await resolveWithResolver(target.ip, target.domain);
        checks.push({
          id: makeCheckId('dns-resolve', target.id),
          category: 'dns-tailscale',
          title: target.title,
          status: localRes.ok ? 'pass' : target.id === 'magicdns' ? 'warn' : 'fail',
          summary: localRes.ok
            ? `Resolved via ${target.ip} in ${localRes.latencyMs}ms`
            : `Local resolver probe failed: ${localRes.detail}`,
          output: localRes.detail,
          latencyMs: localRes.latencyMs,
          checkedAt,
        });
      }),
    );
  }

  // 3. AdGuard ratelimit & filtering check
  if (adguard && shouldRunServer(opt, adguard.serverId)) {
    const checkedAt = new Date().toISOString();
    const rl = adguard.ratelimit;
    checks.push({
      id: makeCheckId('adguard-ratelimit', adguard.serverId),
      category: 'dns-tailscale',
      serverId: adguard.serverId,
      serviceId: adguard.appId,
      title: 'AdGuard Home Rate Limit & Protection',
      status:
        adguard.status === 'auth-needed'
          ? 'warn'
          : adguard.protectionEnabled === false
            ? 'fail'
            : typeof rl === 'number' && rl > 0
              ? 'warn'
              : adguard.status === 'ok'
                ? 'pass'
                : 'warn',
      summary:
        adguard.status === 'auth-needed'
          ? 'Configure ADGUARD_USERNAME / ADGUARD_PASSWORD to verify ratelimit setting'
          : adguard.protectionEnabled === false
            ? 'AdGuard DNS protection is currently paused/disabled'
            : typeof rl === 'number'
              ? rl === 0
                ? 'ratelimit: 0 (Docker NAT safe) · Protection active'
                : adguard.ratelimitWarning || `ratelimit=${rl}/s`
              : adguard.summary,
      remediation:
        typeof rl === 'number' && rl > 0
          ? 'Set `ratelimit: 0` in AdGuardHome.yaml (or DNS Settings -> Rate limit) so bridged Docker containers do not trigger rate limiting.'
          : undefined,
      checkedAt,
    });
  }

  return checks;
}

async function inspectDockerOomAndRestarts(
  server: ServerConfig,
): Promise<Array<{ name: string; restartCount: number; oomKilled: boolean; restarting: boolean }>> {
  if (server.docker.mode === 'none') return [];
  const docker = createDockerClient(server);
  if (docker) {
    try {
      const list = await docker.listContainers({ all: true });
      const results = await Promise.all(
        list.slice(0, 40).map(async (c) => {
          try {
            const detail = await docker.getContainer(c.Id).inspect();
            const rawName = (detail.Name || c.Names?.[0] || c.Id).replace(/^\//, '');
            return {
              name: rawName,
              restartCount: detail.RestartCount ?? 0,
              oomKilled: Boolean(detail.State?.OOMKilled),
              restarting: Boolean(detail.State?.Restarting),
            };
          } catch {
            return null;
          }
        }),
      );
      return results.filter((x): x is NonNullable<typeof x> => Boolean(x));
    } catch {
      // Fall through to SSH inspect when Docker TCP/socket unreachable
    }
  }
  if (server.ssh?.enabled) {
    try {
      const res = await execReadOnlyOnNode(
        server,
        `docker ps -aq | xargs -r docker inspect --format '{{.Name}}|{{.RestartCount}}|{{.State.OOMKilled}}|{{.State.Restarting}}' 2>/dev/null || true`,
        4500,
      );
      return res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [nameRaw, rc, oom, restarting] = line.split('|');
          return {
            name: (nameRaw || '').replace(/^\//, ''),
            restartCount: Number(rc) || 0,
            oomKilled: oom === 'true',
            restarting: restarting === 'true',
          };
        });
    } catch {
      return [];
    }
  }
  return [];
}

async function checkDockerAndNetwork(
  config: HomelabConfig,
  overview: OverviewPayload,
  opt?: RunDiagnosticsOptions,
): Promise<DiagnosticCheckResult[]> {
  const checks: DiagnosticCheckResult[] = [];
  const targetServers = config.servers.filter((s) => shouldRunServer(opt, s.id));

  // 1. Docker OOMKilled & restart loops
  await Promise.all(
    targetServers
      .filter((s) => s.docker.mode !== 'none')
      .map(async (srv) => {
        const checkedAt = new Date().toISOString();
        const started = Date.now();
        const inspected = await inspectDockerOomAndRestarts(srv);
        const latencyMs = Date.now() - started;
        if (inspected.length === 0) {
          checks.push({
            id: makeCheckId('docker-oom', srv.id),
            category: 'docker-network',
            serverId: srv.id,
            title: `${srv.name}: Container OOM & Restart Check`,
            status: 'skipped',
            summary: 'Docker inspect data unavailable on node',
            latencyMs,
            checkedAt,
          });
          return;
        }
        const oomContainers = inspected.filter((c) => c.oomKilled);
        const loopingContainers = inspected.filter((c) => c.restarting || c.restartCount >= 3);
        const status =
          oomContainers.length > 0 || inspected.some((c) => c.restarting)
            ? 'fail'
            : loopingContainers.length > 0
              ? 'warn'
              : 'pass';
        checks.push({
          id: makeCheckId('docker-oom', srv.id),
          category: 'docker-network',
          serverId: srv.id,
          title: `${srv.name}: OOMKilled & Restart Loops`,
          status,
          summary:
            status === 'pass'
              ? `${inspected.length} containers inspected · 0 OOMKilled · 0 restart loops`
              : [
                  oomContainers.length > 0 ? `OOMKilled: ${oomContainers.map((c) => c.name).join(', ')}` : '',
                  loopingContainers.length > 0
                    ? `Restarts: ${loopingContainers.map((c) => `${c.name}(${c.restartCount})`).join(', ')}`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · '),
          command: 'docker inspect --format OOMKilled,RestartCount',
          remediation:
            status !== 'pass'
              ? 'Inspect container logs (`docker logs --tail 100 <name>`) and raise mem_limit / fix crash cause.'
              : undefined,
          latencyMs,
          checkedAt,
        });
      }),
  );

  // 2. Disk pressure (>85%) across hosts
  for (const srv of targetServers) {
    const checkedAt = new Date().toISOString();
    const host = overview.hosts[srv.id];
    const disks = host?.disks || [];
    if (!host || disks.length === 0) {
      if (host?.diskPercent !== undefined) {
        const pct = host.diskPercent;
        checks.push({
          id: makeCheckId('disk-pressure', srv.id),
          category: 'docker-network',
          serverId: srv.id,
          title: `${srv.name}: Storage Capacity Guard`,
          status: pct >= 90 ? 'fail' : pct >= 85 ? 'warn' : 'pass',
          summary: `Primary storage at ${pct}% used`,
          checkedAt,
        });
      }
      continue;
    }
    const critical = disks.filter((d) => d.usedPercent >= 90);
    const high = disks.filter((d) => d.usedPercent >= 85 && d.usedPercent < 90);
    const worst = disks.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a), disks[0]);
    checks.push({
      id: makeCheckId('disk-pressure', srv.id),
      category: 'docker-network',
      serverId: srv.id,
      title: `${srv.name}: Disk Pressure (>85% Guard)`,
      status: critical.length > 0 ? 'fail' : high.length > 0 ? 'warn' : 'pass',
      summary:
        critical.length > 0
          ? `Critical disk usage: ${critical.map((d) => `${d.mountpoint} (${d.usedPercent}%)`).join(', ')}`
          : high.length > 0
            ? `High disk usage: ${high.map((d) => `${d.mountpoint} (${d.usedPercent}%)`).join(', ')}`
            : `All ${disks.length} mount(s) healthy · peak ${worst.mountpoint} at ${worst.usedPercent}%`,
      remediation:
        critical.length > 0 || high.length > 0
          ? 'Prune unused Docker images (`docker image prune -a`), old logs, or rotate media staging.'
          : undefined,
      checkedAt,
    });
  }

  // 3. Port binding conflicts
  for (const srv of targetServers) {
    if (srv.docker.mode === 'none') continue;
    const checkedAt = new Date().toISOString();
    const hostContainers = overview.containers.filter(
      (c) => c.serverId === srv.id && c.state === 'running',
    );
    const seenBindings = new Map<string, string[]>();
    for (const c of hostContainers) {
      for (const b of c.portBindings || []) {
        if (!b.publicPort) continue;
        const bindIp = b.ip && b.ip !== '::' ? b.ip : '0.0.0.0';
        const key = `${bindIp}:${b.publicPort}/${b.type}`;
        const list = seenBindings.get(key) || [];
        if (!list.includes(c.name)) list.push(c.name);
        seenBindings.set(key, list);
      }
    }
    const conflicts = [...seenBindings.entries()].filter(([, owners]) => owners.length > 1);
    checks.push({
      id: makeCheckId('port-conflicts', srv.id),
      category: 'docker-network',
      serverId: srv.id,
      title: `${srv.name}: Published Port Conflicts`,
      status: conflicts.length > 0 ? 'warn' : 'pass',
      summary:
        conflicts.length > 0
          ? `Overlap on ${conflicts.map(([k, o]) => `${k} (${o.join(' vs ')})`).join('; ')}`
          : `No conflicting published container ports (${hostContainers.length} running)`,
      checkedAt,
    });
  }

  return checks;
}

async function checkSyncthingAndEdge(
  config: HomelabConfig,
  overview: OverviewPayload,
  opt?: RunDiagnosticsOptions,
): Promise<DiagnosticCheckResult[]> {
  const checks: DiagnosticCheckResult[] = [];
  const checkedAt = new Date().toISOString();

  const st =
    overview.syncthing ||
    (await collectSyncthingSnapshot(
      config,
      overview.containers,
      overview.hosts,
      overview.discoveredApps,
    ));
  if (st && shouldRunServer(opt, st.serverId)) {
    const hasOutOfSync = st.outOfSyncItems > 0 || (st.overallCompletionPercent ?? 100) < 100;
    const status =
      st.status === 'offline'
        ? 'fail'
        : st.status === 'auth-needed' || hasOutOfSync
          ? 'warn'
          : st.status === 'degraded'
            ? 'warn'
            : 'pass';
    checks.push({
      id: makeCheckId('syncthing-sync', st.serverId),
      category: 'syncthing-edge',
      serverId: st.serverId,
      serviceId: st.appId,
      title: 'Syncthing Completion & Peer Sync',
      status,
      summary: st.summary,
      detail:
        st.folders.length > 0
          ? st.folders
              .map((f) => `${f.label}: ${f.completionPercent}% (${f.needItems ?? 0} pending)`)
              .join(' · ')
          : undefined,
      remediation:
        st.status === 'auth-needed'
          ? 'Set SYNCTHING_API_KEY in Settings -> Integrations & API Keys for folder completion telemetry.'
          : hasOutOfSync
            ? 'Inspect Syncthing device connectivity on port 22000 across Tailscale peers.'
            : undefined,
      checkedAt,
    });
  }

  for (const srv of config.servers.filter((s) => isAndroidServer(s) && shouldRunServer(opt, s.id))) {
    const host: HostTelemetry | undefined = overview.hosts[srv.id];
    if (!host) continue;
    const temp = host.android?.batteryTempC ?? host.temperatureC;
    const batt = host.batteryPercent;
    const stText = host.batteryStatus || 'Unknown';
    const thermalStatus =
      temp === undefined ? 'skipped' : temp >= 42 ? 'fail' : temp >= 38 ? 'warn' : 'pass';
    checks.push({
      id: makeCheckId('edge-thermal', srv.id),
      category: 'syncthing-edge',
      serverId: srv.id,
      title: `${srv.name}: Battery & Thermal Guard`,
      status:
        !host.online
          ? 'warn'
          : thermalStatus === 'fail' || (batt !== undefined && batt < 20 && stText === 'Discharging')
            ? 'fail'
            : thermalStatus === 'warn'
              ? 'warn'
              : 'pass',
      summary: [
        batt !== undefined ? `${batt}% (${stText})` : stText,
        temp !== undefined ? `${temp}°C` : undefined,
        host.android?.batteryVoltageMv ? `${host.android.batteryVoltageMv}mV` : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      remediation:
        thermalStatus === 'warn' || thermalStatus === 'fail'
          ? 'High always-plugged Android battery temperature; reduce ambient heat or enable charging limit.'
          : undefined,
      checkedAt,
    });

    const storageStats = host.android?.storage;
    if (storageStats || host.online) {
      checks.push({
        id: makeCheckId('edge-archive', srv.id),
        category: 'syncthing-edge',
        serverId: srv.id,
        title: `${srv.name}: Edge Storage & 30d Archive`,
        status:
          storageStats?.healthUrlReachable === false
            ? 'warn'
            : host.diskPercent !== undefined && host.diskPercent >= 85
              ? 'warn'
              : 'pass',
        summary: storageStats
          ? `${storageStats.stagedFilesCount ?? 0} staged (${storageStats.stagedSizeMb ?? 0} MB) · ${host.diskPercent ?? 0}% partition used`
          : `/data ${host.diskUsedGb ?? 0}/${host.diskTotalGb ?? 0} GB (${host.diskPercent ?? 0}%)`,
        detail: storageStats?.daysUntilCleanup !== undefined
          ? `Oldest cleanup in ${storageStats.daysUntilCleanup}d${storageStats.nextCleanupIn ? ` · Next check: ${storageStats.nextCleanupIn}` : ''}`
          : undefined,
        checkedAt,
      });
    }
  }

  return checks;
}

async function checkHostHealthAndRouting(
  config: HomelabConfig,
  overview: OverviewPayload,
  opt?: RunDiagnosticsOptions,
): Promise<DiagnosticCheckResult[]> {
  const checks: DiagnosticCheckResult[] = [];
  const checkedAt = new Date().toISOString();

  for (const srv of config.servers.filter((s) => shouldRunServer(opt, s.id))) {
    const host = overview.hosts[srv.id];
    const route = host?.connectionPath || (srv.ssh?.jumpHost ? `jump:${srv.ssh.jumpHost}` : 'direct');
    checks.push({
      id: makeCheckId('host-reachability', srv.id),
      category: 'host-health',
      serverId: srv.id,
      title: `${srv.name}: Telemetry & SSH Path`,
      status: host?.online ? 'pass' : 'fail',
      summary: host?.online
        ? `Online (${host.uptime}) · Route: ${route}`
        : host?.error || 'Host unreachable',
      detail: host?.lastSeen ? `Last seen: ${host.lastSeen}` : undefined,
      checkedAt,
    });

    for (const hc of host?.healthChecks || []) {
      checks.push({
        id: makeCheckId('host-hc', srv.id, hc.id),
        category: 'host-health',
        serverId: srv.id,
        title: `${srv.name}: ${hc.name}`,
        status: hc.status === 'healthy' ? 'pass' : hc.status === 'degraded' ? 'warn' : hc.status === 'unknown' ? 'skipped' : 'fail',
        summary: hc.summary,
        detail: hc.detail,
        checkedAt: hc.checkedAt || checkedAt,
      });
    }
  }

  // Also check local host binary readiness for local-linux audits when running directly on Linux
  if (
    process.platform === 'linux' &&
    shouldRunServer(opt, config.servers.find((s) => s.metricsMode === 'local-linux')?.id)
  ) {
    try {
      await execFileAsync('sh', ['-c', 'command -v ss >/dev/null 2>&1'], { timeout: 1000 });
    } catch {
      checks.push({
        id: 'host-local-ss',
        category: 'host-health',
        title: 'Local Container Listener Tooling (`ss`)',
        status: 'warn',
        summary: '`ss` (iproute2) missing on dashboard runtime; listener audit falls back cleanly',
        remediation: 'Rebuild container image with `apk add iproute2` in Dockerfile.',
        checkedAt,
      });
    }
  }

  return checks;
}

/**
 * Executes non-mutating, strict-timeout infrastructure diagnostics ("Doctor") across configured hosts and services.
 */
export async function runHomelabDiagnostics(
  config: HomelabConfig,
  overview: OverviewPayload,
  options?: RunDiagnosticsOptions,
): Promise<DiagnosticsReport> {
  const startedAt = new Date().toISOString();
  const batches = await Promise.all([
    shouldRunCategory(options, 'dns-tailscale')
      ? checkDnsAndTailscale(config, overview, options)
      : Promise.resolve([]),
    shouldRunCategory(options, 'docker-network')
      ? checkDockerAndNetwork(config, overview, options)
      : Promise.resolve([]),
    shouldRunCategory(options, 'syncthing-edge')
      ? checkSyncthingAndEdge(config, overview, options)
      : Promise.resolve([]),
    shouldRunCategory(options, 'host-health')
      ? checkHostHealthAndRouting(config, overview, options)
      : Promise.resolve([]),
  ]);

  const checks = batches.flat();
  const counts = {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    skipped: checks.filter((c) => c.status === 'skipped').length,
  };

  const report: DiagnosticsReport = {
    runId: `diag-${Date.now()}`,
    mode: 'live',
    readOnly: isReadOnlyMode(),
    startedAt,
    finishedAt: new Date().toISOString(),
    counts,
    checks,
  };
  latestDiagnosticsReport = report;
  return report;
}
