import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { utils as sshUtils } from 'ssh2';
import { describe, expect, it } from 'vitest';
import type { ServerConfig } from '../shared/types.js';
import { runFirewallCheck } from '../server/collectors/securityAudit/firewallCheck.js';
import { runListenersCheck } from '../server/collectors/securityAudit/listenersCheck.js';
import {
  evaluatePublicExposureProbe,
  PUBLIC_PROBE_LIMITATION,
} from '../server/collectors/securityAudit/publicExposureCheck.js';
import { runSecurityAudit } from '../server/collectors/securityAudit/runner.js';
import { runSshHardeningCheck } from '../server/collectors/securityAudit/sshHardeningCheck.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';

async function closedLocalPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as net.AddressInfo;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

function writeTempKey(dir: string): string {
  const keyPath = path.join(dir, 'id_ed25519');
  fs.writeFileSync(keyPath, sshUtils.generateKeyPairSync('ed25519').private, { mode: 0o600 });
  return keyPath;
}

describe('Security Audit failure isolation', () => {
  it('reports an unreachable host as unreachable instead of inferring firewall or SSH posture', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tht-audit-offline-'));
    const port = await closedLocalPort();
    const offline: ServerConfig = makeServerConfig({
      id: 'offline-node',
      name: 'offline-node',
      metricsMode: 'ssh-linux',
      ssh: { enabled: true, host: '127.0.0.1', port, username: 'ops', privateKeyPath: writeTempKey(tmpDir) },
    });
    const noTransport: ServerConfig = makeServerConfig({ id: 'no-transport', metricsMode: 'ssh-linux' });
    const config = makeHomelabConfig({
      servers: [offline, noTransport],
      securityAudit: {
        enabled: true,
        checks: { meshIsolation: false, publicExposure: false, externalProviders: false },
      },
    });

    try {
      await expect(runListenersCheck(offline)).rejects.toThrow();
      await expect(runFirewallCheck(offline, false)).rejects.toThrow();
      await expect(runSshHardeningCheck(offline)).rejects.toThrow();
      await expect(runFirewallCheck(noTransport, false)).rejects.toThrow(/No local Linux or SSH transport/);

      const result = await runSecurityAudit(config, { dataDir: tmpDir });
      for (const nodeId of ['offline-node', 'no-transport']) {
        const summary = result.nodeSummaries.find((n) => n.nodeId === nodeId);
        expect(summary?.reachable, nodeId).toBe(false);

        const nodeFindings = result.findings.filter((f) => f.nodeId === nodeId);
        const ids = nodeFindings.map((f) => f.id);
        expect(ids).toContain(`${nodeId}:listeners:error`);
        // Posture findings must not be fabricated from missing data.
        expect(ids.some((id) => /:firewall:|:ssh:/.test(id)), ids.join(',')).toBe(false);

        const err = nodeFindings.find((f) => f.id === `${nodeId}:listeners:error`)!;
        expect(err.title).toMatch(/could not reach/i);
        expect(err.summary).toMatch(/no posture is inferred/i);
      }
      // Independent checks still run for the unreachable hosts.
      expect(result.findings.some((f) => f.nodeId === 'offline-node' && f.category === 'docker')).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('states the probe origin on every public exposure finding', () => {
    const base = {
      serverId: 'edge',
      nodeLabel: 'edge',
      publicIp: '198.51.100.10',
      port: 22,
      checkedAt: '2026-01-01T00:00:00Z',
    };
    const outcomes = [
      { expectedState: 'closed' as const, outcome: { status: 'timeout' as const, detail: 'timed out' } },
      { expectedState: 'closed' as const, outcome: { status: 'connected' as const, latencyMs: 4, detail: 'connected' } },
      { expectedState: 'closed' as const, outcome: { status: 'error' as const, detail: 'EHOSTUNREACH' } },
      { expectedState: 'open' as const, outcome: { status: 'connected' as const, latencyMs: 4, detail: 'connected' } },
      { expectedState: 'open' as const, outcome: { status: 'refused' as const, detail: 'refused' } },
    ];
    const findings = outcomes.map((o) => evaluatePublicExposureProbe({ ...base, ...o }));
    expect(findings.map((f) => f.severity)).toEqual(['pass', 'crit', 'info', 'pass', 'warn']);
    for (const f of findings) {
      expect(f.evidence).toContain(PUBLIC_PROBE_LIMITATION);
      expect(`${f.title} ${f.summary}`).not.toMatch(/!|external probe/);
    }
  });
});
