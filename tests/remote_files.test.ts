import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SFTPWrapper } from 'ssh2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../shared/types.js';
import type { SshExecResult } from '../server/sshClient.js';
import { makeHomelabConfig, makeServerConfig } from './fixtures.js';
import { MUTATING_COMMAND, sentSshCommands, sshResult } from './transportMocks.js';

// Only the SSH transport is replaced: `withSshSftp` hands the code a fake SFTP session backed by
// an in-memory tree, and `execSshRaw` plays the remote shell for the exec fallback paths.
const mocks = vi.hoisted(() => ({
  execSshRaw: vi.fn<(server: unknown, cmd: string, opts?: { stdinData?: Buffer; timeoutMs?: number }) => Promise<SshExecResult>>(),
  withSshSftp: vi.fn<(server: unknown, fn: (sftp: SFTPWrapper) => Promise<unknown>, timeoutMs?: number) => Promise<unknown>>(),
}));

vi.mock('../server/sshClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshClient.js')>()),
  execSshRaw: mocks.execSshRaw,
  withSshSftp: mocks.withSshSftp,
}));

const {
  downloadServerFile,
  FileExistsError,
  listServerFiles,
  MAX_DIR_ENTRIES,
  NotRegularFileError,
  readServerFile,
  SensitiveFileAccessError,
  uploadServerFile,
} = await import('../server/files.js');

const DIR = 0o040755;
const FILE = 0o100644;
const LINK = 0o120777;
const SOCK = 0o140660;
const FIFO = 0o010644;
const MTIME = 1_700_000_000;
const MTIME_ISO = '2023-11-14T22:13:20.000Z';

interface VNode {
  mode: number;
  data?: Buffer;
  size?: number;
  target?: string;
  longname?: string;
}

type Cb<T> = (err: Error | undefined, value?: T) => void;

function sftpError(message: string, code: number): Error {
  return Object.assign(new Error(message), { code });
}

/** In-memory SFTP server implementing the callback API subset used by server/files.ts. */
class FakeSftp {
  readonly nodes = new Map<string, VNode>([['/', { mode: DIR }]]);
  readonly opened: Array<{ path: string; flags: string; mode?: number }> = [];
  readonly closed: string[] = [];
  readonly written = new Map<string, Buffer[]>();
  readonly denied = new Set<string>();
  readError?: Error;
  writeError?: Error;
  onOpen?: (p: string) => void;
  home = '/home/ops';
  private handles = new Map<string, string>();

  add(p: string, node: VNode): this {
    let dir = path.posix.dirname(p);
    while (!this.nodes.has(dir)) {
      this.nodes.set(dir, { mode: DIR });
      dir = path.posix.dirname(dir);
    }
    this.nodes.set(p, node);
    return this;
  }

  file(p: string, content: string | Buffer, extra: Partial<VNode> = {}): this {
    const data = typeof content === 'string' ? Buffer.from(content) : content;
    return this.add(p, { mode: FILE, data, size: data.length, ...extra });
  }

  private resolve(p: string, depth = 0): string | null {
    let cur = '/';
    for (const part of path.posix.resolve(this.home, p).split('/').filter(Boolean)) {
      cur = path.posix.join(cur, part);
      const node = this.nodes.get(cur);
      if (!node) return null;
      if ((node.mode & 0o170000) === 0o120000) {
        if (depth > 8 || !node.target) return null;
        const next = this.resolve(path.posix.resolve(path.posix.dirname(cur), node.target), depth + 1);
        if (!next) return null;
        cur = next;
      }
    }
    return cur;
  }

  private attrs(node: VNode) {
    return { mode: node.mode, size: node.size ?? node.data?.length ?? 0, mtime: MTIME };
  }

  realpath(p: string, cb: Cb<string>): void {
    if (this.denied.has(p)) return cb(sftpError('Permission denied', 3));
    const resolved = p === '.' ? this.home : this.resolve(p);
    if (!resolved) return cb(sftpError('No such file', 2));
    cb(undefined, resolved);
  }

  readdir(p: string, cb: Cb<Array<{ filename: string; longname: string; attrs: ReturnType<FakeSftp['attrs']> }>>): void {
    if (this.denied.has(p)) return cb(sftpError('Permission denied', 3));
    if (((this.nodes.get(p)?.mode ?? 0) & 0o170000) !== 0o040000) return cb(sftpError('No such file', 2));
    const list = [
      { filename: '.', longname: '', attrs: this.attrs({ mode: DIR }) },
      { filename: '..', longname: '', attrs: this.attrs({ mode: DIR }) },
    ];
    for (const [child, node] of this.nodes) {
      if (child !== '/' && path.posix.dirname(child) === p) {
        list.push({ filename: path.posix.basename(child), longname: node.longname ?? '', attrs: this.attrs(node) });
      }
    }
    cb(undefined, list);
  }

  stat(p: string, cb: Cb<ReturnType<FakeSftp['attrs']>>): void {
    const resolved = this.resolve(p);
    const node = resolved ? this.nodes.get(resolved) : undefined;
    if (!node) return cb(sftpError('No such file', 2));
    cb(undefined, this.attrs(node));
  }

  lstat(p: string, cb: Cb<ReturnType<FakeSftp['attrs']>>): void {
    const node = this.nodes.get(p);
    if (!node) return cb(sftpError('No such file', 2));
    cb(undefined, this.attrs(node));
  }

  open(p: string, flags: string, modeOrCb: number | Cb<Buffer>, maybeCb?: Cb<Buffer>): void {
    const cb = typeof modeOrCb === 'function' ? modeOrCb : (maybeCb as Cb<Buffer>);
    this.opened.push({ path: p, flags, mode: typeof modeOrCb === 'number' ? modeOrCb : undefined });
    this.onOpen?.(p);
    // SFTP v3 servers report an EXCL collision as a generic SSH_FX_FAILURE.
    if (flags.includes('x') && this.nodes.has(p)) return cb(sftpError('Failure', 4));
    const handle = Buffer.from(`h${this.opened.length}`);
    this.handles.set(handle.toString(), p);
    if (flags.startsWith('w')) this.written.set(p, []);
    cb(undefined, handle);
  }

  read(handle: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: (err: Error | undefined, bytesRead?: number) => void): void {
    if (this.readError) return cb(this.readError);
    const data = this.nodes.get(this.handles.get(handle.toString()) ?? '')?.data ?? Buffer.alloc(0);
    cb(undefined, data.copy(buf, off, pos, Math.min(pos + len, data.length)));
  }

  write(handle: Buffer, data: Buffer, off: number, len: number, _pos: number, cb: (err?: Error) => void): void {
    if (this.writeError) return cb(this.writeError);
    this.written.get(this.handles.get(handle.toString()) ?? '')?.push(Buffer.from(data.subarray(off, off + len)));
    cb();
  }

  close(handle: Buffer, cb: () => void): void {
    this.closed.push(handle.toString());
    cb();
  }
}

const cfg = makeHomelabConfig({});
const nas: ServerConfig = makeServerConfig({
  id: 'nas',
  metricsMode: 'ssh-linux',
  ssh: { enabled: true, host: '192.0.2.5', username: 'ops' },
});
const noSsh: ServerConfig = makeServerConfig({ id: 'offline', metricsMode: 'ssh-linux' });

const SFTP_MISSING = new Error('Unable to start subsystem: sftp');

let sftp: FakeSftp;
let allowWrites = false;

function useSftp(): void {
  mocks.withSshSftp.mockImplementation((_server, fn) => fn(sftp as unknown as SFTPWrapper));
}

/** Decodes the base64 path argument embedded in an exec-fallback command. */
function b64Args(cmd: string): string[] {
  return [...cmd.matchAll(/printf '%s' '([A-Za-z0-9+/=]*)' \| base64 -d/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
}

beforeEach(() => {
  sftp = new FakeSftp();
  allowWrites = false;
  vi.stubEnv('ALLOW_SENSITIVE_FILE_READ', '');
  useSftp();
  mocks.execSshRaw.mockRejectedValue(new Error('unexpected exec'));
});

afterEach(() => {
  const commands = sentSshCommands(mocks.execSshRaw);
  const openedForWrite = sftp.opened.filter((o) => o.flags !== 'r');
  const writesAllowed = allowWrites;
  mocks.execSshRaw.mockReset();
  mocks.withSshSftp.mockReset();
  vi.unstubAllEnvs();

  for (const cmd of commands) expect(cmd).not.toMatch(MUTATING_COMMAND);
  if (!writesAllowed) {
    expect(openedForWrite).toEqual([]);
    for (const cmd of commands) expect(cmd).not.toContain('cat >');
  }
});

describe('listServerFiles over SFTP', () => {
  it('lists the SSH home by default with typed, sorted entries', async () => {
    sftp
      .add('/home/ops/projects', { mode: DIR, longname: 'drwxr-x---    2 ops ops 4096 Jan 1 00:00 projects' })
      .file('/home/ops/file10.txt', 'x')
      .file('/home/ops/file2.txt', 'yy')
      .add('/srv/media', { mode: DIR })
      .add('/home/ops/media', { mode: LINK, target: '/srv/media' })
      .add('/home/ops/dangling', { mode: LINK, target: '/nowhere' })
      .add('/home/ops/agent.sock', { mode: SOCK });

    const res = await listServerFiles(cfg, nas);

    expect(res).toMatchObject({ serverId: 'nas', path: '/home/ops', parentPath: '/home', homePath: '/home/ops', source: 'sftp' });
    expect(res.truncated).toBeUndefined();
    expect(res.entries.map((e) => [e.name, e.kind, e.isDir, e.permissions])).toEqual([
      ['media', 'symlink', true, 'lrwxrwxrwx'],
      ['projects', 'dir', true, 'drwxr-x---'],
      ['agent.sock', 'other', false, '?rw-rw----'],
      ['dangling', 'symlink', false, 'lrwxrwxrwx'],
      ['file2.txt', 'file', false, '-rw-r--r--'],
      ['file10.txt', 'file', false, '-rw-r--r--'],
    ]);
    expect(res.entries.find((e) => e.name === 'file2.txt')).toMatchObject({ path: '/home/ops/file2.txt', size: 2, modifiedAt: MTIME_ISO });
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });

  it('normalises traversal in the requested path and canonicalises symlinked directories', async () => {
    sftp.add('/srv/data', { mode: DIR }).add('/srv/current', { mode: LINK, target: 'data' }).file('/srv/data/a.txt', 'a');
    const res = await listServerFiles(cfg, nas, '/srv/../srv/./current');
    expect(res.path).toBe('/srv/data');
    expect(res.entries.map((e) => e.path)).toEqual(['/srv/data/a.txt']);
  });

  it('caps huge directories and reports the true total', async () => {
    sftp.add('/big', { mode: DIR });
    for (let i = 0; i < MAX_DIR_ENTRIES + 3; i++) sftp.file(`/big/f${i}`, '');
    const res = await listServerFiles(cfg, nas, '/big');
    // readdir also returns "." and "..", which count towards the raw cap.
    expect(res.truncated).toBe(true);
    expect(res.totalEntries).toBe(MAX_DIR_ENTRIES + 5);
    expect(res.entries).toHaveLength(MAX_DIR_ENTRIES - 2);
  });

  it.each([
    ['permission denied', () => sftp.denied.add('/root'), '/root', 'Permission denied (/root) on nas'],
    ['missing directory', () => undefined, '/does/not/exist', 'Path not found (/does/not/exist) on nas'],
  ])('maps %s to an operator-readable error', async (_label, arrange, target, message) => {
    arrange();
    await expect(listServerFiles(cfg, nas, target)).rejects.toThrow(message);
  });

  it('does not retry over exec when SFTP times out or SSH auth fails', async () => {
    mocks.withSshSftp.mockRejectedValueOnce(new Error('SFTP operation timed out after 7500ms on nas'));
    await expect(listServerFiles(cfg, nas, '/srv')).rejects.toThrow(
      'Stale mount or timeout (/srv) on nas: SFTP operation timed out after 7500ms on nas',
    );
    mocks.withSshSftp.mockRejectedValueOnce(new Error('All configured authentication methods failed'));
    await expect(listServerFiles(cfg, nas, '/srv')).rejects.toThrow(
      'SSH unreachable on nas: All configured authentication methods failed',
    );
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });

  it('refuses hosts without a filesystem transport and serves demo listings without SSH', async () => {
    await expect(listServerFiles(cfg, noSsh, '/')).rejects.toThrow('No filesystem transport available for offline');
    await expect(listServerFiles(cfg, { ...nas, ssh: { ...nas.ssh!, enabled: false } }, '/')).rejects.toThrow(
      'No filesystem transport available for nas',
    );
    const demo = await listServerFiles(cfg, nas, '/', true);
    expect(demo.source).toBe('demo');
    expect(mocks.withSshSftp).not.toHaveBeenCalled();
  });
});

describe('listServerFiles exec fallback when the SFTP subsystem is missing', () => {
  beforeEach(() => {
    mocks.withSshSftp.mockRejectedValue(SFTP_MISSING);
  });

  it('parses the python JSON listing and passes hostile paths only as base64', async () => {
    const hostile = "/srv/it's $(reboot)";
    mocks.execSshRaw.mockResolvedValueOnce(
      sshResult(
        `__HOME__/home/ops\n__JSON__${JSON.stringify({
          path: hostile,
          entries: [
            { name: 'z.txt', path: `${hostile}/z.txt`, kind: 'file', isDir: false, size: 3, modifiedAt: MTIME_ISO, permissions: '-rw-r--r--' },
            { name: 'a', path: `${hostile}/a`, kind: 'dir', isDir: true, size: 0, modifiedAt: MTIME_ISO, permissions: 'drwxr-xr-x' },
          ],
        })}\n`,
      ),
    );

    const res = await listServerFiles(cfg, nas, hostile);
    const [cmd] = sentSshCommands(mocks.execSshRaw);
    expect(cmd).not.toContain('$(reboot)');
    expect(b64Args(cmd)).toEqual([hostile]);
    expect(res).toMatchObject({ path: hostile, homePath: '/home/ops', parentPath: '/srv', source: 'ssh' });
    expect(res.entries.map((e) => e.name)).toEqual(['a', 'z.txt']);
  });

  it('falls back to parsing `ls -la` when python3 is unavailable', async () => {
    mocks.execSshRaw.mockResolvedValueOnce(
      sshResult(
        [
          '__HOME__/home/ops',
          '__PATH__/srv/data',
          'total 12',
          'drwxr-xr-x 2 ops ops 4096 Jan  1 00:00 .',
          'drwxr-xr-x 5 ops ops 4096 Jan  1 00:00 ..',
          'drwxr-xr-x 2 ops ops 4096 Jan  1 00:00 sub dir',
          '-rw-r--r-- 1 ops ops 12 Jan  1 00:00 notes.txt',
          'lrwxrwxrwx 1 ops ops 9 Jan  1 00:00 current -> /srv/v2',
          'srw-rw---- 1 ops ops 0 Jan  1 00:00 app.sock',
          'ls: cannot open directory: garbage that is not an ls line',
          '',
        ].join('\n'),
      ),
    );

    const res = await listServerFiles(cfg, nas, '~');
    expect(b64Args(sentSshCommands(mocks.execSshRaw)[0])).toEqual(['~']);
    expect(res.path).toBe('/srv/data');
    expect(res.entries.map((e) => [e.name, e.kind, e.size, e.linkTarget ?? null])).toEqual([
      ['sub dir', 'dir', 4096, null],
      ['app.sock', 'other', 0, null],
      ['current', 'symlink', 9, '/srv/v2'],
      ['notes.txt', 'file', 12, null],
    ]);
    expect(res.entries[3].path).toBe('/srv/data/notes.txt');
  });

  it('surfaces remote listing failures with classification', async () => {
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('__HOME__/home/ops\n', 2, "ls: cannot access '/srv/x': Permission denied"));
    await expect(listServerFiles(cfg, nas, '/srv/x')).rejects.toThrow('Permission denied (/srv/x) on nas');

    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 1, ''));
    await expect(listServerFiles(cfg, nas, '/srv/x')).rejects.toThrow('Failed to list /srv/x (exit 1)');
  });
});

describe('readServerFile over SFTP', () => {
  it('previews a text file from its canonical path', async () => {
    sftp.file('/etc/app/app.yaml', 'port: 8080\n').add('/home/ops/app.yaml', { mode: LINK, target: '/etc/app/app.yaml' });
    const res = await readServerFile(cfg, nas, '/home/ops/app.yaml');
    expect(res).toMatchObject({
      path: '/etc/app/app.yaml',
      name: 'app.yaml',
      size: 11,
      modifiedAt: MTIME_ISO,
      mimeType: 'text/yaml; charset=utf-8',
      isBinary: false,
      isImage: false,
      tooLargeToPreview: false,
      isSensitive: false,
      content: 'port: 8080\n',
      source: 'sftp',
    });
    expect(sftp.opened).toEqual([{ path: '/etc/app/app.yaml', flags: 'r', mode: undefined }]);
    expect(sftp.closed).toHaveLength(1);
  });

  it('reads multi-chunk files completely and stops at the preview cap', async () => {
    const body = Buffer.alloc(150_000, 'a');
    sftp.file('/srv/big.log', body);
    const res = await readServerFile(cfg, nas, '/srv/big.log');
    expect(res.content).toHaveLength(150_000);
  });

  it('denies sensitive files by name before touching the transport', async () => {
    await expect(readServerFile(cfg, nas, '/home/ops/.env')).rejects.toBeInstanceOf(SensitiveFileAccessError);
    await expect(readServerFile(cfg, nas, '/home/ops/.ssh/id_ed25519')).rejects.toMatchObject({ statusCode: 403 });
    await expect(readServerFile(cfg, nas, '/home/ops/.env', true)).rejects.toBeInstanceOf(SensitiveFileAccessError);
    expect(mocks.withSshSftp).not.toHaveBeenCalled();
  });

  it('denies innocuous-looking symlinks whose canonical target is sensitive', async () => {
    sftp.file('/home/ops/.ssh/id_ed25519', 'PRIVATE KEY').add('/srv/share/readme.txt', { mode: LINK, target: '/home/ops/.ssh/id_ed25519' });
    await expect(readServerFile(cfg, nas, '/srv/share/readme.txt')).rejects.toThrow(
      'Access denied for sensitive file (id_ed25519)',
    );
    await expect(downloadServerFile(cfg, nas, '/srv/share/readme.txt')).rejects.toBeInstanceOf(SensitiveFileAccessError);
    expect(sftp.opened).toEqual([]);
  });

  it('allows sensitive files only when explicitly enabled, and labels them', async () => {
    vi.stubEnv('ALLOW_SENSITIVE_FILE_READ', 'true');
    sftp.file('/srv/app/.env', 'TOKEN=abc');
    const res = await readServerFile(cfg, nas, '/srv/app/.env');
    expect(res).toMatchObject({ isSensitive: true, content: 'TOKEN=abc' });
  });

  it('rejects directories and special files without opening them', async () => {
    sftp.add('/srv/dir', { mode: DIR }).add('/srv/pipe', { mode: FIFO }).add('/dev/zero', { mode: 0o020666 });
    await expect(readServerFile(cfg, nas, '/srv/dir')).rejects.toThrow('Cannot preview a directory');
    await expect(readServerFile(cfg, nas, '/srv/pipe')).rejects.toBeInstanceOf(NotRegularFileError);
    await expect(downloadServerFile(cfg, nas, '/dev/zero')).rejects.toMatchObject({ statusCode: 400, code: 'ERR_NOT_REGULAR_FILE' });
    expect(sftp.opened).toEqual([]);
  });

  it('applies separate text and image preview caps without reading oversize files', async () => {
    sftp
      .add('/srv/huge.log', { mode: FILE, size: 2 * 1024 * 1024 + 1 })
      .add('/srv/huge.png', { mode: FILE, size: 10 * 1024 * 1024 + 1 })
      .file('/srv/photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), { size: 5 * 1024 * 1024 });

    expect(await readServerFile(cfg, nas, '/srv/huge.log')).toMatchObject({
      tooLargeToPreview: true,
      previewLimitBytes: 2 * 1024 * 1024,
      mimeType: 'text/plain; charset=utf-8',
      isBinary: false,
    });
    expect(await readServerFile(cfg, nas, '/srv/huge.png')).toMatchObject({
      tooLargeToPreview: true,
      previewLimitBytes: 10 * 1024 * 1024,
      mimeType: 'image/png',
      isImage: true,
    });
    const photo = await readServerFile(cfg, nas, '/srv/photo.png');
    expect(photo).toMatchObject({ tooLargeToPreview: false, isImage: true, isBinary: true, content: undefined });
    expect(sftp.opened.map((o) => o.path)).toEqual(['/srv/photo.png']);
  });

  it('classifies binary content and empty files', async () => {
    sftp.file('/srv/blob', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01])).file('/srv/empty.txt', '');
    expect(await readServerFile(cfg, nas, '/srv/blob')).toMatchObject({
      isBinary: true,
      mimeType: 'application/octet-stream',
      content: undefined,
    });
    expect(await readServerFile(cfg, nas, '/srv/empty.txt')).toMatchObject({ size: 0, content: '' });
    expect(sftp.opened.map((o) => o.path)).toEqual(['/srv/blob']);
  });

  it('closes the handle and classifies a mid-read failure', async () => {
    sftp.file('/srv/a.txt', 'abc');
    sftp.readError = sftpError('Permission denied', 3);
    await expect(readServerFile(cfg, nas, '/srv/a.txt')).rejects.toThrow('Permission denied (/srv/a.txt) on nas');
    expect(sftp.closed).toHaveLength(1);
  });

  it('reports a missing file and does not fall back on timeouts', async () => {
    await expect(readServerFile(cfg, nas, '/srv/missing.txt')).rejects.toThrow('Path not found (/srv/missing.txt) on nas');
    mocks.withSshSftp.mockRejectedValueOnce(Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' }));
    await expect(readServerFile(cfg, nas, '/srv/a.txt')).rejects.toThrow('Stale mount or timeout (/srv/a.txt) on nas: read ETIMEDOUT');
    await expect(readServerFile(cfg, noSsh, '/srv/a.txt')).rejects.toThrow('No filesystem transport available for offline');
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });
});

describe('readServerFile / downloadServerFile exec fallback', () => {
  beforeEach(() => {
    mocks.withSshSftp.mockRejectedValue(SFTP_MISSING);
  });

  function remoteShell(canonical: string, readOutput: SshExecResult): void {
    mocks.execSshRaw.mockImplementation(async (_server, cmd) => {
      if (cmd.includes('Unable to resolve canonical path')) return sshResult(`${canonical}\n`);
      return readOutput;
    });
  }

  it('reads through base64 over exec and reassembles wrapped output', async () => {
    const text = 'line one\n'.repeat(20);
    const wrapped = Buffer.from(text).toString('base64').replace(/(.{76})/g, '$1\n');
    remoteShell('/srv/notes.md', sshResult(`__SIZE__${text.length}\n${wrapped}\n`));

    const res = await readServerFile(cfg, nas, '/srv/link.md');
    expect(res).toMatchObject({ path: '/srv/notes.md', size: text.length, content: text, source: 'ssh', mimeType: 'text/markdown; charset=utf-8' });
    const [realpathCmd, readCmd] = sentSshCommands(mocks.execSshRaw);
    expect(b64Args(realpathCmd)).toEqual(['/srv/link.md']);
    expect(b64Args(readCmd)).toEqual(['/srv/notes.md']);
    expect(readCmd).toContain(`-le ${2 * 1024 * 1024}`);
  });

  it('reports oversize files over exec without transferring them', async () => {
    remoteShell('/srv/huge.log', sshResult(`__SIZE__${3 * 1024 * 1024}\n`));
    const res = await readServerFile(cfg, nas, '/srv/huge.log');
    expect(res).toMatchObject({ tooLargeToPreview: true, source: 'ssh', size: 3 * 1024 * 1024 });
    expect(res.content).toBeUndefined();
  });

  it('denies a sensitive canonical target resolved over exec', async () => {
    remoteShell('/home/ops/.ssh/id_rsa', sshResult('should never be read'));
    await expect(readServerFile(cfg, nas, '/srv/innocent.txt')).rejects.toBeInstanceOf(SensitiveFileAccessError);
    await expect(downloadServerFile(cfg, nas, '/srv/innocent.txt')).rejects.toBeInstanceOf(SensitiveFileAccessError);
    expect(sentSshCommands(mocks.execSshRaw).every((c) => c.includes('Unable to resolve canonical path'))).toBe(true);
  });

  it('surfaces remote resolution and read errors', async () => {
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 21, 'Cannot read or download a directory'));
    await expect(readServerFile(cfg, nas, '/srv')).rejects.toThrow('Cannot read or download a directory');

    mocks.execSshRaw.mockResolvedValueOnce(sshResult('   ', 0));
    await expect(readServerFile(cfg, nas, '/srv/x')).rejects.toThrow('Unable to resolve canonical path for /srv/x');

    mocks.execSshRaw
      .mockResolvedValueOnce(sshResult('/srv/gone.txt'))
      .mockResolvedValueOnce(sshResult('', 2, 'File not found: /srv/gone.txt'));
    await expect(readServerFile(cfg, nas, '/srv/gone.txt')).rejects.toThrow('File not found: /srv/gone.txt');

    mocks.execSshRaw
      .mockResolvedValueOnce(sshResult('/srv/locked.txt'))
      .mockResolvedValueOnce(sshResult('', 1, 'cat: /srv/locked.txt: Permission denied'));
    await expect(readServerFile(cfg, nas, '/srv/locked.txt')).rejects.toThrow('Permission denied (/srv/locked.txt) on nas');
  });

  it('downloads raw bytes over exec and enforces the remote size guard', async () => {
    const bytes = Buffer.from([0, 1, 2, 3, 255]);
    remoteShell('/srv/blob.bin', { stdout: bytes, stderr: '', exitCode: 0 });
    const dl = await downloadServerFile(cfg, nas, '/srv/blob.bin');
    expect(dl).toEqual({ name: 'blob.bin', mimeType: 'application/octet-stream', data: bytes });
    expect(sentSshCommands(mocks.execSshRaw)[1]).toContain(`-gt ${25 * 1024 * 1024}`);

    remoteShell('/srv/huge.iso', sshResult('', 27, 'File exceeds download size limit'));
    await expect(downloadServerFile(cfg, nas, '/srv/huge.iso')).rejects.toThrow('File exceeds download size limit');
  });
});

describe('downloadServerFile over SFTP', () => {
  it('downloads regular files and enforces the 25 MB cap before reading', async () => {
    sftp.file('/srv/report.json', '{"ok":true}').add('/srv/huge.tar', { mode: FILE, size: 25 * 1024 * 1024 + 1 }).file('/srv/empty', '');
    expect(await downloadServerFile(cfg, nas, '/srv/report.json')).toEqual({
      name: 'report.json',
      mimeType: 'application/json; charset=utf-8',
      data: Buffer.from('{"ok":true}'),
    });
    await expect(downloadServerFile(cfg, nas, '/srv/huge.tar')).rejects.toThrow('File exceeds 25 MB download limit');
    expect((await downloadServerFile(cfg, nas, '/srv/empty')).data).toHaveLength(0);
    expect(sftp.opened.map((o) => o.path)).toEqual(['/srv/report.json']);
  });

  it('rejects directories, unknown hosts and sensitive names', async () => {
    sftp.add('/srv/dir', { mode: DIR });
    await expect(downloadServerFile(cfg, nas, '/srv/dir')).rejects.toThrow('Cannot download a directory');
    await expect(downloadServerFile(cfg, noSsh, '/srv/a')).rejects.toThrow('No filesystem transport available for offline');
    await expect(downloadServerFile(cfg, nas, '/home/ops/.kube/config')).rejects.toBeInstanceOf(SensitiveFileAccessError);
    await expect(downloadServerFile(cfg, nas, '/home/ops/.kube/config', true)).rejects.toBeInstanceOf(SensitiveFileAccessError);
  });
});

describe('uploadServerFile', () => {
  beforeEach(() => {
    allowWrites = true;
  });

  it('writes into the SSH home in chunks with 0644 permissions', async () => {
    sftp.add('/home/ops', { mode: DIR });
    const data = Buffer.alloc(150_000, 7);
    const res = await uploadServerFile(cfg, nas, '~', 'backup.bin', data);

    expect(res).toEqual({ path: '/home/ops/backup.bin', name: 'backup.bin', size: 150_000, source: 'sftp' });
    expect(sftp.opened).toEqual([{ path: '/home/ops/backup.bin', flags: 'wx', mode: 0o644 }]);
    const chunks = sftp.written.get('/home/ops/backup.bin') ?? [];
    expect(chunks.map((c) => c.length)).toEqual([65_536, 65_536, 18_928]);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
    expect(sftp.closed).toHaveLength(1);
  });

  it('refuses to replace an existing file unless overwrite is explicitly requested', async () => {
    sftp.file('/srv/up/existing.txt', 'old');

    const refused = await uploadServerFile(cfg, nas, '/srv/up', 'existing.txt', Buffer.from('new')).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(FileExistsError);
    expect(refused).toMatchObject({
      statusCode: 409,
      code: 'ERR_FILE_EXISTS',
      message: 'A file named existing.txt already exists (/srv/up/existing.txt)',
    });
    expect(sftp.opened).toEqual([]);

    const replaced = await uploadServerFile(cfg, nas, '/srv/up', 'existing.txt', Buffer.from('new'), false, { overwrite: true });
    expect(replaced.path).toBe('/srv/up/existing.txt');
    expect(sftp.opened).toEqual([{ path: '/srv/up/existing.txt', flags: 'w', mode: 0o644 }]);
    expect(Buffer.concat(sftp.written.get('/srv/up/existing.txt') ?? []).toString()).toBe('new');
  });

  it('never replaces symlinks or directories, even with overwrite', async () => {
    sftp.add('/srv/up/link.txt', { mode: LINK, target: '/etc/passwd' }).add('/srv/up/folder', { mode: DIR });

    for (const overwrite of [false, true]) {
      await expect(uploadServerFile(cfg, nas, '/srv/up', 'link.txt', Buffer.from('x'), false, { overwrite })).rejects.toThrow(
        'Refusing to overwrite symlink (/srv/up/link.txt)',
      );
      await expect(uploadServerFile(cfg, nas, '/srv/up', 'folder', Buffer.from('x'), false, { overwrite })).rejects.toThrow(
        'A directory with that name already exists (/srv/up/folder)',
      );
    }
    expect(sftp.opened).toEqual([]);
  });

  it('opens with EXCL so a file created after the existence check is not clobbered', async () => {
    sftp.add('/srv/up', { mode: DIR });
    sftp.onOpen = (p) => sftp.file(p, 'raced in');

    await expect(uploadServerFile(cfg, nas, '/srv/up', 'late.txt', Buffer.from('mine'))).rejects.toBeInstanceOf(FileExistsError);
    expect(sftp.opened).toEqual([{ path: '/srv/up/late.txt', flags: 'wx', mode: 0o644 }]);
    expect(sftp.nodes.get('/srv/up/late.txt')?.data?.toString()).toBe('raced in');
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });

  it('does not mistake an existing file under an sftp-named path for a missing SFTP subsystem', async () => {
    sftp.file('/srv/sftp/drop.txt', 'old');
    await expect(uploadServerFile(cfg, nas, '/srv/sftp', 'drop.txt', Buffer.from('x'))).rejects.toBeInstanceOf(FileExistsError);
    expect(mocks.execSshRaw).not.toHaveBeenCalled();
  });

  it('writes into the canonical directory and rejects non-directory destinations', async () => {
    sftp.add('/data/inbox', { mode: DIR }).add('/srv/inbox', { mode: LINK, target: '/data/inbox' }).file('/srv/file.txt', 'x');
    expect((await uploadServerFile(cfg, nas, '/srv/../srv/inbox', 'a.txt', Buffer.from('a'))).path).toBe('/data/inbox/a.txt');
    await expect(uploadServerFile(cfg, nas, '/srv/file.txt', 'a.txt', Buffer.from('a'))).rejects.toThrow(
      'Upload destination is not a directory (/srv/file.txt)',
    );
  });

  it('validates the request before any transport is used', async () => {
    await expect(uploadServerFile(cfg, nas, '/srv', 'a.txt', Buffer.from('a'), true)).rejects.toThrow(
      'File uploads are disabled in Demo Mode',
    );
    for (const bad of ['../evil', 'a/b', '..', ' ', 'nul\u0000.txt']) {
      await expect(uploadServerFile(cfg, nas, '/srv', bad, Buffer.from('a'))).rejects.toThrow('Invalid upload filename');
    }
    await expect(uploadServerFile(cfg, nas, '/srv', 'big.bin', Buffer.alloc(25 * 1024 * 1024 + 1))).rejects.toThrow(
      'File exceeds 25 MB upload limit',
    );
    await expect(uploadServerFile(cfg, noSsh, '/srv', 'a.txt', Buffer.from('a'))).rejects.toThrow(
      'No writable filesystem transport available for offline',
    );
    expect(mocks.withSshSftp).not.toHaveBeenCalled();
  });

  it('closes the handle and classifies write failures', async () => {
    sftp.add('/srv/ro', { mode: DIR });
    sftp.writeError = sftpError('Permission denied', 3);
    await expect(uploadServerFile(cfg, nas, '/srv/ro', 'a.txt', Buffer.from('a'))).rejects.toThrow(
      'Permission denied (/srv/ro) on nas',
    );
    expect(sftp.closed).toHaveLength(1);
  });

  it('falls back to an exec upload that streams data via stdin and base64-encodes names', async () => {
    mocks.withSshSftp.mockRejectedValue(SFTP_MISSING);
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('__DEST__/srv/up/$(reboot).txt\n'));
    const data = Buffer.from('payload');
    const res = await uploadServerFile(cfg, nas, '/srv/up', '$(reboot).txt', data);

    expect(res).toEqual({ path: '/srv/up/$(reboot).txt', name: '$(reboot).txt', size: 7, source: 'ssh' });
    const [, cmd, opts] = mocks.execSshRaw.mock.calls[0];
    expect(b64Args(cmd)).toEqual(['/srv/up', '$(reboot).txt']);
    expect(cmd).not.toContain('$(reboot)');
    expect(opts?.stdinData).toBe(data);

    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 22, 'Refusing to overwrite symlink'));
    await expect(uploadServerFile(cfg, nas, '/srv/up', 'link', data)).rejects.toThrow('Refusing to overwrite symlink');
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 2, 'Directory not found: /srv/nope'));
    await expect(uploadServerFile(cfg, nas, '/srv/nope', 'a', data)).rejects.toThrow('Directory not found: /srv/nope');
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 1, 'sh: cannot create /srv/ro/a: Permission denied'));
    await expect(uploadServerFile(cfg, nas, '/srv/ro', 'a', data)).rejects.toThrow('Permission denied (/srv/ro) on nas');
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 0));
    expect((await uploadServerFile(cfg, nas, '/srv/up', 'quiet.txt', data)).path).toBe('/srv/up/quiet.txt');
  });

  it('passes the overwrite decision to the exec fallback and maps collisions to FileExistsError', async () => {
    mocks.withSshSftp.mockRejectedValue(SFTP_MISSING);
    const data = Buffer.from('payload');

    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 17, '__EXISTS__/srv/up/a.txt'));
    await expect(uploadServerFile(cfg, nas, '/srv/up', 'a.txt', data)).rejects.toMatchObject({
      name: 'FileExistsError',
      message: 'A file named a.txt already exists (/srv/up/a.txt)',
    });
    expect(mocks.execSshRaw.mock.calls[0][1]).toMatch(/ _ "\$D" "\$N" 0$/);

    // noclobber losing the race surfaces as the shell's own "File exists" diagnostic.
    mocks.execSshRaw.mockResolvedValueOnce(sshResult('', 2, 'sh: 1: cannot create /srv/up/b.txt: File exists'));
    await expect(uploadServerFile(cfg, nas, '/srv/up', 'b.txt', data)).rejects.toMatchObject({
      name: 'FileExistsError',
      message: 'A file named b.txt already exists (/srv/up/b.txt)',
    });

    mocks.execSshRaw.mockResolvedValueOnce(sshResult('__DEST__/srv/up/a.txt\n'));
    expect((await uploadServerFile(cfg, nas, '/srv/up', 'a.txt', data, false, { overwrite: true })).path).toBe('/srv/up/a.txt');
    expect(mocks.execSshRaw.mock.calls[2][1]).toMatch(/ _ "\$D" "\$N" 1$/);
  });

  it.skipIf(process.platform === 'win32')('exec fallback script keeps existing files under a real POSIX shell', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'house-tour-upload-'));
    try {
      fs.writeFileSync(path.join(dir, 'keep.txt'), 'original');
      mocks.withSshSftp.mockRejectedValue(SFTP_MISSING);
      mocks.execSshRaw.mockImplementation(async (_server: unknown, cmd: string, opts?: { stdinData?: Buffer }) => {
        const run = spawnSync('sh', ['-c', cmd], { input: opts?.stdinData, env: { ...process.env, HOME: dir } });
        return { stdout: run.stdout, stderr: run.stderr.toString('utf8'), exitCode: run.status };
      });

      await expect(uploadServerFile(cfg, nas, dir, 'keep.txt', Buffer.from('clobbered'))).rejects.toBeInstanceOf(FileExistsError);
      expect(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8')).toBe('original');

      const created = await uploadServerFile(cfg, nas, dir, 'new $(id).txt', Buffer.from('fresh'));
      expect(created.source).toBe('ssh');
      expect(fs.readFileSync(path.join(dir, 'new $(id).txt'), 'utf8')).toBe('fresh');

      await uploadServerFile(cfg, nas, dir, 'keep.txt', Buffer.from('replaced'), false, { overwrite: true });
      expect(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8')).toBe('replaced');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
