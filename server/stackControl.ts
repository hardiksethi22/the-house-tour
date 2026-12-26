// Safe Docker Compose stack start/stop helper for controllable stacks (e.g. media-stack).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ServerConfig } from '../shared/types.js';
import { execSshCommand } from './sshClient.js';

const execFileAsync = promisify(execFile);

const SAFE_POSIX_PATH_RE = /^[/A-Za-z0-9._-]+$/;
const SAFE_STACK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const SAFE_CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export type StackControlAction = 'stop' | 'start';
export type ContainerControlAction = 'stop' | 'start' | 'restart';

export interface ContainerControlResult {
  serverId: string;
  containerNames: string[];
  action: ContainerControlAction;
}

export interface ComposeProjectRecord {
  Name?: string;
  Status?: string;
  ConfigFiles?: string;
}

export interface StackControlResult {
  serverId: string;
  stack: string;
  action: StackControlAction;
  configFiles: string[];
}

export interface StackCommandTransport {
  runCommand: (server: ServerConfig, command: string, timeoutMs: number) => Promise<string>;
  runArgs?: (server: ServerConfig, bin: string, args: string[], timeoutMs: number) => Promise<string>;
}

const defaultTransport: StackCommandTransport = {
  async runCommand(server, command, timeoutMs) {
    if (server.ssh?.enabled) {
      return execSshCommand(server, command, timeoutMs);
    }
    throw new Error(`No SSH transport available for ${server.name}`);
  },
  async runArgs(server, bin, args, timeoutMs) {
    if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
      const { stdout } = await execFileAsync(bin, args, { timeout: timeoutMs });
      return stdout;
    }
    if (server.ssh?.enabled) {
      const cmd = [bin, ...args].map((a) => shellSingleQuote(a)).join(' ');
      return execSshCommand(server, cmd, timeoutMs);
    }
    throw new Error(`No SSH or local shell transport available for ${server.name}`);
  },
};

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

/**
 * Parses `docker compose ls -a --format json` and locates safe compose config file paths for `stack`.
 */
export function resolveComposeConfigFiles(lsJsonRaw: string, stack: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(lsJsonRaw);
  } catch {
    throw new Error('Failed to parse Docker Compose project list');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Unexpected Docker Compose output');
  }
  const match = (parsed as ComposeProjectRecord[]).find(
    (entry) => typeof entry?.Name === 'string' && entry.Name.trim() === stack,
  );
  if (!match || !match.ConfigFiles) {
    throw new Error(`Compose stack '${stack}' not found`);
  }
  const files = match.ConfigFiles.split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (files.length === 0) {
    throw new Error(`Compose stack '${stack}' has no compose file registered`);
  }
  for (const file of files) {
    if (!path.posix.isAbsolute(file) || !SAFE_POSIX_PATH_RE.test(file) || file.includes('..')) {
      throw new Error(`Unsafe compose config path rejected: ${file}`);
    }
  }
  return files;
}

/**
 * Stops (`docker compose stop`) or starts (`docker compose up -d`) a compose stack on the target host.
 */
export async function controlDockerStack(
  server: ServerConfig,
  stack: string,
  action: StackControlAction,
  transport: StackCommandTransport = defaultTransport,
): Promise<StackControlResult> {
  if (!SAFE_STACK_NAME_RE.test(stack)) {
    throw new Error(`Unsafe stack name rejected: ${stack}`);
  }
  const execArgs = transport.runArgs;
  const lsOut = execArgs
    ? await execArgs(server, 'docker', ['compose', 'ls', '-a', '--format', 'json'], 10000)
    : await transport.runCommand(server, 'docker compose ls -a --format json', 10000);
  const configFiles = resolveComposeConfigFiles(lsOut, stack);
  const projectDir = path.posix.dirname(configFiles[0]);
  const envFile = `${projectDir}/.env`;

  if (execArgs) {
    const args = ['compose', '--project-directory', projectDir];
    if (server.metricsMode === 'local-linux' && process.platform === 'linux' && fs.existsSync(envFile)) {
      args.push('--env-file', envFile);
    }
    for (const f of configFiles) args.push('-f', f);
    args.push(...(action === 'stop' ? ['stop'] : ['up', '-d']));
    await execArgs(server, 'docker', args, action === 'stop' ? 30000 : 45000);
  } else {
    const fileFlags = configFiles.map((f) => `-f ${shellSingleQuote(f)}`).join(' ');
    const envSnippet = `[ -r ${shellSingleQuote(envFile)} ] && ENV_FLAG="--env-file "${shellSingleQuote(envFile)} || ENV_FLAG="";`;
    const subCmd = action === 'stop' ? 'stop' : 'up -d';
    const cmd = `${envSnippet} docker compose --project-directory ${shellSingleQuote(projectDir)} $ENV_FLAG ${fileFlags} ${subCmd}`;
    await transport.runCommand(server, cmd, action === 'stop' ? 30000 : 45000);
  }
  return { serverId: server.id, stack, action, configFiles };
}

/**
 * Stops, starts, or restarts one or more named Docker containers on the target host.
 * Uses strict name allowlisting and direct argv execution on local-linux to prevent injection.
 */
export async function controlDockerContainers(
  server: ServerConfig,
  containerNames: string[],
  action: ContainerControlAction,
  transport: StackCommandTransport = defaultTransport,
): Promise<ContainerControlResult> {
  const uniqueNames = Array.from(new Set(containerNames.map((n) => n.trim()).filter(Boolean)));
  if (uniqueNames.length === 0) {
    throw new Error('At least one container name is required');
  }
  for (const name of uniqueNames) {
    if (!SAFE_CONTAINER_NAME_RE.test(name)) {
      throw new Error(`Unsafe container name rejected: ${name}`);
    }
  }
  const timeoutMs = action === 'stop' ? 30000 : action === 'restart' ? 45000 : 30000;
  if (transport.runArgs) {
    await transport.runArgs(server, 'docker', [action, '--', ...uniqueNames], timeoutMs);
  } else {
    const quoted = uniqueNames.map((n) => shellSingleQuote(n)).join(' ');
    await transport.runCommand(server, `docker ${action} -- ${quoted}`, timeoutMs);
  }
  return { serverId: server.id, containerNames: uniqueNames, action };
}
