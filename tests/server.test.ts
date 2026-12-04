import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AppConfig, OverviewPayload, SanitizedHomelabConfig, ServerConfig } from '../shared/types.js';
import { collectSingleAppInsight } from '../server/appInsights.js';
import { parseProbeOutput, parseTailscaleStatusJson } from '../server/collectors.js';
import { loadHomelabConfig, sanitizeConfig } from '../server/config.js';
import { DockerStreamDemuxer } from '../server/dockerDemux.js';
import { formatPosixMode, getParentPath, normalizeVirtualPath } from '../server/files.js';
import { findNewerSemverTag, parseImageRef } from '../server/imageUpdates.js';
import { createAppRuntime } from '../server/index.js';
import { getConfiguredSecretKeys, loadSecrets, saveSecrets } from '../server/secrets.js';
import { parseSshConfig } from '../server/sshClient.js';
import { attachWebSockets, CONTAINER_NAME_RE, verifyTerminalPin } from '../server/wsHandlers.js';

describe('Config & Sanitization', () => {
  it('loads example config cleanly and strips privateKeyPath when sanitizing', () => {
    const loaded = loadHomelabConfig(process.cwd());
    expect(loaded.config.servers.length).toBeGreaterThanOrEqual(3);

    const sanitized = sanitizeConfig(loaded.config, false, true);
    const json = JSON.stringify(sanitized);
    expect(json).not.toContain('privateKeyPath');
    expect(json).not.toContain('id_ed25519');
    expect(sanitized.demoMode).toBe(true);
  });

  it('loads homelab.example.yaml explicitly via HOMELAB_CONFIG', () => {
    const prev = process.env.HOMELAB_CONFIG;
    process.env.HOMELAB_CONFIG = path.resolve(process.cwd(), 'config/homelab.example.yaml');
    try {
      const loaded = loadHomelabConfig(process.cwd());
      expect(loaded.config.servers.map((s) => s.id)).toEqual([
        'cloud-node',
        'home-node',
        'edge-node',
      ]);
      expect(loaded.config.flows.length).toBeGreaterThanOrEqual(2);
    } finally {
      if (prev === undefined) delete process.env.HOMELAB_CONFIG;
      else process.env.HOMELAB_CONFIG = prev;
    }
  });
});

describe('OpenSSH Config Parser', () => {
  it('resolves HostName, User, Port, and IdentityFile from ssh config', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sethihomelab-ssh-'));
    const cfgFile = path.join(tmpDir, 'config');
    fs.writeFileSync(
      cfgFile,
      [
        'Host cloud-node',
        '  HostName 100.64.0.10',
        '  User ubuntu',
        '  IdentityFile ~/.ssh/id_cloud_key',
        '',
        'Host edge-node',
        '  HostName 100.64.0.30',
        '  User u0_a100',
        '  Port 8022',
        '  IdentityFile ~/.ssh/id_ed25519',
      ].join('\n'),
    );

    try {
      const cloud = parseSshConfig(['cloud-node'], [cfgFile]);
      expect(cloud.hostName).toBe('100.64.0.10');
      expect(cloud.user).toBe('ubuntu');
      expect(cloud.identityFiles[0]).toContain('id_cloud_key');

      const edge = parseSshConfig(['edge-node'], [cfgFile]);
      expect(edge.user).toBe('u0_a100');
      expect(edge.port).toBe(8022);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('DockerStreamDemuxer', () => {
  it('demultiplexes Docker 8-byte stdout/stderr frames across split chunks', () => {
    const demux = new DockerStreamDemuxer();
    const makeFrame = (streamType: number, text: string) => {
      const payload = Buffer.from(text, 'utf8');
      const header = Buffer.alloc(8);
      header[0] = streamType;
      header.writeUInt32BE(payload.length, 4);
      return Buffer.concat([header, payload]);
    };

    const combined = Buffer.concat([makeFrame(1, 'hello stdout\n'), makeFrame(2, 'warn stderr\n')]);
    const out = [...demux.push(combined.subarray(0, 10)), ...demux.push(combined.subarray(10))];
    expect(out).toEqual(['hello stdout\n', 'warn stderr\n']);
  });
});

describe('Host Probe Parser (Linux, Disks/SMART, NFS & Termux)', () => {
  it('parses Linux disks, NFS4 mounts, SMART status, and Termux battery status', () => {
    const server: ServerConfig = {
      id: 'cloud-node',
      name: 'cloud-arm',
      hostname: 'cloud-control',
      role: 'Cloud',
      mascot: 'cloud-chan',
      accent: 'sky',
      os: 'Ubuntu 22.04',
      arch: 'aarch64',
      tailscaleIp: '100.64.0.10',
      specs: { cores: 2, cpuModel: 'Neoverse-N1', memoryGb: 11 },
      docker: { mode: 'socket' },
      metricsMode: 'local-linux',
    };

    const sampleProbe = [
      '__UPTIME__',
      '31560.45 120000.00',
      '__LOAD__',
      '0.42 0.35 0.28 1/410 9921',
      '__STAT__',
      'cpu  1000 50 500 8450 0 0 0 0 0 0',
      '__MEM__',
      'MemTotal:        11534336 kB',
      'MemAvailable:     8534336 kB',
      '__DISK__',
      'Filesystem     Type  1024-blocks     Used Available Capacity Mounted on',
      '/dev/sda1      ext4    203423744 29360128 174063616      15% /',
      '100.64.0.20:/srv/storage nfs4 958398464 50331648 860000000 6% /mnt/shared-storage',
      '__SMART__',
      'SMART overall-health self-assessment test result: PASSED',
      '__TEMP__',
      '39800',
      '__BATT__',
      '{"percentage": 88, "status": "DISCHARGING"}',
    ].join('\n');

    const parsed = parseProbeOutput(server, sampleProbe, []);
    expect(parsed.online).toBe(true);
    expect(parsed.uptime).toBe('up 8h 46m');
    expect(parsed.disks?.length).toBe(2);
    expect(parsed.disks?.[0].smartStatus).toBe('PASSED');
    expect(parsed.disks?.[0].health).toBe('healthy');
    expect(parsed.disks?.[1].isNetworkMount).toBe(true);
    expect(parsed.batteryPercent).toBe(88);
    expect(parsed.temperatureC).toBe(39.8);
  });
});

describe('Inner App Insights Collector', () => {
  let mockApiServer: http.Server;
  let mockUrl: string;

  beforeAll(async () => {
    mockApiServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/server/statistics') {
        res.end(JSON.stringify({ photos: 1200, videos: 85, usage: 10 * 1024 ** 3 }));
        return;
      }
      if (req.url === '/api/status-page/heartbeat/homelab') {
        res.end(
          JSON.stringify({
            heartbeatList: {
              '1': [{ status: 1, ping: 12 }],
              '2': [{ status: 1, ping: 18 }],
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => mockApiServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockApiServer.address();
    mockUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockApiServer.close(() => resolve()));
  });

  it('fetches Immich photo/video/storage stats and Uptime Kuma monitor counts', async () => {
    const immichApp: AppConfig = {
      id: 'immich',
      name: 'Immich',
      description: 'Photos',
      category: 'photos',
      serverId: 'cloud-node',
      url: mockUrl,
      icon: 'camera',
      accent: 'rose',
      insightConfig: { type: 'immich', apiKey: 'test-key' },
    };
    const immichRes = await collectSingleAppInsight(immichApp, []);
    expect(immichRes.status).toBe('ok');
    expect(immichRes.metrics).toEqual([
      { label: 'Photos', value: '1,200' },
      { label: 'Videos', value: '85' },
      { label: 'Library', value: '10.0 GB' },
    ]);

    const kumaApp: AppConfig = {
      id: 'uptime-kuma',
      name: 'Uptime Kuma',
      description: 'Monitors',
      category: 'observability',
      serverId: 'cloud-node',
      url: mockUrl,
      icon: 'heart-pulse',
      accent: 'mint',
      insightConfig: { type: 'uptime-kuma', statusSlug: 'homelab' },
    };
    const kumaRes = await collectSingleAppInsight(kumaApp, []);
    expect(kumaRes.status).toBe('ok');
    expect(kumaRes.metrics).toEqual([
      { label: 'Monitors Up', value: '2/2' },
      { label: 'Avg Ping', value: '15ms' },
    ]);
  });
});

describe('Docker Image Update Checker', () => {
  it('parses Docker Hub, GHCR, and LSCR image references cleanly', () => {
    expect(parseImageRef('caddy:2-alpine')).toEqual({
      registry: 'registry-1.docker.io',
      repo: 'library/caddy',
      tag: '2-alpine',
    });
    expect(parseImageRef('amir20/dozzle:latest')).toEqual({
      registry: 'registry-1.docker.io',
      repo: 'amir20/dozzle',
      tag: 'latest',
    });
    expect(parseImageRef('ghcr.io/immich-app/immich-server:v3.4.2')).toEqual({
      registry: 'ghcr.io',
      repo: 'immich-app/immich-server',
      tag: 'v3.4.2',
    });
    expect(parseImageRef('lscr.io/linuxserver/jellyfin:latest')).toEqual({
      registry: 'lscr.io',
      repo: 'linuxserver/jellyfin',
      tag: 'latest',
    });
  });

  it('finds newer stable semver tags while ignoring prereleases', () => {
    expect(findNewerSemverTag('v3.4.2', ['v3.4.1', 'v3.4.2', 'v3.5.1', 'v3.6.0-rc1'])).toBe('v3.5.1');
    expect(findNewerSemverTag('35.0.3', ['35.0.2', '35.0.3'])).toBeUndefined();
  });
});

describe('Tailscale Status Parser & Secrets Store', () => {
  it('parses tailscale status --json Self and Peer entries', () => {
    const raw = JSON.stringify({
      Self: {
        HostName: 'workstation',
        DNSName: 'workstation.tailnet.ts.net.',
        TailscaleIPs: ['100.64.0.2'],
        OS: 'macOS',
        Online: true,
      },
      Peer: {
        nodekey1: {
          HostName: 'cloud-control',
          DNSName: 'cloud-control.tailnet.ts.net.',
          TailscaleIPs: ['100.64.0.10'],
          OS: 'linux',
          Online: true,
          CurAddr: '203.0.113.10:41641',
          TxBytes: 1000,
          RxBytes: 2000,
        },
      },
    });
    const peers = parseTailscaleStatusJson(raw);
    expect(peers.length).toBe(2);
    expect(peers[1].hostName).toBe('cloud-control');
    expect(peers[1].curAddr).toBe('203.0.113.10:41641');
  });

  it('saves and loads secrets safely without exposing raw values in configuredSecretKeys', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sethihomelab-sec-'));
    const prev = process.env.HOMELAB_SECRETS;
    process.env.HOMELAB_SECRETS = path.join(tmpDir, 'secrets.json');
    try {
      saveSecrets({ IMMICH_API_KEY: 'secret-immich-123' });
      const loaded = loadSecrets();
      expect(loaded.IMMICH_API_KEY).toBe('secret-immich-123');
      expect(getConfiguredSecretKeys()).toContain('IMMICH_API_KEY');
    } finally {
      if (prev === undefined) delete process.env.HOMELAB_SECRETS;
      else process.env.HOMELAB_SECRETS = prev;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Security Guards', () => {
  it('validates container names safely and rejects shell metacharacters', () => {
    expect(CONTAINER_NAME_RE.test('immich-server')).toBe(true);
    expect(CONTAINER_NAME_RE.test('portainer_agent')).toBe(true);
    expect(CONTAINER_NAME_RE.test('foo;rm -rf /')).toBe(false);
    expect(CONTAINER_NAME_RE.test('../etc/passwd')).toBe(false);
  });

  it('verifies terminal PIN when configured', () => {
    process.env.HOMELAB_TERMINAL_PIN = '2468';
    try {
      expect(verifyTerminalPin('2468')).toBe(true);
      expect(verifyTerminalPin('0000')).toBe(false);
      expect(verifyTerminalPin('')).toBe(false);
    } finally {
      delete process.env.HOMELAB_TERMINAL_PIN;
    }
  });

  it('normalizes virtual POSIX paths safely and formats permissions', () => {
    expect(normalizeVirtualPath('')).toBe('/');
    expect(normalizeVirtualPath('/etc/../var/log/')).toBe('/var/log');
    expect(normalizeVirtualPath('../../../../etc/hosts')).toBe('/etc/hosts');
    expect(getParentPath('/')).toBeNull();
    expect(getParentPath('/var/log')).toBe('/var');
    expect(formatPosixMode(0o040755)).toBe('drwxr-xr-x');
    expect(formatPosixMode(0o100644)).toBe('-rw-r--r--');
  });
});

describe('HTTP, SSE & WebSocket Integration (Demo Mode)', () => {
  let server: http.Server;
  let baseUrl: string;
  let wsBaseUrl: string;
  let stopTelemetry: () => void;

  let prevConfigEnv: string | undefined;

  beforeAll(async () => {
    prevConfigEnv = process.env.HOMELAB_CONFIG;
    process.env.HOMELAB_CONFIG = path.resolve(process.cwd(), 'config/homelab.example.yaml');
    process.env.HOMELAB_DEMO = 'true';
    const loaded = loadHomelabConfig(process.cwd());
    const runtime = createAppRuntime(loaded);
    stopTelemetry = () => runtime.telemetry.stop();

    server = http.createServer(runtime.app);
    attachWebSockets(server, runtime.config, runtime.telemetry);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    delete process.env.HOMELAB_DEMO;
    if (prevConfigEnv === undefined) delete process.env.HOMELAB_CONFIG;
    else process.env.HOMELAB_CONFIG = prevConfigEnv;
    stopTelemetry?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('serves /api/health, /api/config, /api/overview (with disks & appInsights), and /api/poll-interval', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);

    const cfgRes = await fetch(`${baseUrl}/api/config`);
    const cfg = (await cfgRes.json()) as SanitizedHomelabConfig;
    expect(cfg.servers.length).toBe(3);

    const ovRes = await fetch(`${baseUrl}/api/overview`);
    const ov = (await ovRes.json()) as OverviewPayload;
    expect(Object.keys(ov.hosts).length).toBe(3);
    expect(ov.hosts['cloud-node'].disks?.length).toBeGreaterThanOrEqual(1);
    expect(ov.appInsights.immich.metrics.length).toBeGreaterThan(0);

    const pollRes = await fetch(`${baseUrl}/api/poll-interval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intervalMs: 3000 }),
    });
    expect(pollRes.status).toBe(200);

    const updRes = await fetch(`${baseUrl}/api/updates/check`, { method: 'POST' });
    expect(updRes.status).toBe(200);
    const updOv = (await updRes.json()) as OverviewPayload;
    expect(updOv.containers.some((c) => c.imageUpdate?.status === 'update-available')).toBe(true);
  });

  it('serves /api/logs and rejects unsafe container names', async () => {
    const okRes = await fetch(`${baseUrl}/api/logs/cloud-node/immich-server`);
    expect(okRes.status).toBe(200);
    const badRes = await fetch(`${baseUrl}/api/logs/cloud-node/${encodeURIComponent('bad;id')}`);
    expect(badRes.status).toBe(400);
  });

  it('streams live demo container logs over WebSocket /ws/logs', async () => {
    const lines: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server&tail=50`);
      const timeout = setTimeout(() => {
        ws.close();
        reject(new Error('Timed out waiting for /ws/logs'));
      }, 4000);

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; line?: string };
        if (msg.type === 'line' && msg.line) {
          lines.push(msg.line);
          if (lines.length >= 2) {
            clearTimeout(timeout);
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });
    expect(lines.length).toBeGreaterThanOrEqual(2);
  });

  it('runs interactive demo shell over WebSocket /ws/ssh and enforces PIN if set', async () => {
    let output = '';
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/ssh?serverId=cloud-node&cols=80&rows=24`);
      const timeout = setTimeout(() => {
        ws.close();
        reject(new Error('Timed out waiting for /ws/ssh'));
      }, 4000);

      let sentCmd = false;
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; data?: string };
        if (msg.type === 'data' && msg.data) {
          output += msg.data;
          if (!sentCmd && output.includes('Type')) {
            sentCmd = true;
            ws.send(JSON.stringify({ type: 'input', data: 'uname -a\r' }));
          }
          if (output.includes('cloud-control')) {
            clearTimeout(timeout);
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });
    expect(output).toContain('cloud-control');

    process.env.HOMELAB_TERMINAL_PIN = '9999';
    try {
      const closeCode = await new Promise<number>((resolve) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws/ssh?serverId=cloud-node&pin=1111`);
        ws.on('close', (code) => resolve(code));
      });
      expect(closeCode).toBe(1008);
    } finally {
      delete process.env.HOMELAB_TERMINAL_PIN;
    }
  });

  it('browses, reads, downloads files across all 3 servers and enforces PIN when set', async () => {
    for (const serverId of ['cloud-node', 'home-node', 'edge-node']) {
      // Default path starts at SSH login home (~)
      const startRes = await fetch(`${baseUrl}/api/files/list?serverId=${serverId}`);
      expect(startRes.status).toBe(200);
      const startJson = (await startRes.json()) as {
        path: string;
        homePath?: string;
        entries: Array<{ name: string; path: string }>;
      };
      expect(startJson.homePath).toBeTruthy();
      expect(startJson.path).toBe(startJson.homePath);

      const listRes = await fetch(`${baseUrl}/api/files/list?serverId=${serverId}&path=/`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        path: string;
        homePath?: string;
        entries: Array<{ name: string; path: string }>;
      };
      expect(listJson.path).toBe('/');
      expect(listJson.entries.some((e) => e.name === 'etc')).toBe(true);
    }

    const readRes = await fetch(`${baseUrl}/api/files/read?serverId=cloud-node&path=/etc/hosts`);
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as { content?: string; isBinary: boolean };
    expect(readJson.isBinary).toBe(false);
    expect(readJson.content).toContain('100.64.0.10');

    const dlRes = await fetch(`${baseUrl}/api/files/download?serverId=edge-node&path=/etc/os-release`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toContain('os-release');
    expect(await dlRes.text()).toContain('Android');

    process.env.HOMELAB_TERMINAL_PIN = '5678';
    try {
      const denied = await fetch(`${baseUrl}/api/files/list?serverId=cloud-node&path=/`);
      expect(denied.status).toBe(401);

      const allowed = await fetch(`${baseUrl}/api/files/list?serverId=cloud-node&path=/`, {
        headers: { 'x-terminal-pin': '5678' },
      });
      expect(allowed.status).toBe(200);
    } finally {
      delete process.env.HOMELAB_TERMINAL_PIN;
    }
  });
});
