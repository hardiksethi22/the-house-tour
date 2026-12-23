import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import bcrypt from 'bcryptjs';
import { buildAutoDiscoveredApps } from '../shared/autoApps.js';
import type {
  AppConfig,
  ContainerInfo,
  OverviewPayload,
  SanitizedHomelabConfig,
  ServerConfig,
} from '../shared/types.js';
import {
  collectAdGuardSnapshot,
  collectSingleAppInsight,
  collectSyncthingSnapshot,
} from '../server/appInsights.js';
import {
  hashPasswordScrypt,
  SESSION_COOKIE_NAME,
  verifyPasswordHash,
} from '../server/auth.js';
import {
  buildFastProbeScript,
  parseAndroidEdgeHealth,
  parseLinuxHostHealth,
  parseLinuxHostHealthReport,
  parseProbeOutput,
  parseTailscaleStatusJson,
  probeAppHealth,
  reconcileServiceHealth,
} from '../server/collectors.js';
import { evaluateListeners } from '../server/collectors/securityAudit/listenersCheck.js';
import { loadHomelabConfig, sanitizeConfig } from '../server/config.js';
import { DockerStreamDemuxer } from '../server/dockerDemux.js';
import {
  canonicalizeLocalDiskPath,
  formatPosixMode,
  getParentPath,
  isSensitiveFilename,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  normalizeVirtualPath,
  readLocalFile,
  uploadLocalFile,
  validateUploadFilename,
  withFsTimeout,
} from '../server/files.js';
import { findNewerSemverTag, normalizeWudContainerUpdate, parseImageRef } from '../server/imageUpdates.js';
import { createAppRuntime } from '../server/index.js';
import { validateAndNormalizeConfig } from '../server/schema.js';
import { ALLOWED_SECRET_KEYS, getConfiguredSecretKeys, loadSecrets, saveSecrets } from '../server/secrets.js';
import { controlDockerStack, resolveComposeConfigFiles } from '../server/stackControl.js';
import { parseSshConfig } from '../server/sshClient.js';
import { attachWebSockets, CONTAINER_NAME_RE, verifyTerminalPin } from '../server/wsHandlers.js';
import { formatImageUpdateLabel, formatMemoryMb } from '../client/src/utils/format.js';
import { buildPrivacyRedactor, classifySyntheticIp } from '../client/src/utils/privacy.js';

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

  it('includes envSecretKeys in sanitizeConfig() for process.env keys while excluding file-only secrets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-env-keys-'));
    const prevSecrets = process.env.HOMELAB_SECRETS;
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of ALLOWED_SECRET_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    process.env.HOMELAB_SECRETS = path.join(tmpDir, 'secrets.json');
    process.env.TAILSCALE_API_KEY = 'env-ts-token';
    process.env.JELLYFIN_API_KEY = '   ';

    try {
      saveSecrets({
        IMMICH_API_KEY: 'file-only-immich-key',
        BESZEL_EMAIL: 'file-only@lab.local',
      });

      const loaded = loadHomelabConfig(process.cwd());
      const sanitized = sanitizeConfig(loaded.config, false, false);

      expect(sanitized.envSecretKeys).toEqual(['TAILSCALE_API_KEY']);
      expect(sanitized.envSecretKeys).not.toContain('IMMICH_API_KEY');
      expect(sanitized.envSecretKeys).not.toContain('BESZEL_EMAIL');
      expect(sanitized.envSecretKeys).not.toContain('JELLYFIN_API_KEY');
      expect(sanitized.configuredSecretKeys).toEqual(
        expect.arrayContaining(['IMMICH_API_KEY', 'BESZEL_EMAIL', 'TAILSCALE_API_KEY']),
      );
    } finally {
      for (const key of ALLOWED_SECRET_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      if (prevSecrets === undefined) delete process.env.HOMELAB_SECRETS;
      else process.env.HOMELAB_SECRETS = prevSecrets;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('OpenSSH Config Parser', () => {
  it('resolves HostName, User, Port, and IdentityFile from ssh config', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-ssh-'));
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

    // Android non-root Termux fallback where /proc/uptime and /proc/stat are restricted,
    // Toybox df lacks `-T`, `/data/user/0` + `/storage/emulated` share backing storage,
    // CPU comes from `top -n 1 -b` (%cpu/%idle), and battery comes from OPLUS `dumpsys battery`
    const termuxProbe = [
      '__UPTIME__',
      ' 10:42:00 up 12 min,  load average: 8.93, 8.87, 5.89',
      '__LOAD__',
      '',
      '__STAT__',
      '800%cpu   8%user   0%nice   4%sys 788%idle   0%iow   0%irq   0%sirq   0%host',
      '__MEM__',
      'MemTotal:        7340032 kB',
      'MemAvailable:    3670016 kB',
      'SwapTotal:       4194300 kB',
      'SwapFree:        2754244 kB',
      '__DISK__',
      '/dev/block/dm-30     597536   597536         0 100% /',
      '/dev/block/dm-43     817884   817884         0 100% /my_bigball',
      '/dev/block/dm-45  105658828 20288708  85239048  20% /data/user/0',
      '/dev/fuse         105658828 20288708  85239048  20% /storage/emulated',
      '__BATT__',
      'Current OPLUS Battery Service state:\n  PlugType: 2\n  PhoneTemp: 300\nCurrent Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 2\n  level: 84\n  temperature: 309',
    ].join('\n');
    const termuxParsed = parseProbeOutput(
      { ...server, metricsMode: 'ssh-termux', specs: { cores: 8, cpuModel: 'ARM', memoryGb: 7 } },
      termuxProbe,
      [],
    );
    expect(termuxParsed.uptime).toBe('up 12 min');
    expect(termuxParsed.loadAvg).toEqual([8.93, 8.87, 5.89]);
    expect(termuxParsed.cpuPercent).toBe(1.5);
    expect(termuxParsed.swapTotalGb).toBe(4);
    expect(termuxParsed.swapUsedGb).toBe(1.37);
    expect(termuxParsed.disks?.length).toBe(1);
    expect(termuxParsed.disks?.[0].mountpoint).toBe('/data');
    expect(termuxParsed.disks?.[0].usedPercent).toBe(19);
    expect(termuxParsed.diskPercent).toBe(19);
    expect(termuxParsed.batteryPercent).toBe(84);
    expect(termuxParsed.batteryStatus).toBe('Charging');
    expect(termuxParsed.temperatureC).toBe(30.9);
  });

  it('builds fast Linux probe scripts without su or dumpsys calls', () => {
    const localLinux = buildFastProbeScript('local-linux');
    const sshLinux = buildFastProbeScript('ssh-linux');
    expect(localLinux).toBe(sshLinux);
    expect(localLinux).not.toContain('dumpsys');
    expect(localLinux).not.toContain('su -c');
    expect(localLinux).not.toContain('termux-battery-status');

    const termux = buildFastProbeScript('ssh-termux');
    expect(termux).toContain('termux-battery-status');
    expect(termux).toContain('dumpsys battery');
    expect(termux).toContain('</dev/null');
    expect(termux).not.toMatch(/timeout 2 su .* \|\| su /);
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
      if (req.url === '/api/containers') {
        const expectedAuth = `Basic ${Buffer.from('wud-admin:wud-pass').toString('base64')}`;
        if (req.headers.authorization !== expectedAuth) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.end(JSON.stringify([{ updateAvailable: true }, { updateAvailable: false }]));
        return;
      }
      if (req.url === '/api/collections/users/auth-with-password') {
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { identity?: string; password?: string };
          if (parsed.identity === 'admin@lab.local' && parsed.password === 'beszel-pass') {
            res.end(JSON.stringify({ token: 'pb-token-123' }));
          } else {
            res.statusCode = 400;
            res.end(JSON.stringify({ message: 'Failed to authenticate.' }));
          }
        });
        return;
      }
      if (req.url === '/api/collections/systems/records') {
        if (req.headers.authorization !== 'pb-token-123') {
          res.statusCode = 403;
          res.end(JSON.stringify({ code: 403 }));
          return;
        }
        res.end(JSON.stringify({ totalItems: 2, items: [{ status: 'up' }, { status: 'up' }] }));
        return;
      }
      if (req.url === '/api/v2/auth/login') {
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          const params = new URLSearchParams(body);
          res.setHeader('Content-Type', 'text/plain');
          if (params.get('username') === 'qbit-admin' && params.get('password') === 'qbit-pass') {
            res.setHeader('Set-Cookie', 'SID=qbit-sid-1; HttpOnly; Path=/');
            res.end('Ok.');
          } else {
            res.end('Fails.');
          }
        });
        return;
      }
      if (req.url === '/api/v2/transfer/info') {
        if (req.headers.cookie !== 'SID=qbit-sid-1') {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        res.end(JSON.stringify({ dl_info_speed: 2 * 1024 * 1024, up_info_speed: 1024 * 1024 }));
        return;
      }
      if (req.url === '/api/v3/movie' || req.url === '/api/v3/queue') {
        if (req.headers['x-api-key'] !== 'radarr-secret') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.end(
          req.url === '/api/v3/movie'
            ? JSON.stringify([{ hasFile: true, sizeOnDisk: 2 * 1024 ** 3 }])
            : JSON.stringify({ totalRecords: 1 }),
        );
        return;
      }
      if (req.url === '/System/Info/Public') {
        res.end(JSON.stringify({ ServerName: 'media-box', Version: '12.4.0' }));
        return;
      }
      if (req.url === '/Items/Counts' || req.url === '/Sessions') {
        if (req.headers.authorization !== 'MediaBrowser Token="jellyfin-secret"') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.end(
          req.url === '/Items/Counts'
            ? JSON.stringify({ MovieCount: 42, SeriesCount: 7, EpisodeCount: 120 })
            : JSON.stringify([{ Id: 'idle' }, { Id: 'playing', NowPlayingItem: { Name: 'Demo' } }]),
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

  it('resolves Beszel, WUD, qBittorrent, and *arr secrets uniformly from HOMELAB_SECRETS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-insights-sec-'));
    const prevSecrets = process.env.HOMELAB_SECRETS;
    const secretEnvKeys = [...ALLOWED_SECRET_KEYS];
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of secretEnvKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.HOMELAB_SECRETS = path.join(tmpDir, 'secrets.json');

    const wudApp: AppConfig = {
      id: 'wud',
      name: 'WUD',
      description: 'Update tracker',
      category: 'observability',
      serverId: 'cloud-node',
      url: mockUrl,
      icon: 'arrow-up-circle',
      accent: 'lavender',
      insightConfig: { type: 'wud' },
    };
    const beszelApp: AppConfig = {
      id: 'beszel',
      name: 'Beszel',
      description: 'Metrics hub',
      category: 'observability',
      serverId: 'cloud-node',
      url: mockUrl,
      icon: 'activity',
      accent: 'sky',
      insightConfig: { type: 'beszel' },
    };
    const qbitApp: AppConfig = {
      id: 'qbittorrent',
      name: 'qBittorrent',
      description: 'Downloads',
      category: 'media',
      serverId: 'home-node',
      url: mockUrl,
      icon: 'download',
      accent: 'mint',
      insightConfig: { type: 'qbittorrent' },
    };
    const radarrApp: AppConfig = {
      id: 'radarr',
      name: 'Radarr',
      description: 'Movies',
      category: 'media',
      serverId: 'home-node',
      url: mockUrl,
      icon: 'film',
      accent: 'amber',
      insightConfig: { type: 'radarr', apiKeyEnv: 'RADARR_API_KEY' },
    };

    try {
      const wudMissing = await collectSingleAppInsight(wudApp, []);
      expect(wudMissing.status).toBe('auth-needed');
      expect(wudMissing.summary).toContain('WUD_USERNAME/PASSWORD');

      const beszelMissing = await collectSingleAppInsight(beszelApp, []);
      expect(beszelMissing.status).toBe('auth-needed');
      expect(beszelMissing.summary).toContain('BESZEL_EMAIL/PASSWORD');

      const qbitMissing = await collectSingleAppInsight(qbitApp, []);
      expect(qbitMissing.status).toBe('auth-needed');
      expect(qbitMissing.summary).toContain('QBIT_USERNAME/PASSWORD');

      const radarrMissing = await collectSingleAppInsight(radarrApp, []);
      expect(radarrMissing.status).toBe('auth-needed');
      expect(radarrMissing.summary).toContain('RADARR_API_KEY');

      saveSecrets({
        WUD_USERNAME: 'wud-admin',
        WUD_PASSWORD: 'wud-pass',
        BESZEL_EMAIL: 'admin@lab.local',
        BESZEL_PASSWORD: 'beszel-pass',
        QBIT_USERNAME: 'qbit-admin',
        QBIT_PASSWORD: 'qbit-pass',
        RADARR_API_KEY: 'radarr-secret',
      });

      const wudOk = await collectSingleAppInsight(wudApp, []);
      expect(wudOk.status).toBe('ok');
      expect(wudOk.summary).toBe('2 watched · 1 updates available');

      const beszelOk = await collectSingleAppInsight(beszelApp, []);
      expect(beszelOk.status).toBe('ok');
      expect(beszelOk.summary).toBe('2/2 nodes reporting to hub');

      const qbitOk = await collectSingleAppInsight(qbitApp, []);
      expect(qbitOk.status).toBe('ok');
      expect(qbitOk.summary).toBe('↓ 2.0 MB/s · ↑ 1.0 MB/s');

      const radarrOk = await collectSingleAppInsight(radarrApp, []);
      expect(radarrOk.status).toBe('ok');
      expect(radarrOk.summary).toContain('1/1 movies');

      const jellyfinApp: AppConfig = {
        id: 'jellyfin',
        name: 'Jellyfin',
        description: 'Media',
        category: 'media',
        serverId: 'home-node',
        url: mockUrl,
        icon: 'tv',
        accent: 'lavender',
        insightConfig: { type: 'jellyfin', apiKeyEnv: 'JELLYFIN_API_KEY' },
      };
      saveSecrets({ JELLYFIN_API_KEY: 'jellyfin-secret' });
      const jellyfinOk = await collectSingleAppInsight(jellyfinApp, []);
      expect(jellyfinOk.status).toBe('ok');
      expect(jellyfinOk.summary).toBe('42 movies · 7 series');
      expect(jellyfinOk.metrics).toEqual([
        { label: 'Movies', value: '42' },
        { label: 'Series', value: '7' },
        { label: 'Streams', value: '1' },
      ]);

      saveSecrets({
        WUD_PASSWORD: 'wrong',
        BESZEL_PASSWORD: 'wrong',
        QBIT_PASSWORD: 'wrong',
      });

      expect((await collectSingleAppInsight(wudApp, [])).status).toBe('degraded');
      expect((await collectSingleAppInsight(beszelApp, [])).status).toBe('degraded');
      expect((await collectSingleAppInsight(qbitApp, [])).status).toBe('degraded');
    } finally {
      for (const key of secretEnvKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      if (prevSecrets === undefined) delete process.env.HOMELAB_SECRETS;
      else process.env.HOMELAB_SECRETS = prevSecrets;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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

  it('normalizes WUD digest updates without putting sha256 strings into tags and formats labels cleanly', () => {
    const digestUpd = normalizeWudContainerUpdate({
      name: 'the-house-tour',
      updateAvailable: true,
      image: {
        tag: { value: 'latest' },
        digest: { value: 'sha256:4d7b4da07b85e61830788dc14b717761c5439c862cb8643c7969f6a3e114c0c4' },
      },
      result: {
        tag: 'latest',
        digest: 'sha256:11b395438db3b820af6c0cb49fade453417e6d54fe877bcb59320dc87b248ec0',
      },
      updateKind: {
        kind: 'digest',
        localValue: 'sha256:4d7b4da07b85e61830788dc14b717761c5439c862cb8643c7969f6a3e114c0c4',
        remoteValue: 'sha256:11b395438db3b820af6c0cb49fade453417e6d54fe877bcb59320dc87b248ec0',
      },
    });
    expect(digestUpd.currentTag).toBe('latest');
    expect(digestUpd.latestTag).toBe('latest');
    expect(digestUpd.localDigest).toContain('4d7b4da');
    expect(digestUpd.remoteDigest).toContain('11b3954');
    expect(formatImageUpdateLabel(digestUpd, 'new digest')).toBe('new digest');
    expect(formatImageUpdateLabel(digestUpd, 'tag')).toBe('new :latest');

    const tagUpd = normalizeWudContainerUpdate({
      name: 'n8n',
      updateAvailable: true,
      image: { tag: { value: '3.3.0' } },
      result: { tag: '3.5.2' },
      updateKind: { kind: 'tag', localValue: '3.3.0', remoteValue: '3.5.2' },
    });
    expect(tagUpd.currentTag).toBe('3.3.0');
    expect(tagUpd.latestTag).toBe('3.5.2');
    expect(formatImageUpdateLabel(tagUpd, 'new digest')).toBe('3.3.0 → 3.5.2');

    expect(
      formatImageUpdateLabel({
        currentTag: 'sha256:74c768ebc15c78f16f5b7b0d3fcab2176659a5ef0e387b47bc678c8d146a3c04',
        latestTag: 'sha256:768db769a5726161603cefd84234b2cf699185c325ddfd61b6ba7fce00b5b067',
      }),
    ).toBe('new digest');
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
    expect(peers[0].isSelf).toBe(true);
    expect(peers[1].hostName).toBe('cloud-control');
    expect(peers[1].isSelf).toBeUndefined();
    expect(peers[1].curAddr).toBe('203.0.113.10:41641');
  });

  it('saves and loads secrets safely without exposing raw values in configuredSecretKeys', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-sec-'));
    const prev = process.env.HOMELAB_SECRETS;
    process.env.HOMELAB_SECRETS = path.join(tmpDir, 'secrets.json');
    try {
      saveSecrets({
        IMMICH_API_KEY: 'secret-immich-123',
        BESZEL_EMAIL: 'ops@lab.local',
        WUD_USERNAME: 'wud-user',
        WUD_PASSWORD: 'wud-password',
      });
      const loaded = loadSecrets();
      expect(loaded.IMMICH_API_KEY).toBe('secret-immich-123');
      expect(loaded.WUD_USERNAME).toBe('wud-user');
      expect(getConfiguredSecretKeys()).toEqual(
        expect.arrayContaining(['IMMICH_API_KEY', 'BESZEL_EMAIL', 'WUD_USERNAME', 'WUD_PASSWORD']),
      );
      expect(ALLOWED_SECRET_KEYS).toContain('WUD_PASSWORD');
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

    const blockedDemoEnv = await fetch(
      `${baseUrl}/api/files/read?serverId=cloud-node&path=/home/ops/.env`,
    );
    expect(blockedDemoEnv.status).toBe(403);

    process.env.ALLOW_SENSITIVE_FILE_READ = 'true';
    try {
      const demoEnvRead = await fetch(
        `${baseUrl}/api/files/read?serverId=cloud-node&path=/home/ops/.env`,
      );
      expect(demoEnvRead.status).toBe(200);
      const demoEnvJson = (await demoEnvRead.json()) as { isSensitive?: boolean; name: string };
      expect(demoEnvJson.name).toBe('.env');
      expect(demoEnvJson.isSensitive).toBe(true);
    } finally {
      delete process.env.ALLOW_SENSITIVE_FILE_READ;
    }
  });
});

describe('Four-State Service Health & Canonical Config Schema', () => {
  const baseApp: AppConfig = {
    id: 'beszel',
    name: 'Beszel',
    description: 'Hub metrics',
    category: 'observability',
    serverId: 'cloud-node',
    url: 'http://100.64.0.10:8090',
    icon: 'activity',
    accent: 'mint',
    insightConfig: { type: 'beszel' },
  };

  it('reconciles healthy, degraded, unreachable, and offline states accurately', () => {
    const healthy = reconcileServiceHealth(
      baseApp,
      {
        appId: 'beszel',
        state: 'healthy',
        reachable: true,
        statusCode: 200,
        latencyMs: 12,
        checkedAt: '2026-01-01T00:00:00Z',
      },
      {
        appId: 'beszel',
        status: 'ok',
        summary: '3 nodes online',
        metrics: [],
        updatedAt: '2026-01-01T00:00:00Z',
      },
      true,
    );
    expect(healthy.state).toBe('healthy');
    expect(healthy.reason).toBe('HTTP 200');

    const basic = reconcileServiceHealth(
      baseApp,
      {
        appId: 'beszel',
        state: 'healthy',
        reachable: true,
        statusCode: 200,
        latencyMs: 18,
        checkedAt: '2026-01-01T00:00:00Z',
      },
      {
        appId: 'beszel',
        status: 'auth-needed',
        summary: 'Set BESZEL_EMAIL/PASSWORD for hub metrics',
        metrics: [],
        updatedAt: '2026-01-01T00:00:00Z',
      },
      true,
    );
    expect(basic.state).toBe('basic');
    expect(basic.reason).toContain('BESZEL_EMAIL');

    const degraded = reconcileServiceHealth(
      baseApp,
      {
        appId: 'beszel',
        state: 'healthy',
        reachable: true,
        statusCode: 200,
        latencyMs: 18,
        checkedAt: '2026-01-01T00:00:00Z',
      },
      {
        appId: 'beszel',
        status: 'degraded',
        summary: 'Awaiting telemetry (HTTP 401)',
        metrics: [],
        updatedAt: '2026-01-01T00:00:00Z',
      },
      true,
    );
    expect(degraded.state).toBe('degraded');
    expect(degraded.reason).toContain('HTTP 401');

    const unreachable = reconcileServiceHealth(
      baseApp,
      {
        appId: 'beszel',
        state: 'unreachable',
        reachable: false,
        statusCode: 502,
        latencyMs: 42,
        reason: 'HTTP 502',
        checkedAt: '2026-01-01T00:00:00Z',
      },
      undefined,
      true,
    );
    expect(unreachable.state).toBe('unreachable');
    expect(unreachable.reason).toBe('HTTP 502');

    const offline = reconcileServiceHealth(
      baseApp,
      {
        appId: 'beszel',
        state: 'offline',
        reachable: false,
        latencyMs: 100,
        reason: 'Connection timeout (2s)',
        checkedAt: '2026-01-01T00:00:00Z',
      },
      undefined,
      false,
    );
    expect(offline.state).toBe('offline');
    expect(offline.reason).toContain('timeout');
  });

  it('validates canonical config.yaml schema (app/nodes/services/flows) and strips secrets cleanly', () => {
    const cfg = validateAndNormalizeConfig(
      {
        app: {
          title: 'Clean Lab',
          subtitle: 'Zero Personal Refs',
          defaultTheme: 'obsidian',
          showMascots: false,
        },
        nodes: [
          {
            id: 'node-1',
            name: 'lab-node-01',
            host: '100.64.0.42',
            sshUser: 'ops',
            sshPort: 2222,
            sshPrivateKeyPath: '/keys/id_ed25519',
            dockerEndpoint: 'tcp://127.0.0.1:2375',
            mounts: ['/', '/mnt/media'],
            icon: 'server',
          },
        ],
        services: [
          {
            id: 'dozzle',
            name: 'Dozzle',
            category: 'observability',
            nodeId: 'node-1',
            url: 'http://100.64.0.42:8888',
            lanUrl: 'http://192.0.2.42:8888',
            widgetType: 'dozzle',
            healthcheck: 'http://100.64.0.42:8888/healthcheck',
            insightConfig: {
              type: 'dozzle',
              apiKey: 'top-secret-token',
              apiKeyEnv: 'DOZZLE_API_KEY',
            },
          },
        ],
        flows: [
          {
            id: 'stack',
            label: 'Core Stack',
            nodes: [
              {
                id: 'n1',
                label: 'Dozzle',
                kind: 'app',
                nodeId: 'node-1',
                appId: 'dozzle',
                boundContainerId: 'dozzle',
                x: 10,
                y: 20,
              },
            ],
            edges: [],
          },
        ],
      },
      '/app/config/config.yaml',
      false,
    );

    expect(cfg.brand.name).toBe('Clean Lab');
    expect(cfg.brand.defaultBackdrop).toBe('obsidian');
    expect(cfg.servers[0].tailscaleIp).toBe('100.64.0.42');
    expect(cfg.servers[0].docker).toEqual({ mode: 'tcp', host: '127.0.0.1', port: 2375 });
    expect(cfg.servers[0].mounts).toEqual(['/', '/mnt/media']);
    expect(cfg.apps[0].healthUrl).toBe('http://100.64.0.42:8888/healthcheck');
    expect(cfg.flows[0].nodes[0].boundContainerId).toBe('dozzle');

    const sanitized = sanitizeConfig(cfg, false, false);
    const dumped = JSON.stringify(sanitized);
    expect(dumped).not.toContain('top-secret-token');
    expect(dumped).not.toContain('DOZZLE_API_KEY');
    expect(dumped).not.toContain('/keys/id_ed25519');
    expect(dumped).not.toContain('socketPath');
    expect(sanitized.servers[0].dockerMode).toBe('tcp');
    expect(sanitized.servers[0].sshUsername).toBe('ops');

    expect(() =>
      validateAndNormalizeConfig({ app: { title: 'Empty' }, nodes: [] }, 'bad.yaml', false),
    ).toThrow(/at least one entry/);
  });
});

describe('Filesystem Guardrails & Privacy Redaction', () => {
  it('detects sensitive filenames and avoids false positives', () => {
    expect(isSensitiveFilename('/app/.env')).toBe(true);
    expect(isSensitiveFilename('/app/.env.production')).toBe(true);
    expect(isSensitiveFilename('/home/ops/.ssh/id_ed25519')).toBe(true);
    expect(isSensitiveFilename('/etc/ssl/server.pem')).toBe(true);
    expect(isSensitiveFilename('/etc/ssl/private.key')).toBe(true);
    expect(isSensitiveFilename('/opt/app-secret.yaml')).toBe(true);

    expect(isSensitiveFilename('/app/docker-compose.yml')).toBe(false);
    expect(isSensitiveFilename('/var/log/app.log')).toBe(false);
  });

  it('enforces realpath traversal guards and file preview size caps', async () => {
    const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-fs-test-'));
    const hostRoot = path.join(tmpParent, 'hostfs');
    const outsideFile = path.join(tmpParent, 'outside-secret.txt');
    fs.mkdirSync(hostRoot, { recursive: true });
    fs.writeFileSync(outsideFile, 'outside', 'utf8');
    fs.symlinkSync(outsideFile, path.join(hostRoot, 'escape-link'));

    const smallEnv = path.join(hostRoot, '.env');
    fs.writeFileSync(smallEnv, 'SECRET_KEY=demo123\n', 'utf8');

    const hugeLog = path.join(hostRoot, 'huge.log');
    fs.writeFileSync(hugeLog, Buffer.alloc(MAX_TEXT_PREVIEW_BYTES + 1024, 0x41));

    const mediumPng = path.join(hostRoot, 'preview-ok.png');
    fs.writeFileSync(
      mediumPng,
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1024)]),
    );

    const hugePng = path.join(hostRoot, 'huge.png');
    fs.writeFileSync(hugePng, Buffer.alloc(MAX_IMAGE_PREVIEW_BYTES + 512, 0x00));

    const mockServer: ServerConfig = {
      id: 'local',
      name: 'local-node',
      hostname: 'local-node',
      role: 'Host',
      mascot: 'cloud-chan',
      accent: 'sky',
      os: 'Linux',
      arch: 'x86_64',
      tailscaleIp: '127.0.0.1',
      specs: { cores: 2, cpuModel: 'Generic', memoryGb: 4 },
      docker: { mode: 'none' },
      metricsMode: 'local-linux',
    };

    try {
      await expect(canonicalizeLocalDiskPath(hostRoot, '/escape-link')).rejects.toThrow(
        /outside permitted root/,
      );

      await expect(readLocalFile(mockServer, '/.env', hostRoot)).rejects.toThrow(
        /ALLOW_SENSITIVE_FILE_READ=true/,
      );

      const prevAllow = process.env.ALLOW_SENSITIVE_FILE_READ;
      process.env.ALLOW_SENSITIVE_FILE_READ = 'true';
      try {
        const envRes = await readLocalFile(mockServer, '/.env', hostRoot);
        expect(envRes.isSensitive).toBe(true);
        expect(envRes.tooLargeToPreview).toBe(false);
        expect(envRes.content).toContain('SECRET_KEY=demo123');
      } finally {
        if (prevAllow === undefined) delete process.env.ALLOW_SENSITIVE_FILE_READ;
        else process.env.ALLOW_SENSITIVE_FILE_READ = prevAllow;
      }

      const hugeTextRes = await readLocalFile(mockServer, '/huge.log', hostRoot);
      expect(hugeTextRes.tooLargeToPreview).toBe(true);
      expect(hugeTextRes.previewLimitBytes).toBe(MAX_TEXT_PREVIEW_BYTES);
      expect(hugeTextRes.content).toBeUndefined();

      const okPngRes = await readLocalFile(mockServer, '/preview-ok.png', hostRoot);
      expect(okPngRes.isImage).toBe(true);
      expect(okPngRes.tooLargeToPreview).toBe(false);

      const hugePngRes = await readLocalFile(mockServer, '/huge.png', hostRoot);
      expect(hugePngRes.isImage).toBe(true);
      expect(hugePngRes.tooLargeToPreview).toBe(true);
      expect(hugePngRes.previewLimitBytes).toBe(MAX_IMAGE_PREVIEW_BYTES);

      await expect(
        withFsTimeout(new Promise(() => {}), 30, 'Stale NFS list'),
      ).rejects.toThrow(/timed out/i);

      expect(validateUploadFilename('compose.yaml')).toBe('compose.yaml');
      expect(() => validateUploadFilename('../escape')).toThrow(/Invalid upload filename/);
      expect(() => validateUploadFilename('sub/file.txt')).toThrow(/Invalid upload filename/);
      expect(() => validateUploadFilename('..')).toThrow(/Invalid upload filename/);

      const uploaded = await uploadLocalFile(
        mockServer,
        '/',
        'uploaded.txt',
        Buffer.from('hello homelab\n', 'utf8'),
        hostRoot,
      );
      expect(uploaded.path).toBe('/uploaded.txt');
      expect(fs.readFileSync(path.join(hostRoot, 'uploaded.txt'), 'utf8')).toBe('hello homelab\n');

      await expect(
        uploadLocalFile(mockServer, '/', 'escape-link', Buffer.from('bad'), hostRoot),
      ).rejects.toThrow(/symlink/i);
    } finally {
      fs.rmSync(tmpParent, { recursive: true, force: true });
    }
  });

  it('deterministically masks IPv4 and IPv6 addresses into documentation/CGNAT ranges', () => {
    expect(classifySyntheticIp('127.0.0.1')).toBe('127.0.0.1');
    const tsMasked = classifySyntheticIp('100.89.14.22');
    expect(tsMasked).toMatch(/^100\.64\.0\.\d+$/);
    expect(classifySyntheticIp('100.89.14.22')).toBe(tsMasked);

    expect(classifySyntheticIp('192.168.1.50')).toMatch(/^192\.0\.2\.\d+$/);
    expect(classifySyntheticIp('10.20.0.5')).toMatch(/^192\.0\.2\.\d+$/);
    expect(classifySyntheticIp('8.8.8.8')).toMatch(/^198\.51\.100\.\d+$/);
    expect(classifySyntheticIp('fe80::1ff:fe23:4567:890a')).toMatch(/^2001:db8::[0-9a-f]+$/);
  });

  it('formats memory in MiB/GiB consistently and redacts registries, DERP, ANSI prompts, and sequential peers', () => {
    expect(formatMemoryMb(54)).toBe('54 MiB');
    expect(formatMemoryMb(1163)).toBe('1.14 GiB');
    expect(formatMemoryMb(null)).toBe('—');

    const redactor = buildPrivacyRedactor({
      demoMode: false,
      readOnly: false,
      authMode: 'none',
      terminalPinRequired: false,
      configuredSecretKeys: [],
      brand: {
        name: 'sethihomelab',
        subtitle: 'Studio Mesh Control',
        defaultBackdrop: 'graphite',
        showMascots: true,
      },
      integrations: {},
      servers: [
        {
          id: 'oci-node',
          name: 'oci-node',
          hostname: 'cloud-gateway-host',
          role: 'Cloud',
          mascot: 'cloud-chan',
          accent: 'sky',
          os: 'Ubuntu',
          arch: 'aarch64',
          tailscaleIp: '100.64.9.10',
          specs: { cores: 2, cpuModel: 'Neoverse-N1', memoryGb: 12 },
          sshEnabled: true,
          sshUsername: 'ubuntu',
          dockerEnabled: true,
          dockerMode: 'socket',
          metricsMode: 'ssh-linux',
        },
      ],
      apps: [],
      flows: [],
      tailscale: {
        tailnetName: 'demo-net.ts.net',
        peers: [
          { id: 'oci-node', name: 'cloud-gateway-host', tailscaleIp: '100.64.9.10', os: 'linux', role: 'Cloud' },
          { id: 'laptop', name: 'laptop-01', tailscaleIp: '100.64.9.20', os: 'macOS', role: 'Client' },
          { id: 'phone', name: 'phone-01', tailscaleIp: '100.64.9.21', os: 'iOS', role: 'Mobile' },
        ],
        routes: [],
      },
    });

    const esc = String.fromCharCode(27);
    expect(redactor.redactBrandName('sethihomelab')).toBe('homelab-mesh');
    expect(redactor.safeHref('http://100.64.9.10:8090')).toBe('#redacted');
    expect(redactor.redactHostName('laptop', 'laptop-01')).toBe('peer-01');
    expect(redactor.redactHostName('phone', 'phone-01')).toBe('peer-02');
    expect(redactor.redactText('ghcr.io/privateuser/the-house-tour:latest')).toBe(
      'ghcr.io/demo-org/the-house-tour:latest',
    );
    expect(redactor.redactText('DERP:bom')).toBe('DERP:rel');
    expect(redactor.redactText('/mnt/dell-immich/library /home/ubuntu/sethihomelab-app')).toBe(
      '/mnt/nas-photos/library /home/ops/homelab-app',
    );
    expect(redactor.redactText('Caddy (OCI) -> Pixel 9 Pro XL / OnePlus Nord')).toBe(
      'Caddy (Edge) -> mobile-01 / edge-node-03',
    );
    expect(redactor.redactText(`${esc}[01;32mubuntu@cloud-gateway-host${esc}[00m:~$ `)).toBe(
      `${esc}[01;32madmin@cloud-arm-01.local${esc}[00m:~$ `,
    );
  });
});

describe('Security Hardening: Read-Only Mode, Session Auth, Proxy Auth & WS Origin', () => {
  const restoreEnv = (key: string, prev: string | undefined) => {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  };

  async function withRuntime(
    envOverrides: Record<string, string | undefined>,
    fn: (baseUrl: string, wsBaseUrl: string) => Promise<void>,
  ) {
    const saved: Record<string, string | undefined> = {};
    const mergedEnv: Record<string, string | undefined> = {
      CONFIG_PATH: path.resolve(process.cwd(), 'config/config.example.yaml'),
      ...envOverrides,
    };
    for (const [k, v] of Object.entries(mergedEnv)) {
      saved[k] = process.env[k];
      restoreEnv(k, v);
    }

    const loaded = loadHomelabConfig(process.cwd());
    const { app, telemetry, config } = createAppRuntime(loaded);
    const server = http.createServer(app);
    attachWebSockets(server, config, telemetry);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

    try {
      await fn(baseUrl, wsBaseUrl);
    } finally {
      telemetry.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      for (const [k, prev] of Object.entries(saved)) {
        restoreEnv(k, prev);
      }
    }
  }

  it('enforces READ_ONLY=true on secret writes and /ws/ssh while preserving read views', async () => {
    await withRuntime({ READ_ONLY: 'true', DEMO_MODE: 'true' }, async (baseUrl, wsBaseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/config`);
      expect(cfgRes.status).toBe(200);
      const cfg = (await cfgRes.json()) as SanitizedHomelabConfig;
      expect(cfg.readOnly).toBe(true);

      const postSecret = await fetch(`${baseUrl}/api/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'IMMICH_API_KEY', value: 'blocked' }),
      });
      expect(postSecret.status).toBe(403);

      const postUpload = await fetch(
        `${baseUrl}/api/files/upload?serverId=cloud-node&path=/&filename=test.txt`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: 'blocked upload',
        },
      );
      expect(postUpload.status).toBe(403);

      const sshDenied = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws/ssh?serverId=cloud-node`);
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode === 403);
        });
        ws.on('error', () => resolve(true));
        ws.on('open', () => {
          ws.close();
          resolve(false);
        });
      });
      expect(sshDenied).toBe(true);
    });
  });

  it('enforces ADMIN_PASSWORD_HASH (scrypt & bcrypt) across HTTP and WebSocket upgrades', async () => {
    const scryptHash = hashPasswordScrypt('test-pass-123');
    expect(verifyPasswordHash('test-pass-123', scryptHash)).toBe(true);
    const bcryptHash = bcrypt.hashSync('bcrypt-pass-456', 4);
    expect(verifyPasswordHash('bcrypt-pass-456', bcryptHash)).toBe(true);

    await withRuntime(
      { ADMIN_PASSWORD_HASH: scryptHash, TRUST_PROXY_AUTH: undefined, DEMO_MODE: 'true' },
      async (baseUrl, wsBaseUrl) => {
        const health = await fetch(`${baseUrl}/api/health`);
        expect(health.status).toBe(200);

        const unauthOverview = await fetch(`${baseUrl}/api/overview`);
        expect(unauthOverview.status).toBe(401);

        const unauthWs = await new Promise<number | null>((resolve) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`);
          ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? null));
          ws.on('error', () => resolve(401));
          ws.on('open', () => {
            ws.close();
            resolve(200);
          });
        });
        expect(unauthWs).toBe(401);

        const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'wrong' }),
        });
        expect(badLogin.status).toBe(401);

        const login = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'test-pass-123' }),
        });
        expect(login.status).toBe(200);
        const setCookie = login.headers.get('set-cookie') || '';
        expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
        const cookiePair = setCookie.split(';')[0];

        const authedOverview = await fetch(`${baseUrl}/api/overview`, {
          headers: { Cookie: cookiePair },
        });
        expect(authedOverview.status).toBe(200);

        const authedWs = await new Promise<boolean>((resolve) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`, {
            headers: { Cookie: cookiePair },
          });
          ws.on('open', () => {
            ws.close();
            resolve(true);
          });
          ws.on('error', () => resolve(false));
          ws.on('unexpected-response', () => resolve(false));
        });
        expect(authedWs).toBe(true);
      },
    );
  });

  it('enforces TRUST_PROXY_AUTH fail-closed and blocks mismatched WebSocket origins', async () => {
    await withRuntime(
      { TRUST_PROXY_AUTH: 'true', ADMIN_PASSWORD_HASH: undefined, DEMO_MODE: 'true' },
      async (baseUrl, wsBaseUrl) => {
        const denied = await fetch(`${baseUrl}/api/overview`);
        expect(denied.status).toBe(401);

        const allowed = await fetch(`${baseUrl}/api/config`, {
          headers: { 'Tailscale-User-Login': 'operator@example.ts.net' },
        });
        expect(allowed.status).toBe(200);
        const cfg = (await allowed.json()) as SanitizedHomelabConfig;
        expect(cfg.authMode).toBe('proxy');
        expect(cfg.trustedUser).toBe('operator@example.ts.net');

        const evilOriginBlocked = await new Promise<number | null>((resolve) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws/logs?serverId=cloud-node&container=immich-server`, {
            headers: {
              'Tailscale-User-Login': 'operator@example.ts.net',
              Origin: 'https://evil.example',
            },
          });
          ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? null));
          ws.on('open', () => {
            ws.close();
            resolve(200);
          });
        });
        expect(evilOriginBlocked).toBe(403);
      },
    );
  });

  it('supports per-request ?demo=1 preview override even when DEMO_MODE is false', async () => {
    await withRuntime({ DEMO_MODE: 'false', HOMELAB_DEMO: 'false' }, async (baseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/config?demo=1`);
      expect(cfgRes.status).toBe(200);
      const cfg = (await cfgRes.json()) as SanitizedHomelabConfig;
      expect(cfg.demoMode).toBe(true);

      const demoRes = await fetch(`${baseUrl}/api/overview?demo=1`);
      expect(demoRes.status).toBe(200);
      const overview = (await demoRes.json()) as OverviewPayload;
      expect(overview.mode).toBe('demo');
      expect(Object.keys(overview.hosts).length).toBeGreaterThanOrEqual(3);
      expect(overview.discoveredApps?.some((a) => a.containerName === 'the-house-tour')).toBe(true);
      expect(overview.discoveredApps?.some((a) => a.containerName === 'adguardhome')).toBe(true);
      expect(overview.discoveredApps?.some((a) => a.containerName === 'beszel-agent')).toBe(false);
    });
  });

  it('automatically discovers running web app containers into Apps while ignoring infra sidecars', () => {
    const servers = [
      {
        id: 'cloud-node',
        name: 'cloud-arm-01',
        tailscaleIp: '100.64.0.10',
        metricsMode: 'local-linux' as const,
      },
      {
        id: 'home-node',
        name: 'home-node-01',
        tailscaleIp: '100.64.0.20',
        lanIp: '192.0.2.20',
        metricsMode: 'ssh-linux' as const,
      },
    ];
    const configured: AppConfig[] = [
      {
        id: 'immich',
        name: 'Immich',
        description: 'Photos',
        category: 'photos',
        serverId: 'cloud-node',
        containerName: 'immich-server',
        url: 'http://100.64.0.10:2283',
        icon: 'camera',
        accent: 'peach',
      },
    ];
    const containers: ContainerInfo[] = [
      {
        id: 'cloud-node-immich-server',
        name: 'immich-server',
        serverId: 'cloud-node',
        image: 'ghcr.io/immich-app/immich-server:latest',
        state: 'running',
        status: 'Up 8 days',
        health: 'healthy',
        ports: ['2283:2283/tcp'],
        networks: ['immich'],
        mounts: [],
        cpuPercent: 0.4,
        memoryUsedMb: 512,
        memoryLimitMb: 4096,
      },
      {
        id: 'cloud-node-the-house-tour',
        name: 'the-house-tour',
        serverId: 'cloud-node',
        image: 'ghcr.io/demo-org/the-house-tour:latest',
        state: 'running',
        status: 'Up 1 hour (healthy)',
        health: 'healthy',
        restartPolicy: 'host',
        ports: [],
        networks: ['host'],
        mounts: [],
        cpuPercent: 0.2,
        memoryUsedMb: 55,
        memoryLimitMb: 4096,
      },
      {
        id: 'home-node-adguardhome',
        name: 'adguardhome',
        serverId: 'home-node',
        image: 'adguard/adguardhome:latest',
        state: 'running',
        status: 'Up 8 days',
        health: 'healthy',
        ports: ['53/tcp', '53/udp', '8083:80/tcp', '3000/tcp'],
        networks: ['bridge'],
        mounts: [],
        cpuPercent: 0.1,
        memoryUsedMb: 72,
        memoryLimitMb: 4096,
      },
      {
        id: 'cloud-node-immich-postgres',
        name: 'immich-postgres',
        serverId: 'cloud-node',
        image: 'ghcr.io/immich-app/postgres:14',
        state: 'running',
        status: 'Up 8 days',
        health: 'healthy',
        ports: ['5432/tcp'],
        networks: ['immich'],
        mounts: [],
        cpuPercent: 0.1,
        memoryUsedMb: 120,
        memoryLimitMb: 4096,
      },
    ];

    const autoApps = buildAutoDiscoveredApps(configured, containers, servers, { selfPort: 3003 });
    expect(autoApps.map((a) => a.containerName)).toEqual(['the-house-tour', 'adguardhome']);

    const houseTour = autoApps.find((a) => a.containerName === 'the-house-tour')!;
    expect(houseTour.url).toBe('http://100.64.0.10:3003');
    expect(houseTour.category).toBe('observability');
    expect(houseTour.autoDiscovered).toBe(true);

    const adguard = autoApps.find((a) => a.containerName === 'adguardhome')!;
    expect(adguard.url).toBe('http://100.64.0.20:8083');
    expect(adguard.altUrl).toBe('http://192.0.2.20:8083');
    expect(adguard.category).toBe('network');

    // Prevents `the-house-tour` from colliding onto `:3000` when another app (`homepage`) owns `:3000`
    const mixedContainers: ContainerInfo[] = [
      {
        id: 'cloud-node-homepage',
        name: 'homepage',
        serverId: 'cloud-node',
        image: 'ghcr.io/gethomepage/homepage:latest',
        state: 'running',
        status: 'Up 8 days',
        health: 'healthy',
        ports: ['0.0.0.0:3000->3000/tcp', '[::]:3000->3000/tcp'],
        networks: ['bridge'],
        mounts: [],
        cpuPercent: 0.1,
        memoryUsedMb: 90,
        memoryLimitMb: 4096,
      },
      {
        id: 'cloud-node-the-house-tour-host',
        name: 'the-house-tour',
        serverId: 'cloud-node',
        image: 'ghcr.io/demo-org/the-house-tour:latest',
        state: 'running',
        status: 'Up 1 hour',
        health: 'healthy',
        restartPolicy: 'host',
        ports: ['3003:3003/tcp'],
        networks: ['host'],
        mounts: [],
        cpuPercent: 0.2,
        memoryUsedMb: 55,
        memoryLimitMb: 4096,
      },
    ];
    const separated = buildAutoDiscoveredApps(configured, mixedContainers, servers, { selfPort: 3000 });
    expect(separated.find((a) => a.containerName === 'homepage')?.url).toBe('http://100.64.0.10:3000');
    expect(separated.find((a) => a.containerName === 'the-house-tour')?.url).toBe('http://100.64.0.10:3003');
  });

  it('probes self-signed HTTPS services like Portainer and falls back to altUrl when needed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-tls-test-'));
    const keyPath = path.join(tmpDir, 'key.pem');
    const certPath = path.join(tmpDir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-nodes',
        '-subj',
        '/CN=127.0.0.1',
      ],
      { stdio: 'ignore' },
    );

    const tlsServer = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"Version":"2.21.0"}');
      },
    );
    await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
    const tlsAddr = tlsServer.address();
    if (!tlsAddr || typeof tlsAddr === 'string') throw new Error('Failed to bind TLS server');

    try {
      const portainerApp: AppConfig = {
        id: 'portainer',
        name: 'Portainer',
        description: 'Docker UI',
        category: 'observability',
        serverId: 'cloud-node',
        url: `https://127.0.0.1:${tlsAddr.port}`,
        icon: 'box',
        accent: 'sky',
      };
      const health = await probeAppHealth(portainerApp, true);
      expect(health.state).toBe('healthy');
      expect(health.reachable).toBe(true);
      expect(health.statusCode).toBe(200);
      expect(health.reason).toContain('self-signed TLS');

      const fallbackApp: AppConfig = {
        id: 'fallback-svc',
        name: 'Fallback Test',
        description: 'Alt URL fallback',
        category: 'observability',
        serverId: 'cloud-node',
        url: 'http://127.0.0.1:1',
        altUrl: `https://127.0.0.1:${tlsAddr.port}`,
        icon: 'box',
        accent: 'sky',
      };
      const altHealth = await probeAppHealth(fallbackApp, true);
      expect(altHealth.state).toBe('healthy');
      expect(altHealth.reachable).toBe(true);
    } finally {
      await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('POST /api/secrets Metadata, Demo Guard & Cache Invalidation', () => {
  it('POST /api/secrets with DEMO_MODE=false saves allowed keys, ignores unknown keys, clears Beszel/WUD caches, and returns envSecretKeys', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-secrets-live-'));
    const secretsFile = path.join(tmpDir, 'secrets.json');
    const prevSecrets = process.env.HOMELAB_SECRETS;
    const prevReadOnly = process.env.READ_ONLY;
    const prevDemo = process.env.DEMO_MODE;
    const prevHomelabDemo = process.env.HOMELAB_DEMO;
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of ALLOWED_SECRET_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    let beszelAuthCalls = 0;
    let wudCalls = 0;
    let lastBeszelPassword = '';
    let lastWudAuth = '';

    const mockBackend = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/collections/users/auth-with-password' && req.method === 'POST') {
        beszelAuthCalls += 1;
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { password?: string };
          lastBeszelPassword = parsed.password || '';
          res.end(JSON.stringify({ token: `pb-token-${beszelAuthCalls}` }));
        });
        return;
      }
      if (req.url?.startsWith('/api/collections/systems/records')) {
        res.end(
          JSON.stringify({
            items: [
              {
                id: 'sys-1',
                name: 'mock-node',
                host: '127.0.0.1',
                status: 'up',
                info: { u: 3600, cpu: 12, mp: 40, dp: 25 },
              },
            ],
          }),
        );
        return;
      }
      if (req.url?.startsWith('/api/collections/system_stats/records')) {
        res.end(JSON.stringify({ items: [] }));
        return;
      }
      if (req.url === '/api/containers') {
        wudCalls += 1;
        lastWudAuth = req.headers.authorization || '';
        res.end(JSON.stringify([]));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });

    await new Promise<void>((resolve) => mockBackend.listen(0, '127.0.0.1', resolve));
    const addr = mockBackend.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock backend');
    const mockUrl = `http://127.0.0.1:${addr.port}`;

    process.env.HOMELAB_SECRETS = secretsFile;
    process.env.READ_ONLY = 'false';
    process.env.DEMO_MODE = 'false';
    process.env.HOMELAB_DEMO = 'false';
    process.env.TAILSCALE_API_KEY = 'env-ts-secret';

    saveSecrets({
      BESZEL_EMAIL: 'ops@lab.local',
      BESZEL_PASSWORD: 'old-beszel-password',
      WUD_USERNAME: 'wud-user',
      WUD_PASSWORD: 'old-wud-password',
    });

    const runtime = createAppRuntime({
      config: {
        demoMode: false,
        pollIntervalMs: 15000,
        brand: {
          name: 'Test Lab',
          subtitle: 'Cache Test',
          defaultBackdrop: 'graphite',
          showMascots: false,
        },
        integrations: {
          beszelUrl: mockUrl,
          wudUrl: mockUrl,
        },
        servers: [
          {
            id: 'mock-node',
            name: 'mock-node',
            hostname: 'mock-node',
            role: 'Test',
            mascot: 'cloud-chan',
            accent: 'sky',
            os: 'Linux',
            arch: 'x86_64',
            tailscaleIp: '127.0.0.1',
            specs: { cores: 2, cpuModel: 'Test', memoryGb: 4, diskGb: 40 },
            ssh: { host: '127.0.0.1', port: 1, username: 'nobody' },
            docker: { mode: 'none' },
            metricsMode: 'ssh-linux',
          },
        ],
        apps: [],
        flows: [],
      },
      configPath: 'memory://test',
      usingExampleFallback: false,
    });

    const httpServer = http.createServer(runtime.app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const srvAddr = httpServer.address();
    if (!srvAddr || typeof srvAddr === 'string') throw new Error('Failed to bind app server');
    const baseUrl = `http://127.0.0.1:${srvAddr.port}`;

    try {
      // Warm Beszel and WUD caches
      const firstOv = await fetch(`${baseUrl}/api/overview?refresh=1`);
      expect(firstOv.status).toBe(200);
      expect(beszelAuthCalls).toBe(1);
      expect(wudCalls).toBe(1);

      // Confirm caches serve subsequent refreshes before /api/secrets invalidates them
      const cachedOv = await fetch(`${baseUrl}/api/overview?refresh=1`);
      expect(cachedOv.status).toBe(200);
      expect(beszelAuthCalls).toBe(1);
      expect(wudCalls).toBe(1);

      const res = await fetch(`${baseUrl}/api/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          IMMICH_API_KEY: 'live-immich-key',
          BESZEL_PASSWORD: 'new-beszel-password',
          WUD_PASSWORD: 'new-wud-password',
          UNKNOWN_BOGUS_KEY: 'ignore-me',
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        demoMode?: boolean;
        configuredSecretKeys: string[];
        envSecretKeys: string[];
      };

      expect(body.ok).toBe(true);
      expect(body.demoMode).toBeUndefined();
      expect(body.envSecretKeys).toEqual(['TAILSCALE_API_KEY']);
      expect(body.configuredSecretKeys).toEqual(
        expect.arrayContaining([
          'IMMICH_API_KEY',
          'BESZEL_EMAIL',
          'BESZEL_PASSWORD',
          'WUD_USERNAME',
          'WUD_PASSWORD',
          'TAILSCALE_API_KEY',
        ]),
      );
      expect(body.configuredSecretKeys).not.toContain('UNKNOWN_BOGUS_KEY');

      const stored = loadSecrets();
      expect(stored.IMMICH_API_KEY).toBe('live-immich-key');
      expect(stored.BESZEL_PASSWORD).toBe('new-beszel-password');
      expect(fs.readFileSync(secretsFile, 'utf8')).not.toContain('UNKNOWN_BOGUS_KEY');

      // Both Beszel and WUD caches were cleared before overview refresh, so new credentials were used
      expect(beszelAuthCalls).toBe(2);
      expect(lastBeszelPassword).toBe('new-beszel-password');
      expect(wudCalls).toBe(2);
      expect(lastWudAuth).toBe(
        `Basic ${Buffer.from('wud-user:new-wud-password').toString('base64')}`,
      );
    } finally {
      runtime.telemetry.stop();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => mockBackend.close(() => resolve()));
      for (const key of ALLOWED_SECRET_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      if (prevSecrets === undefined) delete process.env.HOMELAB_SECRETS;
      else process.env.HOMELAB_SECRETS = prevSecrets;
      if (prevReadOnly === undefined) delete process.env.READ_ONLY;
      else process.env.READ_ONLY = prevReadOnly;
      if (prevDemo === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = prevDemo;
      if (prevHomelabDemo === undefined) delete process.env.HOMELAB_DEMO;
      else process.env.HOMELAB_DEMO = prevHomelabDemo;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('POST /api/secrets with DEMO_MODE=true and READ_ONLY=false returns 200 demoMode: true without creating or mutating HOMELAB_SECRETS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-secrets-demo-'));
    const secretsFile = path.join(tmpDir, 'secrets.json');
    const prevSecrets = process.env.HOMELAB_SECRETS;
    const prevReadOnly = process.env.READ_ONLY;
    const prevDemo = process.env.DEMO_MODE;
    const prevConfig = process.env.CONFIG_PATH;
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of ALLOWED_SECRET_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    process.env.HOMELAB_SECRETS = secretsFile;
    process.env.READ_ONLY = 'false';
    process.env.DEMO_MODE = 'true';
    process.env.CONFIG_PATH = path.resolve(process.cwd(), 'config/config.example.yaml');
    process.env.RADARR_API_KEY = 'env-radarr-key';

    const loaded = loadHomelabConfig(process.cwd());
    const runtime = createAppRuntime(loaded);
    const httpServer = http.createServer(runtime.app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind demo app server');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      expect(fs.existsSync(secretsFile)).toBe(false);

      const res = await fetch(`${baseUrl}/api/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ IMMICH_API_KEY: 'should-not-persist' }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        demoMode?: boolean;
        configuredSecretKeys: string[];
        envSecretKeys: string[];
      };
      expect(body.ok).toBe(true);
      expect(body.demoMode).toBe(true);
      expect(body.envSecretKeys).toEqual(['RADARR_API_KEY']);
      expect(body.configuredSecretKeys).toEqual(['RADARR_API_KEY']);
      expect(fs.existsSync(secretsFile)).toBe(false);

      // Even if secrets.json already exists on disk, demo mode must not mutate it
      saveSecrets({ BESZEL_EMAIL: 'keep@lab.local' });
      const res2 = await fetch(`${baseUrl}/api/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ BESZEL_EMAIL: 'overwrite@lab.local', IMMICH_API_KEY: 'no-write' }),
      });
      expect(res2.status).toBe(200);
      const body2 = (await res2.json()) as {
        ok: boolean;
        demoMode?: boolean;
        configuredSecretKeys: string[];
        envSecretKeys: string[];
      };
      expect(body2.demoMode).toBe(true);
      expect(loadSecrets()).toEqual({ BESZEL_EMAIL: 'keep@lab.local' });
    } finally {
      runtime.telemetry.stop();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      for (const key of ALLOWED_SECRET_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      if (prevSecrets === undefined) delete process.env.HOMELAB_SECRETS;
      else process.env.HOMELAB_SECRETS = prevSecrets;
      if (prevReadOnly === undefined) delete process.env.READ_ONLY;
      else process.env.READ_ONLY = prevReadOnly;
      if (prevDemo === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = prevDemo;
      if (prevConfig === undefined) delete process.env.CONFIG_PATH;
      else process.env.CONFIG_PATH = prevConfig;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Android Edge Telemetry, ProxyJump & AdGuard/Syncthing/Doctor', () => {
  it('fixes Android battery status: 4 (Not charging) even with AC powered, and parses __SYSFS__ + edge storage/health checks', () => {
    const server: ServerConfig = {
      id: 'nord',
      name: 'nord',
      hostname: 'oneplus-nord',
      role: 'Mobile Edge',
      mascot: 'pocket-bot',
      accent: 'mint',
      platform: 'edge-android',
      os: 'Android (Termux)',
      arch: 'aarch64',
      tailscaleIp: '100.101.120.80',
      lanIp: '192.168.29.147',
      specs: { cores: 8, cpuModel: 'Kryo-4XX', memoryGb: 7.2 },
      docker: { mode: 'none' },
      ssh: {
        host: '100.101.120.80',
        port: 8022,
        username: 'u0_a286',
        jumpHost: 'home-ts',
        enabled: true,
      },
      metricsMode: 'ssh-termux',
    };

    const dumpsysProbe = [
      '__UPTIME__',
      'cat /proc/uptime: 108000.00',
      '__MEM__',
      'MemTotal: 7549747 kB',
      'MemAvailable: 3774873 kB',
      '__BATT__',
      'Current Battery Service state:\n  AC powered: true\n  status: 4\n  level: 69\n  temperature: 293',
    ].join('\n');

    const dumpsysParsed = parseProbeOutput(server, dumpsysProbe, []);
    expect(dumpsysParsed.batteryPercent).toBe(69);
    expect(dumpsysParsed.batteryStatus).toBe('Not charging');
    expect(dumpsysParsed.temperatureC).toBe(29.3);

    const sysfsProbe = [
      '__UPTIME__',
      '108000.00',
      '__MEM__',
      'MemTotal: 7549747 kB',
      'MemAvailable: 3774873 kB',
      '__BATT__',
      '__SYSFS__69|Not charging|293|3923000|0|Good',
    ].join('\n');

    const sysfsParsed = parseProbeOutput(server, sysfsProbe, []);
    expect(sysfsParsed.batteryPercent).toBe(69);
    expect(sysfsParsed.batteryStatus).toBe('Not charging');
    expect(sysfsParsed.temperatureC).toBe(29.3);
    expect(sysfsParsed.android?.batteryVoltageMv).toBe(3923);
    expect(sysfsParsed.android?.batteryCurrentMa).toBe(0);
    expect(sysfsParsed.android?.batteryHealth).toBe('Good');

    const rawEdgeHealth = [
      '__NORD_STATUS__',
      '{"staged_files_count":142,"staged_size_mb":486.4,"oldest_file":"IMG_001.jpg","days_until_oldest_file_deleted":2,"next_cleanup_check_in":"3h 40m"}',
      '__NORD_HEALTH__',
      '200',
      '__SYNCTHING_HEALTH__',
      '{"status":"OK"}',
      '__EDGE_ROOT__',
      'UID=0',
      'WAKELOCK_PROC=1234 termux-wake-lock',
      'SYNCTHING=2345 com.github.catfriend1.syncthingfork',
      'BESZEL=3456 beszel-agent',
      'TAILSCALE=100.101.120.80',
      'BOOT_SCRIPTS=90-beszel-agent.sh 95-tailscale-watchdog.sh',
    ].join('\n');
    const edgeParsed = parseAndroidEdgeHealth(rawEdgeHealth);
    expect(edgeParsed.android.rootGranted).toBe(true);
    expect(edgeParsed.android.wakeLockActive).toBe(true);
    expect(edgeParsed.android.syncthingRunning).toBe(true);
    expect(edgeParsed.android.beszelAgentRunning).toBe(true);
    expect(edgeParsed.android.storage?.stagedFilesCount).toBe(142);
    expect(edgeParsed.android.storage?.daysUntilCleanup).toBe(2);
    expect(edgeParsed.healthChecks.every((h) => h.status === 'healthy')).toBe(true);

    const rawLinuxHealth = [
      '__HC_SERVICE__',
      'TIMER=active',
      'SVC_ACTIVE=inactive',
      'SVC_SHOW=success|0|Wed 2026-12-16 01:00:00 UTC',
      '__HC_TS__',
      '  "CorpDNS": false,',
      '__HC_ADGUARD__',
      'ADGUARD_HTTP=1',
      'DNS_53=1',
      '__HC_DOCKER__',
      '27.4.1|14|14',
    ].join('\n');
    const linuxChecks = parseLinuxHostHealth(rawLinuxHealth);
    expect(linuxChecks).toHaveLength(4);
    expect(linuxChecks.every((c) => c.status === 'healthy')).toBe(true);

    const sampleAutoUpdateJson = JSON.stringify({
      host: 'oraclecloudserver',
      schedule: 'Sundays 03:30 UTC',
      nextRunAt: '2026-12-20T03:30:00+00:00',
      lastRunAt: '2026-12-19T17:49:31Z',
      durationSec: 12.4,
      status: 'ok',
      checkedCount: 20,
      updatedCount: 1,
      upToDateCount: 12,
      skippedPinnedCount: 7,
      skippedStoppedCount: 3,
      errorCount: 0,
      updated: [{ name: 'dozzle', image: 'amir20/dozzle:latest', kind: 'standalone' }],
      pinned: [{ name: 'immich-server', image: 'ghcr.io/immich-app/immich-server:v4.0.0' }],
      skippedStopped: ['jellyfin', 'radarr', 'sonarr'],
      errors: [],
      prunedSpace: '512MB',
      recentRuns: [
        {
          runAt: '2026-12-19T17:49:31Z',
          status: 'ok',
          updatedCount: 1,
          errorCount: 0,
          durationSec: 12.4,
          updatedNames: ['dozzle'],
        },
      ],
    });
    const reportOk = parseLinuxHostHealthReport(
      `${rawLinuxHealth}\n__HC_AUTOUPDATE__\nAU_SCHEDULER=systemd\nAU_TIMER=active\nAU_JSON=${sampleAutoUpdateJson}`,
    );
    expect(reportOk.healthChecks).toHaveLength(5);
    const auCheckOk = reportOk.healthChecks.find((c) => c.id === 'docker-autoupdate');
    expect(auCheckOk?.status).toBe('healthy');
    expect(auCheckOk?.summary).toContain('3 stopped');
    expect(auCheckOk?.detail).toContain('Updated: dozzle');
    expect(reportOk.autoUpdate?.scheduler).toBe('systemd');
    expect(reportOk.autoUpdate?.timerActive).toBe(true);
    expect(reportOk.autoUpdate?.checkedCount).toBe(20);
    expect(reportOk.autoUpdate?.skippedStoppedCount).toBe(3);
    expect(reportOk.autoUpdate?.skippedStopped).toEqual(['jellyfin', 'radarr', 'sonarr']);
    expect(reportOk.autoUpdate?.updated).toHaveLength(1);
    expect(reportOk.autoUpdate?.recentRuns?.[0]?.updatedNames).toEqual(['dozzle']);

    const reportInactive = parseLinuxHostHealthReport(
      '__HC_AUTOUPDATE__\nAU_SCHEDULER=systemd\nAU_TIMER=inactive\n',
    );
    expect(reportInactive.autoUpdate?.status).toBe('unknown');
    expect(reportInactive.autoUpdate?.timerActive).toBe(false);
    expect(reportInactive.healthChecks[0]?.status).toBe('offline');
  });

  it('parses ProxyJump without letting wildcard Host * override explicit stanza fields, and normalizes platform/jumpHost in YAML', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-jump-'));
    const cfgFile = path.join(tmpDir, 'config');
    fs.writeFileSync(
      cfgFile,
      [
        'Host *',
        '  User wrong-global-user',
        '  IdentityFile ~/.ssh/id_wildcard',
        '',
        'Host nord',
        '  HostName 100.101.120.80',
        '  User u0_a286',
        '  Port 8022',
        '  ProxyJump home-ts',
        '  IdentityFile ~/.ssh/id_nord',
      ].join('\n'),
    );

    try {
      const nord = parseSshConfig(['nord'], [cfgFile]);
      expect(nord.user).toBe('u0_a286');
      expect(nord.port).toBe(8022);
      expect(nord.proxyJump).toBe('home-ts');
      expect(nord.identityFiles[0]).toContain('id_nord');
      expect(nord.identityFiles[1]).toContain('id_wildcard');

      const normalized = validateAndNormalizeConfig(
        {
          brand: { name: 'Lab' },
          integrations: {
            adguardUrl: 'http://100.64.0.20:8083',
            syncthingUrl: 'http://100.64.0.10:8384',
          },
          servers: [
            {
              id: 'home-node',
              name: 'Home',
              tailscaleIp: '100.64.0.20',
              ssh: { host: '100.64.0.20', username: 'admin', enabled: true },
            },
            {
              id: 'nord',
              name: 'Nord',
              platform: 'edge-android',
              tailscaleIp: '100.64.0.30',
              lanIp: '192.168.1.80',
              sshUser: 'u0_a286',
              sshPort: 8022,
              jumpHost: 'home-node',
            },
          ],
          apps: [
            {
              id: 'adguardhome',
              name: 'AdGuard Home',
              serverId: 'home-node',
              url: 'http://100.64.0.20:8083',
              insightConfig: { type: 'adguard' },
            },
          ],
        },
        'test.yaml',
        false,
      );
      expect(normalized.servers[1].platform).toBe('edge-android');
      expect(normalized.servers[1].metricsMode).toBe('ssh-termux');
      expect(normalized.servers[1].ssh?.jumpHost).toBe('home-node');
      expect(normalized.integrations.adguardUrl).toBe('http://100.64.0.20:8083');
      expect(normalized.integrations.syncthingUrl).toBe('http://100.64.0.10:8384');
      expect(normalized.apps[0].insightConfig?.type).toBe('adguard');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('collects live AdGuard stats (with ratelimit warning) & Syncthing folder/peer completion, and exposes /api/adguard, /api/syncthing, /api/diagnostics/run', async () => {
    const prevAdgUser = process.env.ADGUARD_USERNAME;
    const prevAdgPass = process.env.ADGUARD_PASSWORD;
    const prevStKey = process.env.SYNCTHING_API_KEY;
    const prevDemo = process.env.DEMO_MODE;
    const prevReadOnly = process.env.READ_ONLY;
    const prevConfig = process.env.CONFIG_PATH;

    process.env.ADGUARD_USERNAME = 'admin';
    process.env.ADGUARD_PASSWORD = 'secret';
    process.env.SYNCTHING_API_KEY = 'st-key-xyz';

    const mockServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/control/status') {
        const expected = `Basic ${Buffer.from('admin:secret').toString('base64')}`;
        if (req.headers.authorization !== expected) {
          res.statusCode = 401;
          res.end('{}');
          return;
        }
        res.end(JSON.stringify({ version: 'v0.107.56', dns_port: 53, protection_enabled: true, running: true }));
        return;
      }
      if (req.url === '/control/stats') {
        res.end(
          JSON.stringify({
            num_dns_queries: 50000,
            num_blocked_filtering: 12500,
            avg_processing_time: 0.0124,
            top_queried_domains: [{ 'github.com': 420 }],
            top_blocked_domains: [{ 'doubleclick.net': 310 }],
            top_clients: [{ '100.64.0.20': 1200 }],
            dns_queries: [100, 120],
            blocked_filtering: [25, 30],
          }),
        );
        return;
      }
      if (req.url === '/control/dns_info') {
        res.end(JSON.stringify({ ratelimit: 20, upstream_dns: ['https://dns.quad9.net/dns-query'] }));
        return;
      }
      if (req.url === '/rest/noauth/health') {
        res.end(JSON.stringify({ status: 'OK' }));
        return;
      }
      if (req.headers['x-api-key'] === 'st-key-xyz') {
        if (req.url === '/rest/system/status') {
          res.end(JSON.stringify({ myID: 'SELF-ID', uptime: 3600 }));
          return;
        }
        if (req.url === '/rest/system/version') {
          res.end(JSON.stringify({ version: 'v1.29.2' }));
          return;
        }
        if (req.url === '/rest/system/connections') {
          res.end(
            JSON.stringify({
              connections: { 'PEER-1': { connected: true, address: '100.64.0.30:22000', paused: false } },
            }),
          );
          return;
        }
        if (req.url === '/rest/config/folders') {
          res.end(JSON.stringify([{ id: 'cam', label: 'Camera', path: '/data/cam' }]));
          return;
        }
        if (req.url === '/rest/config/devices') {
          res.end(JSON.stringify([{ deviceID: 'SELF-ID', name: 'Cloud' }, { deviceID: 'PEER-1', name: 'Nord' }]));
          return;
        }
        if (req.url?.startsWith('/rest/db/completion')) {
          res.end(JSON.stringify({ completion: 99.5, needItems: 2 }));
          return;
        }
        if (req.url?.startsWith('/rest/db/status')) {
          res.end(JSON.stringify({ state: 'syncing', globalFiles: 400, localFiles: 398, needFiles: 2 }));
          return;
        }
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Mock bind error');
    const mockUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const cfg = validateAndNormalizeConfig(
        {
          brand: { name: 'Lab' },
          integrations: { adguardUrl: mockUrl, syncthingUrl: mockUrl },
          servers: [{ id: 'home-node', name: 'Home', tailscaleIp: '100.64.0.20' }],
          apps: [
            { id: 'adguardhome', name: 'AdGuard', serverId: 'home-node', url: mockUrl, insightConfig: { type: 'adguard' } },
            { id: 'syncthing', name: 'Syncthing', serverId: 'home-node', url: mockUrl, insightConfig: { type: 'syncthing' } },
          ],
        },
        'mock.yaml',
        false,
      );
      const hosts: OverviewPayload['hosts'] = {
        'home-node': {
          serverId: 'home-node',
          online: true,
          source: 'live',
          lastUpdated: new Date().toISOString(),
          uptime: 'up 1d',
          cpuPercent: 10,
          memoryUsedGb: 2,
          memoryTotalGb: 8,
          memoryPercent: 25,
          containersRunning: 2,
          containersTotal: 2,
        },
      };

      const adg = await collectAdGuardSnapshot(cfg, [], hosts);
      expect(adg?.status).toBe('ok');
      expect(adg?.totalQueries).toBe(50000);
      expect(adg?.blockedPercent).toBe(25);
      expect(adg?.avgProcessingMs).toBe(12.4);
      expect(adg?.ratelimit).toBe(20);
      expect(adg?.ratelimitWarning).toContain('ratelimit: 0');

      const st = await collectSyncthingSnapshot(cfg, [], hosts);
      expect(st?.status).toBe('degraded');
      expect(st?.connectedDevices).toBe(1);
      expect(st?.totalDevices).toBe(1);
      expect(st?.outOfSyncItems).toBe(2);
      expect(st?.folders[0].completionPercent).toBe(99.5);

      // Verify firewall-confirmed listener downgrade keeps crit at 0
      const evalListeners = evaluateListeners({
        serverId: 'home-node',
        nodeLabel: 'Home',
        layer: 'home-lan',
        ssRaw: 'tcp LISTEN 0 64 0.0.0.0:2049 0.0.0.0:*\ntcp LISTEN 0 64 0.0.0.0:445 0.0.0.0:*',
        isFirewallConfirmedActive: true,
        checkedAt: new Date().toISOString(),
      });
      expect(evalListeners.findings.some((f) => f.severity === 'crit')).toBe(false);
      expect(evalListeners.findings.some((f) => f.severity === 'warn')).toBe(true);

      // Demo runtime HTTP endpoints (AdGuard, Syncthing, Read-Only Doctor)
      process.env.DEMO_MODE = 'true';
      process.env.READ_ONLY = 'true';
      process.env.CONFIG_PATH = path.resolve(process.cwd(), 'config/homelab.example.yaml');
      const runtime = createAppRuntime(loadHomelabConfig(process.cwd()));
      const appHttp = http.createServer(runtime.app);
      await new Promise<void>((resolve) => appHttp.listen(0, '127.0.0.1', resolve));
      const appAddr = appHttp.address();
      if (!appAddr || typeof appAddr === 'string') throw new Error('Bind fail');
      const base = `http://127.0.0.1:${appAddr.port}`;
      try {
        const [rAdg, rSt, rDoc] = await Promise.all([
          fetch(`${base}/api/adguard`).then((r) => r.json() as Promise<{ totalQueries: number }>),
          fetch(`${base}/api/syncthing`).then((r) => r.json() as Promise<{ connectedDevices: number }>),
          fetch(`${base}/api/diagnostics/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ category: 'dns-tailscale' }),
          }).then((r) => r.json() as Promise<{ mode: string; checks: Array<{ category: string }> }>),
        ]);
        expect(rAdg.totalQueries).toBeGreaterThan(0);
        expect(rSt.connectedDevices).toBeGreaterThan(0);
        expect(rDoc.mode).toBe('demo');
        expect(rDoc.checks.every((c) => c.category === 'dns-tailscale')).toBe(true);
      } finally {
        runtime.telemetry.stop();
        await new Promise<void>((resolve) => appHttp.close(() => resolve()));
      }
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
      if (prevAdgUser === undefined) delete process.env.ADGUARD_USERNAME;
      else process.env.ADGUARD_USERNAME = prevAdgUser;
      if (prevAdgPass === undefined) delete process.env.ADGUARD_PASSWORD;
      else process.env.ADGUARD_PASSWORD = prevAdgPass;
      if (prevStKey === undefined) delete process.env.SYNCTHING_API_KEY;
      else process.env.SYNCTHING_API_KEY = prevStKey;
      if (prevDemo === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = prevDemo;
      if (prevReadOnly === undefined) delete process.env.READ_ONLY;
      else process.env.READ_ONLY = prevReadOnly;
      if (prevConfig === undefined) delete process.env.CONFIG_PATH;
      else process.env.CONFIG_PATH = prevConfig;
    }
  });

  it('persists secrets to override path cleanly when primary HOMELAB_SECRETS file is read-only (EROFS/EACCES)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-ro-secrets-'));
    const primaryFile = path.join(tmpDir, 'secrets.json');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(primaryFile, JSON.stringify({ IMMICH_API_KEY: 'sops-base-key' }), { mode: 0o600 });
    fs.chmodSync(primaryFile, 0o444);

    const prevSecrets = process.env.HOMELAB_SECRETS;
    const prevOverride = process.env.HOMELAB_SECRETS_OVERRIDE;
    process.env.HOMELAB_SECRETS = primaryFile;
    delete process.env.HOMELAB_SECRETS_OVERRIDE;

    try {
      // Skip only if running as root where mode 0444 remains writable
      if (typeof process.getuid === 'function' && process.getuid() === 0) return;

      const updated = saveSecrets(
        {
          ADGUARD_USERNAME: 'admin',
          SYNCTHING_API_KEY: 'st-token',
        },
        tmpDir,
      );
      expect(updated.IMMICH_API_KEY).toBe('sops-base-key');
      expect(updated.ADGUARD_USERNAME).toBe('admin');
      expect(updated.SYNCTHING_API_KEY).toBe('st-token');

      const loaded = loadSecrets(tmpDir);
      expect(loaded).toEqual({
        IMMICH_API_KEY: 'sops-base-key',
        ADGUARD_USERNAME: 'admin',
        SYNCTHING_API_KEY: 'st-token',
      });

      const overrideFile = path.join(dataDir, 'secrets.override.json');
      expect(fs.existsSync(overrideFile)).toBe(true);
      const overrideJson = JSON.parse(fs.readFileSync(overrideFile, 'utf8')) as Record<string, unknown>;
      // Base SOPS secrets must not be duplicated into the override file
      expect(overrideJson.IMMICH_API_KEY).toBeUndefined();
      expect(overrideJson.ADGUARD_USERNAME).toBe('admin');

      // Clearing a key inherited from read-only base marks it null in override so it stays cleared
      const cleared = saveSecrets({ IMMICH_API_KEY: '' }, tmpDir);
      expect(cleared.IMMICH_API_KEY).toBeUndefined();
      expect(cleared.ADGUARD_USERNAME).toBe('admin');
    } finally {
      try {
        fs.chmodSync(primaryFile, 0o600);
      } catch {
        // ignore
      }
      if (prevSecrets === undefined) delete process.env.HOMELAB_SECRETS;
      else process.env.HOMELAB_SECRETS = prevSecrets;
      if (prevOverride === undefined) delete process.env.HOMELAB_SECRETS_OVERRIDE;
      else process.env.HOMELAB_SECRETS_OVERRIDE = prevOverride;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates compose project paths safely and executes stack start/stop via controlDockerStack and /api/stacks/control', async () => {
    const lsRaw = JSON.stringify([
      { Name: 'media-stack', Status: 'running(7)', ConfigFiles: '/DATA/media-stack/docker-compose.yml' },
      { Name: 'bad-stack', Status: 'running(1)', ConfigFiles: '/DATA/bad;rm -rf/docker-compose.yml' },
    ]);
    expect(resolveComposeConfigFiles(lsRaw, 'media-stack')).toEqual([
      '/DATA/media-stack/docker-compose.yml',
    ]);
    expect(() => resolveComposeConfigFiles(lsRaw, 'bad-stack')).toThrow(/Unsafe compose config path/);
    expect(() => resolveComposeConfigFiles(lsRaw, 'missing-stack')).toThrow(/not found/);

    const ran: string[] = [];
    const mockServer: ServerConfig = {
      id: 'home-node',
      name: 'Home',
      hostname: 'home',
      role: 'Media',
      mascot: 'home-kun',
      accent: 'peach',
      os: 'Ubuntu',
      arch: 'x86_64',
      tailscaleIp: '100.64.0.20',
      specs: { cores: 4, cpuModel: 'i5', memoryGb: 16 },
      docker: { mode: 'tcp', host: '100.64.0.20', port: 2375 },
      ssh: { enabled: true, host: '100.64.0.20', username: 'sethi', port: 22 },
      metricsMode: 'ssh-linux',
    };

    const transport = {
      async runCommand(_srv: ServerConfig, command: string) {
        ran.push(command);
        if (command.startsWith('docker compose ls')) return lsRaw;
        return '';
      },
    };

    const stopped = await controlDockerStack(mockServer, 'media-stack', 'stop', transport);
    expect(stopped.action).toBe('stop');
    expect(ran.at(-1)).toContain("--project-directory '/DATA/media-stack'");
    expect(ran.at(-1)).toContain("-f '/DATA/media-stack/docker-compose.yml' stop");

    const started = await controlDockerStack(mockServer, 'media-stack', 'start', transport);
    expect(started.action).toBe('start');
    expect(ran.at(-1)).toContain("-f '/DATA/media-stack/docker-compose.yml' up -d");

    const prevDemo = process.env.DEMO_MODE;
    const prevReadOnly = process.env.READ_ONLY;
    const prevNoAuth = process.env.ALLOW_INSECURE_NO_AUTH;
    const prevConfig = process.env.CONFIG_PATH;
    process.env.DEMO_MODE = 'true';
    process.env.READ_ONLY = 'false';
    process.env.ALLOW_INSECURE_NO_AUTH = 'true';
    delete process.env.CONFIG_PATH;

    const runtime = createAppRuntime();
    const dockerServerId =
      runtime.config.servers.find((s) => s.docker.mode !== 'none')?.id || 'home-node';
    const appHttp = http.createServer(runtime.app);
    await new Promise<void>((resolve) => appHttp.listen(0, '127.0.0.1', resolve));
    const addr = appHttp.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind fail');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const okRes = await fetch(`${base}/api/stacks/control?demo=1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: dockerServerId, stack: 'media-stack', action: 'stop' }),
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { ok: boolean; demoMode: boolean; action: string };
      expect(okBody).toMatchObject({ ok: true, demoMode: true, action: 'stop' });

      const badRes = await fetch(`${base}/api/stacks/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: dockerServerId, stack: 'bad;stack', action: 'stop' }),
      });
      expect(badRes.status).toBe(400);

      process.env.READ_ONLY = 'true';
      const roRes = await fetch(`${base}/api/stacks/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: dockerServerId, stack: 'media-stack', action: 'stop' }),
      });
      expect(roRes.status).toBe(403);
    } finally {
      runtime.telemetry.stop();
      await new Promise<void>((resolve) => appHttp.close(() => resolve()));
      if (prevDemo === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = prevDemo;
      if (prevReadOnly === undefined) delete process.env.READ_ONLY;
      else process.env.READ_ONLY = prevReadOnly;
      if (prevNoAuth === undefined) delete process.env.ALLOW_INSECURE_NO_AUTH;
      else process.env.ALLOW_INSECURE_NO_AUTH = prevNoAuth;
      if (prevConfig === undefined) delete process.env.CONFIG_PATH;
      else process.env.CONFIG_PATH = prevConfig;
    }
  });
});
