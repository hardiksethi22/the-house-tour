import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { AuditLayerId, ServerConfig } from '../../../shared/types.js';
import { execSshRaw } from '../../sshClient.js';

const execFileAsync = promisify(execFile);

export interface NodeExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  transport: 'local' | 'ssh';
}

export function getAuditLayerForNode(server: ServerConfig): AuditLayerId {
  const hint = `${server.id} ${server.name} ${server.role}`.toLowerCase();
  if (
    server.metricsMode === 'local-linux' ||
    /\b(cloud|oci|vps|aws|gcp|azure|hetzner)\b/.test(hint)
  ) {
    return 'cloud-edge';
  }
  return 'home-lan';
}

export function resolveHostfsFilePath(hostPath: string): string | null {
  if (process.platform !== 'linux') return null;
  const hostfsCandidate = `/hostfs${hostPath.startsWith('/') ? hostPath : `/${hostPath}`}`;
  if (fs.existsSync('/hostfs/etc') && fs.existsSync(hostfsCandidate)) {
    return hostfsCandidate;
  }
  if (!fs.existsSync('/hostfs/etc') && fs.existsSync(hostPath)) {
    return hostPath;
  }
  return null;
}

export async function execReadOnlyOnNode(
  server: ServerConfig,
  command: string,
  timeoutMs = 5500,
): Promise<NodeExecResult> {
  if (server.metricsMode === 'local-linux' && process.platform === 'linux') {
    try {
      const { stdout, stderr } = await execFileAsync('sh', ['-c', command], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      return { stdout, stderr, exitCode: 0, transport: 'local' };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; code?: number | null };
      if (e.stdout !== undefined || e.stderr !== undefined) {
        return {
          stdout: e.stdout || '',
          stderr: e.stderr || '',
          exitCode: typeof e.code === 'number' ? e.code : 1,
          transport: 'local',
        };
      }
      // Fallback to SSH if local sh failed unexpectedly and SSH is configured
      if (!server.ssh?.enabled) throw err;
    }
  }

  if (server.ssh?.enabled && server.ssh.host) {
    const res = await execSshRaw(server, command, {
      timeoutMs,
      allowNonZero: true,
    });
    return {
      stdout: res.stdout.toString('utf8'),
      stderr: res.stderr,
      exitCode: res.exitCode,
      transport: 'ssh',
    };
  }

  throw new Error(`No local Linux or SSH transport available for ${server.id}`);
}
