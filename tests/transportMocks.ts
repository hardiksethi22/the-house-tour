import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import type { SshExecResult } from '../server/sshClient.js';

/** Result shape returned by the mocked `execSshRaw` transport. */
export function sshResult(stdout: string, exitCode: number | null = 0, stderr = ''): SshExecResult {
  return { stdout: Buffer.from(stdout), stderr, exitCode };
}

/** Error shaped like a failed `child_process.execFile` call (missing binary by default). */
export function execFileError(message: string, extra: Record<string, unknown> = { code: 'ENOENT' }): Error {
  return Object.assign(new Error(message), extra);
}

/**
 * Commands that would change host state. Read-only collectors and audits must never send
 * them; remediation text is only ever shown to the operator.
 */
export const MUTATING_COMMAND =
  /\bufw\s+(?:--force\s+)?(?:enable|disable|allow|deny|reload|reset|default)\b|\bsed\s+-i\b|\btee\b|\bsystemctl\s+(?:reload|restart|stop|start|enable|disable)\b|\brm\s|\bmv\s|\bpkill\b|\bkill\s|\bdocker\s+(?:rm|stop|kill|restart|run|exec|update|pull)\b|\breboot\b|\bshutdown\b|\bchmod\b|\bchown\b/;

/** Collects the command argument (index 1) of every call made to an `execSshRaw`-shaped mock. */
export function sentSshCommands(mock: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }): string[] {
  return mock.mock.calls.map((call) => String(call[1]));
}

/** Creates an isolated temp dir for a test and returns it with a cleanup function. */
export function makeTempDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Points the secrets store at empty files inside `dir` and clears any credentials that the
 * developer's environment might provide, so tests only see secrets they set explicitly.
 */
export function isolateSecrets(dir: string, keys: ReadonlyArray<string>): void {
  vi.stubEnv('HOMELAB_SECRETS', path.join(dir, 'secrets.json'));
  vi.stubEnv('HOMELAB_SECRETS_OVERRIDE', path.join(dir, 'secrets.override.json'));
  for (const key of keys) vi.stubEnv(key, '');
}
