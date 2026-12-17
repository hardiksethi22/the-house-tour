import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Spawns the real entrypoint so the operator-facing output (not just the thrown error) is verified.
const ENTRY = path.resolve('server/index.ts');
const EXAMPLE_CONFIG = path.resolve('config/config.example.yaml');

let dir: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tht-startup-'));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function startServer(env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', ENTRY], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: dir,
        HOST: '127.0.0.1',
        HOMELAB_SECRETS: path.join(dir, 'secrets.json'),
        AUDIT_DATA_DIR: dir,
        ...env,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server did not exit; stderr:\n${stderr}`));
    }, 15_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

function writeConfig(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
}

const STACK_FRAME = /^\s+at\s/m;

describe('startup failures are actionable and exit cleanly', () => {
  it('reports YAML syntax errors with file and position, without a stack trace', async () => {
    const config = writeConfig('broken.yaml', 'nodes:\n  - id: a\n    name: [unclosed\n');
    const { code, stderr } = await startServer({ CONFIG_PATH: config, PORT: '0' });
    expect(code).toBe(1);
    expect(stderr).toContain(`Configuration error: Invalid YAML in ${config}`);
    expect(stderr).toMatch(/\(\d+:\d+\)/);
    expect(stderr).toContain('docs/configuration.md');
    expect(stderr).not.toMatch(STACK_FRAME);
  });

  it('lists each schema violation on its own line with its config path', async () => {
    const config = writeConfig(
      'invalid.yaml',
      [
        'nodes:',
        '  - id: n1',
        '    name: node-1',
        '    host: 100.64.0.10',
        'services:',
        '  - id: s1',
        '    name: S1',
        '    serverId: n1',
        '    category: Media',
        '    url: javascript:alert(1)',
        '',
      ].join('\n'),
    );
    const { code, stderr } = await startServer({ CONFIG_PATH: config, PORT: '0' });
    expect(code).toBe(1);
    expect(stderr).toContain(`Invalid configuration in ${config}:`);
    expect(stderr).toMatch(/\n {2}- services\.0\.category: /);
    expect(stderr).toMatch(/\n {2}- services\.0\.url: /);
    expect(stderr).not.toMatch(STACK_FRAME);
  });

  it('names a missing CONFIG_PATH', async () => {
    const missing = path.join(dir, 'nope.yaml');
    const { code, stderr } = await startServer({ CONFIG_PATH: missing, PORT: '0' });
    expect(code).toBe(1);
    expect(stderr).toContain(`Config file not found at CONFIG_PATH / HOMELAB_CONFIG: ${missing}`);
    expect(stderr).not.toMatch(STACK_FRAME);
  });

  it('explains an occupied port instead of crashing on an unhandled error event', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const { code, stderr } = await startServer({
        CONFIG_PATH: EXAMPLE_CONFIG,
        DEMO_MODE: 'true',
        PORT: String(port),
      });
      expect(code).toBe(1);
      expect(stderr).toContain(`127.0.0.1:${port} is already in use`);
      expect(stderr).not.toMatch(STACK_FRAME);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('refuses an unauthenticated live non-loopback bind with a single clear line', async () => {
    const { code, stderr } = await startServer({
      CONFIG_PATH: EXAMPLE_CONFIG,
      DEMO_MODE: 'false',
      HOST: '0.0.0.0',
      PORT: '0',
    });
    expect(code).toBe(1);
    expect(stderr).toMatch(/\[homelab-dashboard\] Refusing to start: /);
    expect(stderr).not.toMatch(STACK_FRAME);
  });
});
