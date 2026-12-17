import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomelabConfig, TailmeshPeer } from '../shared/types.js';
import { hasScriptCapableScheme, toSafeHref } from '../shared/url.js';
import { validateAndNormalizeConfig } from '../server/schema.js';
import { probeHttpEndpoint } from '../server/httpProbe.js';
import {
  evaluateTailscalePolicy,
  ipInCidr,
  ipv4InCidr,
  parseTailscalePolicyHujson,
} from '../server/collectors/tailmesh/policyParser.js';
import { buildDemoTailmeshSnapshot } from '../server/collectors/tailmesh/demo.js';
import { buildStaticDemoTailmeshSnapshot, STATIC_DEMO_CONFIG } from '../client/src/utils/staticDemo.js';

const pingAllMock = vi.hoisted(() => vi.fn());
vi.mock('../server/collectors/tailmesh/collector.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/collectors/tailmesh/collector.js')>();
  return { ...actual, pingAllTailmeshPeers: pingAllMock };
});

function peer(overrides: Partial<TailmeshPeer> & Pick<TailmeshPeer, 'id'>): TailmeshPeer {
  return {
    hostName: overrides.id,
    dnsName: `${overrides.id}.example.ts.net`,
    tailscaleIp: '100.64.0.1',
    os: 'linux',
    connectionType: 'direct',
    tags: [],
    advertisedRoutes: [],
    approvedRoutes: [],
    online: true,
    zone: 'homeserver',
    ...overrides,
  };
}

describe('Configured link URL scheme policy', () => {
  it('only produces http(s) or same-origin hrefs', () => {
    expect(toSafeHref('https://grafana.example.com/d/1')).toBe('https://grafana.example.com/d/1');
    expect(toSafeHref('http://100.64.0.10:8096')).toBe('http://100.64.0.10:8096');
    expect(toSafeHref('/api/files/download?x=1')).toBe('/api/files/download?x=1');
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://x/y',
      'ftp://example.com',
      'not a url',
      '/\\evil.example.com',
      '',
      undefined,
    ]) {
      expect(toSafeHref(bad)).toBeUndefined();
    }
  });

  it('rejects script-capable schemes in configuration with a clear message', () => {
    const base = { nodes: [{ id: 'n1', name: 'node-1', host: '100.64.0.10' }] };
    expect(() =>
      validateAndNormalizeConfig(
        { ...base, apps: [{ id: 'a', name: 'A', serverId: 'n1', url: 'javascript:alert(document.cookie)' }] },
        'test.yaml',
        false,
      ),
    ).toThrow(/apps\.0\.url: must be an http\(s\) URL/);
    expect(() =>
      validateAndNormalizeConfig(
        { ...base, integrations: { dozzleUrl: 'data:text/html,hi' } },
        'test.yaml',
        false,
      ),
    ).toThrow(/integrations\.dozzleUrl/);
    expect(() =>
      validateAndNormalizeConfig(
        {
          nodes: [{ id: 'n1', name: 'node-1', host: '100.64.0.10', externalLinks: { consoleUrl: 'javascript:x' } }],
        },
        'test.yaml',
        false,
      ),
    ).toThrow(/consoleUrl/);

    const ok = validateAndNormalizeConfig(
      { ...base, apps: [{ id: 'a', name: 'A', serverId: 'n1', url: 'http://100.64.0.10:2283' }] },
      'test.yaml',
      false,
    );
    expect(ok.apps[0].url).toBe('http://100.64.0.10:2283');
    expect(hasScriptCapableScheme('https://x')).toBe(false);
  });

  it('refuses to probe non-HTTP schemes instead of letting fetch() read them', async () => {
    const res = await probeHttpEndpoint('data:text/plain,secret', { readBody: true });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('UNSUPPORTED_SCHEME');
    expect(res.bodyText).toBeUndefined();
    expect((await probeHttpEndpoint('::nope::')).errorCode).toBe('INVALID_URL');
  });
});

describe('Tailscale policy evaluation accuracy', () => {
  it('matches IPv4 and IPv6 CIDRs and rejects malformed or mixed-family input', () => {
    expect(ipInCidr('100.64.0.10', '100.64.0.0/10')).toBe(true);
    expect(ipInCidr('100.128.0.1', '100.64.0.0/10')).toBe(false);
    expect(ipInCidr('fd7a:115c:a1e0::abcd', 'fd7a:115c:a1e0::/48')).toBe(true);
    expect(ipInCidr('fd7a:115c:a1e1::1', 'fd7a:115c:a1e0::/48')).toBe(false);
    expect(ipInCidr('100.64.0.10', 'fd7a:115c:a1e0::/48')).toBe(false);
    expect(ipInCidr('100.64.0.10', '100.64.0.0/33')).toBe(false);
    expect(ipInCidr('100.64.0.10', '100.64.0.0')).toBe(false);
    expect(ipInCidr('not-an-ip', '10.0.0.0/8')).toBe(false);
    expect(ipv4InCidr('192.168.1.7', '192.168.1.0/24')).toBe(true);
  });

  it('grants access through IPv6 CIDR selectors (previously reported as denied)', () => {
    const policy = parseTailscalePolicyHujson(
      JSON.stringify({ acls: [{ action: 'accept', src: ['tag:a'], dst: ['fd7a:115c:a1e0::/48:443'] }] }),
    );
    const a = peer({ id: 'a', tags: ['tag:a'], tailscaleIp: '100.64.0.1' });
    const b = peer({ id: 'b', tailscaleIp: '100.64.0.2', tailscaleIps: ['100.64.0.2', 'fd7a:115c:a1e0::2'] });
    const { reachabilityMatrix } = evaluateTailscalePolicy(policy, 'local-file', [a, b], []);
    expect(reachabilityMatrix.cells[0][1].access).toBe('scoped');
    expect(reachabilityMatrix.cells[0][1].ports).toEqual(['443']);
  });

  it('does not resolve selectors through Object.prototype', () => {
    const policy = parseTailscalePolicyHujson(
      JSON.stringify({ acls: [{ action: 'accept', src: ['constructor', 'toString'], dst: ['__proto__:*', 'hasOwnProperty:22'] }] }),
    );
    const peers = [peer({ id: 'a' }), peer({ id: 'b', tailscaleIp: '100.64.0.2' })];
    const { reachabilityMatrix } = evaluateTailscalePolicy(policy, 'local-file', peers, []);
    expect(reachabilityMatrix.cells[0][1].access).toBe('denied');
  });

  it('reports posture-gated access as conditional instead of definite', () => {
    const policy = parseTailscalePolicyHujson(
      JSON.stringify({
        postures: { 'posture:stable': ["node:tsReleaseTrack == 'stable'"] },
        grants: [{ src: ['tag:edge'], dst: ['tag:home'], ip: ['tcp:22000'], srcPosture: ['posture:stable'] }],
        acls: [{ action: 'accept', src: ['tag:ops'], dst: ['tag:home:22'], srcPosture: ['posture:stable'] }],
      }),
    );
    expect(policy.rules.every((r) => r.srcPosture?.[0] === 'posture:stable')).toBe(true);
    const edge = peer({ id: 'edge', tags: ['tag:edge'] });
    const home = peer({ id: 'home', tags: ['tag:home'], tailscaleIp: '100.64.0.2' });
    const res = evaluateTailscalePolicy(policy, 'local-file', [edge, home], []);
    const cell = res.reachabilityMatrix.cells[0][1];
    expect(cell.access).toBe('scoped');
    expect(cell.conditional).toBe(true);
    expect(cell.conditions).toEqual(['Requires device posture posture:stable']);
    expect(res.policyEdges.find((e) => e.id === 'policy:edge->home')?.conditional).toBe(true);
  });

  it('stays definite when an unconditional rule also grants the path, but keeps the notes', () => {
    const policy = parseTailscalePolicyHujson(
      JSON.stringify({
        grants: [{ src: ['tag:edge'], dst: ['tag:home'], ip: ['tcp:22000'], srcPosture: ['posture:stable'] }],
        acls: [{ action: 'accept', src: ['tag:edge'], dst: ['tag:home:443'] }],
      }),
    );
    const edge = peer({ id: 'edge', tags: ['tag:edge'] });
    const home = peer({ id: 'home', tags: ['tag:home'], tailscaleIp: '100.64.0.2' });
    const cell = evaluateTailscalePolicy(policy, 'local-file', [edge, home], []).reachabilityMatrix.cells[0][1];
    expect(cell.conditional).toBeUndefined();
    expect(cell.conditions).toHaveLength(1);
  });

  it('applies defaultSrcPosture to rules without their own posture', () => {
    const policy = parseTailscalePolicyHujson(
      JSON.stringify({
        defaultSrcPosture: ['posture:baseline'],
        acls: [{ action: 'accept', src: ['tag:edge'], dst: ['tag:home:443'] }],
      }),
    );
    const edge = peer({ id: 'edge', tags: ['tag:edge'] });
    const home = peer({ id: 'home', tags: ['tag:home'], tailscaleIp: '100.64.0.2' });
    const cell = evaluateTailscalePolicy(policy, 'local-file', [edge, home], []).reachabilityMatrix.cells[0][1];
    expect(cell.conditional).toBe(true);
    expect(cell.conditions?.[0]).toMatch(/posture:baseline/);
  });

  it('marks access that relies on inferred autogroup:admin membership as conditional', () => {
    const policy = parseTailscalePolicyHujson(
      JSON.stringify({ acls: [{ action: 'accept', src: ['autogroup:admin'], dst: ['tag:home:22'] }] }),
    );
    const laptop = peer({ id: 'laptop', userLogin: 'someone@example.com' });
    const home = peer({ id: 'home', tags: ['tag:home'], tailscaleIp: '100.64.0.2' });
    const cell = evaluateTailscalePolicy(policy, 'local-file', [laptop, home], []).reachabilityMatrix.cells[0][1];
    expect(cell.access).toBe('scoped');
    expect(cell.conditional).toBe(true);
    expect(cell.conditions?.[0]).toMatch(/autogroup:admin/);
  });

  it('demonstrates a posture-conditional path in both demo fixtures', () => {
    const cfg = { servers: [], tailscale: {} } as unknown as HomelabConfig;
    const server = buildDemoTailmeshSnapshot(cfg);
    expect(server.reachabilityMatrix.cells.flat().some((c) => c.conditional && c.ports.includes('22000'))).toBe(true);
    const staticSnap = buildStaticDemoTailmeshSnapshot(STATIC_DEMO_CONFIG);
    expect(staticSnap.reachabilityMatrix.cells.flat().some((c) => c.conditional && c.ports.includes('22000'))).toBe(true);
    expect(staticSnap.edges.some((e) => e.kind === 'policy' && e.conditional)).toBe(true);
  });
});

describe('Tailmesh ping-all is single-flight', () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
    pingAllMock.mockReset();
  });

  it('joins concurrent requests onto one fleet-wide ping and allows a new run afterwards', async () => {
    const { registerTailmeshRoutes } = await import('../server/routes/tailmesh.js');
    let release!: (v: unknown) => void;
    pingAllMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const app = express();
    app.use(express.json());
    registerTailmeshRoutes(app, { servers: [] } as unknown as HomelabConfig, () => false);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    close = () => new Promise((r) => server.close(() => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const requests = Array.from({ length: 5 }, () => fetch(`${base}/api/tailmesh/ping-all`, { method: 'POST' }));
    await vi.waitFor(() => expect(pingAllMock).toHaveBeenCalledTimes(1));
    release({ results: [{ targetIp: '100.64.0.2', ok: true }] });
    const bodies = await Promise.all(requests.map(async (r) => (await r).json()));
    expect(pingAllMock).toHaveBeenCalledTimes(1);
    for (const b of bodies) expect(b.results[0].targetIp).toBe('100.64.0.2');

    pingAllMock.mockResolvedValueOnce({ results: [] });
    const again = await fetch(`${base}/api/tailmesh/ping-all`, { method: 'POST' });
    expect(again.status).toBe(200);
    expect(pingAllMock).toHaveBeenCalledTimes(2);
  });
});
