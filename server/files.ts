import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SFTPWrapper, Stats } from 'ssh2';
import type {
  FileEntry,
  FileListResponse,
  FileReadResponse,
  HomelabConfig,
  ServerConfig,
} from '../shared/types.js';
import { buildDemoFileList, buildDemoFileRead, buildDemoRawFile } from './demoData.js';
import { execSshRaw, withSshSftp } from './sshClient.js';

export const MAX_PREVIEW_BYTES = 256 * 1024;
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const RASTER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.conf': 'text/plain; charset=utf-8',
  '.env': 'text/plain; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/typescript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

const PY_LIST_B64 = Buffer.from(
  [
    'import json, os, stat, sys',
    'from datetime import datetime, timezone',
    't = os.path.abspath(sys.argv[1])',
    'entries = []',
    'for name in os.listdir(t):',
    '    p = os.path.join(t, name)',
    '    try:',
    '        st = os.lstat(p)',
    '        mode = st.st_mode',
    '        is_dir = stat.S_ISDIR(mode)',
    '        is_link = stat.S_ISLNK(mode)',
    '        kind = "dir" if is_dir else ("symlink" if is_link else ("file" if stat.S_ISREG(mode) else "other"))',
    '        link_target = None',
    '        if is_link:',
    '            try:',
    '                link_target = os.readlink(p)',
    '                is_dir = stat.S_ISDIR(os.stat(p).st_mode)',
    '            except OSError:',
    '                is_dir = False',
    '        entries.append({',
    '            "name": name,',
    '            "path": p,',
    '            "kind": kind,',
    '            "isDir": is_dir,',
    '            "size": st.st_size,',
    '            "modifiedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),',
    '            "permissions": stat.filemode(mode),',
    '            "linkTarget": link_target,',
    '        })',
    '    except OSError:',
    '        pass',
    'print("__JSON__" + json.dumps({"path": t, "entries": entries}))',
  ].join('\n'),
  'utf8',
).toString('base64');

export function normalizeVirtualPath(rawPath?: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed || trimmed === '/') return '/';
  return path.posix.resolve('/', trimmed);
}

export function getParentPath(vPath: string): string | null {
  if (vPath === '/') return null;
  const parent = path.posix.dirname(vPath);
  return parent || '/';
}

export function formatPosixMode(mode: number): string {
  const fileType = mode & 0o170000;
  const typeChar =
    fileType === 0o040000
      ? 'd'
      : fileType === 0o120000
        ? 'l'
        : fileType === 0o100000
          ? '-'
          : '?';
  const bits = [
    mode & 0o400 ? 'r' : '-',
    mode & 0o200 ? 'w' : '-',
    mode & 0o100 ? 'x' : '-',
    mode & 0o040 ? 'r' : '-',
    mode & 0o020 ? 'w' : '-',
    mode & 0o010 ? 'x' : '-',
    mode & 0o004 ? 'r' : '-',
    mode & 0o002 ? 'w' : '-',
    mode & 0o001 ? 'x' : '-',
  ];
  return typeChar + bits.join('');
}

function classifyBuffer(filename: string, buf: Buffer): { mimeType: string; isBinary: boolean; isImage: boolean } {
  const ext = path.posix.extname(filename).toLowerCase();
  const isImage = RASTER_IMAGE_EXTS.has(ext);
  if (isImage) {
    return { mimeType: MIME_BY_EXT[ext] || 'application/octet-stream', isBinary: true, isImage: true };
  }

  const sample = buf.subarray(0, 4096);
  let controlCount = 0;
  let hasNull = false;
  for (const byte of sample) {
    if (byte === 0) {
      hasNull = true;
      break;
    }
    if (byte < 9 || (byte > 13 && byte < 32)) {
      controlCount++;
    }
  }
  const isBinary = hasNull || (sample.length > 0 && controlCount / sample.length > 0.12);
  const mimeType =
    MIME_BY_EXT[ext] || (isBinary ? 'application/octet-stream' : 'text/plain; charset=utf-8');
  return { mimeType, isBinary, isImage: false };
}

function sortFileEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = a.kind === 'dir' || Boolean(a.isDir);
    const bDir = b.kind === 'dir' || Boolean(b.isDir);
    if (aDir !== bDir) return aDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function getLocalHostRoot(): string {
  return fs.existsSync('/hostfs') ? '/hostfs' : '/';
}

function resolveLocalDiskPath(hostRoot: string, vPath: string): string {
  const normalized = normalizeVirtualPath(vPath);
  if (hostRoot === '/') return normalized;
  const joined = normalized === '/' ? hostRoot : path.join(hostRoot, normalized.slice(1));
  const resolved = path.resolve(joined);
  if (resolved !== hostRoot && !resolved.startsWith(`${hostRoot}/`)) {
    throw new Error('Invalid filesystem path');
  }
  return resolved;
}

function canUseLocalHostFs(server: ServerConfig): boolean {
  return server.metricsMode === 'local-linux' && process.platform === 'linux';
}

function resolveLocalHomePath(server: ServerConfig, hostRoot: string): string {
  if (server.ssh?.username) {
    const candidate = `/home/${server.ssh.username}`;
    try {
      const diskCandidate = resolveLocalDiskPath(hostRoot, candidate);
      if (fs.existsSync(diskCandidate) && fs.statSync(diskCandidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return hostRoot === '/' ? os.homedir() : '/root';
}

async function listLocalDirectory(server: ServerConfig, rawPath?: string): Promise<FileListResponse> {
  const hostRoot = getLocalHostRoot();
  const homePath = resolveLocalHomePath(server, hostRoot);
  const vPath = !rawPath || rawPath.trim() === '' || rawPath.trim() === '~'
    ? homePath
    : normalizeVirtualPath(rawPath);
  const diskPath = resolveLocalDiskPath(hostRoot, vPath);

  const dirents = await fs.promises.readdir(diskPath, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    const childVPath = path.posix.join(vPath, dirent.name);
    const childDiskPath = resolveLocalDiskPath(hostRoot, childVPath);
    try {
      const lstat = await fs.promises.lstat(childDiskPath);
      let kind: FileEntry['kind'] = 'other';
      let isDir = false;
      let linkTarget: string | undefined;

      if (lstat.isDirectory()) {
        kind = 'dir';
        isDir = true;
      } else if (lstat.isSymbolicLink()) {
        kind = 'symlink';
        try {
          linkTarget = await fs.promises.readlink(childDiskPath);
          const targetVPath = linkTarget.startsWith('/')
            ? normalizeVirtualPath(linkTarget)
            : normalizeVirtualPath(path.posix.resolve(vPath, linkTarget));
          const targetDiskPath = resolveLocalDiskPath(hostRoot, targetVPath);
          const targetStat = await fs.promises.stat(targetDiskPath);
          isDir = targetStat.isDirectory();
        } catch {
          isDir = false;
        }
      } else if (lstat.isFile()) {
        kind = 'file';
      }

      entries.push({
        name: dirent.name,
        path: childVPath,
        kind,
        isDir,
        size: lstat.size,
        modifiedAt: lstat.mtime.toISOString(),
        permissions: formatPosixMode(lstat.mode),
        linkTarget,
      });
    } catch {
      // Skip unreadable entries
    }
  }

  return {
    serverId: server.id,
    path: vPath,
    parentPath: getParentPath(vPath),
    homePath,
    entries: sortFileEntries(entries),
    source: 'local-fs',
  };
}

async function readLocalFile(server: ServerConfig, rawPath: string): Promise<FileReadResponse> {
  const hostRoot = getLocalHostRoot();
  const vPath = normalizeVirtualPath(rawPath);
  const diskPath = resolveLocalDiskPath(hostRoot, vPath);
  const stat = await fs.promises.stat(diskPath);
  if (stat.isDirectory()) {
    throw new Error('Cannot preview a directory');
  }

  const readLen = Math.min(stat.size, MAX_PREVIEW_BYTES);
  const buf = Buffer.alloc(readLen);
  if (readLen > 0) {
    const handle = await fs.promises.open(diskPath, 'r');
    try {
      await handle.read(buf, 0, readLen, 0);
    } finally {
      await handle.close();
    }
  }

  const name = path.posix.basename(vPath);
  const { mimeType, isBinary, isImage } = classifyBuffer(name, buf);
  return {
    serverId: server.id,
    path: vPath,
    name,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    mimeType,
    isBinary,
    isImage,
    truncated: stat.size > MAX_PREVIEW_BYTES,
    content: isBinary ? undefined : buf.toString('utf8'),
    source: 'local-fs',
  };
}

async function readLocalRaw(server: ServerConfig, rawPath: string): Promise<{ name: string; mimeType: string; data: Buffer }> {
  const hostRoot = getLocalHostRoot();
  const vPath = normalizeVirtualPath(rawPath);
  const diskPath = resolveLocalDiskPath(hostRoot, vPath);
  const stat = await fs.promises.stat(diskPath);
  if (stat.isDirectory()) throw new Error('Cannot download a directory');
  if (stat.size > MAX_DOWNLOAD_BYTES) {
    throw new Error(`File exceeds ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB download limit`);
  }
  const data = await fs.promises.readFile(diskPath);
  const name = path.posix.basename(vPath);
  const { mimeType } = classifyBuffer(name, data);
  return { name, mimeType, data };
}

function sftpRealpath(sftp: SFTPWrapper, target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    sftp.realpath(target, (err, absPath) => {
      if (err) reject(err);
      else resolve(absPath);
    });
  });
}

function sftpReaddir(sftp: SFTPWrapper, target: string): Promise<Array<{ filename: string; longname: string; attrs: Stats }>> {
  return new Promise((resolve, reject) => {
    sftp.readdir(target, (err, list) => {
      if (err) reject(err);
      else resolve(list as Array<{ filename: string; longname: string; attrs: Stats }>);
    });
  });
}

function sftpStat(sftp: SFTPWrapper, target: string): Promise<Stats> {
  return new Promise((resolve, reject) => {
    sftp.stat(target, (err, stats) => {
      if (err) reject(err);
      else resolve(stats);
    });
  });
}

function sftpReadSlice(sftp: SFTPWrapper, target: string, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    sftp.open(target, 'r', (openErr, handle) => {
      if (openErr) {
        reject(openErr);
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const chunkBuf = Buffer.alloc(Math.min(65536, maxBytes));

      const closeAndFinish = (err?: unknown) => {
        sftp.close(handle, () => {
          if (err) reject(err);
          else resolve(Buffer.concat(chunks));
        });
      };

      const readNext = () => {
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          closeAndFinish();
          return;
        }
        const toRead = Math.min(chunkBuf.length, remaining);
        sftp.read(handle, chunkBuf, 0, toRead, total, (readErr, bytesRead) => {
          if (readErr) {
            closeAndFinish(readErr);
            return;
          }
          if (!bytesRead || bytesRead <= 0) {
            closeAndFinish();
            return;
          }
          chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)));
          total += bytesRead;
          if (bytesRead < toRead || total >= maxBytes) {
            closeAndFinish();
          } else {
            readNext();
          }
        });
      };

      readNext();
    });
  });
}

function parseLsLines(lines: string[], resolvedPath: string): FileEntry[] {
  const entries: FileEntry[] = [];
  for (const line of lines) {
    if (!line.trim() || line.startsWith('total ')) continue;
    const m = line.match(/^([dlcbps?-][rwxstST-]{9}[+@.]?)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\S+\s+\S+\s+\S+)\s+(.+)$/);
    if (!m) continue;
    const [, perms, sizeStr, , rest] = m;
    const [rawName, linkTarget] =
      perms.startsWith('l') && rest.includes(' -> ') ? rest.split(' -> ', 2) : [rest, undefined];
    const name = rawName.trim();
    if (!name || name === '.' || name === '..') continue;
    const kind: FileEntry['kind'] = perms.startsWith('d')
      ? 'dir'
      : perms.startsWith('l')
        ? 'symlink'
        : perms.startsWith('-')
          ? 'file'
          : 'other';

    entries.push({
      name,
      path: path.posix.join(resolvedPath, name),
      kind,
      isDir: kind === 'dir',
      size: Number(sizeStr) || 0,
      modifiedAt: new Date().toISOString(),
      permissions: perms.slice(0, 10),
      linkTarget,
    });
  }
  return entries;
}

async function listViaSshExec(server: ServerConfig, rawPath?: string): Promise<FileListResponse> {
  const requested = !rawPath || rawPath.trim() === '' || rawPath.trim() === '~'
    ? '~'
    : normalizeVirtualPath(rawPath);
  const b64Path = Buffer.from(requested, 'utf8').toString('base64');

  const innerBody = [
    'T="$1"',
    'if command -v python3 >/dev/null 2>&1; then',
    `  python3 -c "import base64,sys;exec(base64.b64decode(sys.argv[1]))" "${PY_LIST_B64}" "$T"`,
    'else',
    '  P=$(cd "$T" && pwd)',
    '  printf "__PATH__%s\\n" "$P"',
    '  ls -la "$T"',
    'fi',
  ].join('; ');

  const cmd = [
    'SSH_HOME=$(cd ~ && pwd)',
    `T=$(printf '%s' '${b64Path}' | base64 -d)`,
    '[ -z "$T" ] || [ "$T" = "~" ] && T="$SSH_HOME"',
    'printf "__HOME__%s\\n" "$SSH_HOME"',
    `sh -c '${innerBody}' _ "$T"`,
  ].join('; ');

  const res = await execSshRaw(server, cmd, { timeoutMs: 9000, allowNonZero: true });
  const stdout = res.stdout.toString('utf8');
  if (res.exitCode && res.exitCode !== 0 && !stdout.includes('__JSON__') && !stdout.includes('__PATH__')) {
    throw new Error(res.stderr.trim() || `Failed to list ${requested} (exit ${res.exitCode})`);
  }

  let homePath = '/';
  let resolvedPath = requested === '~' ? '/' : requested;
  let entries: FileEntry[] = [];
  const fallbackLsLines: string[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('__HOME__')) {
      homePath = line.slice('__HOME__'.length).trim() || '/';
      if (requested === '~') resolvedPath = homePath;
    } else if (line.startsWith('__JSON__')) {
      const parsed = JSON.parse(line.slice('__JSON__'.length)) as { path: string; entries: FileEntry[] };
      resolvedPath = normalizeVirtualPath(parsed.path);
      entries = parsed.entries;
    } else if (line.startsWith('__PATH__')) {
      resolvedPath = normalizeVirtualPath(line.slice('__PATH__'.length).trim());
    } else {
      fallbackLsLines.push(line);
    }
  }

  if (entries.length === 0 && fallbackLsLines.length > 0) {
    entries = parseLsLines(fallbackLsLines, resolvedPath);
  }

  return {
    serverId: server.id,
    path: resolvedPath,
    parentPath: getParentPath(resolvedPath),
    homePath,
    entries: sortFileEntries(entries),
    source: 'ssh',
  };
}

async function readViaSshExec(server: ServerConfig, rawPath: string): Promise<FileReadResponse> {
  const vPath = normalizeVirtualPath(rawPath);
  const b64Path = Buffer.from(vPath, 'utf8').toString('base64');
  const inner = `F="$1"; [ -e "$F" ] || { echo "File not found: $F" >&2; exit 2; }; [ -d "$F" ] && { echo "Cannot preview a directory" >&2; exit 21; }; SZ=$(wc -c < "$F"); printf "__SIZE__%s\\n" "$SZ"; head -c ${MAX_PREVIEW_BYTES} "$F" | base64`;
  const cmd = `T=$(printf '%s' '${b64Path}' | base64 -d); sh -c '${inner}' _ "$T"`;

  const res = await execSshRaw(server, cmd, { timeoutMs: 10000, allowNonZero: true });
  const stdout = res.stdout.toString('utf8');
  if (res.exitCode && res.exitCode !== 0 && !stdout.includes('__SIZE__')) {
    throw new Error(res.stderr.trim() || `Failed to read ${vPath}`);
  }

  let size = 0;
  const b64Lines: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('__SIZE__')) {
      size = Number(line.slice('__SIZE__'.length).trim()) || 0;
    } else if (line.trim()) {
      b64Lines.push(line.trim());
    }
  }

  const buf = Buffer.from(b64Lines.join(''), 'base64');
  const name = path.posix.basename(vPath);
  const { mimeType, isBinary, isImage } = classifyBuffer(name, buf);
  return {
    serverId: server.id,
    path: vPath,
    name,
    size,
    modifiedAt: new Date().toISOString(),
    mimeType,
    isBinary,
    isImage,
    truncated: size > MAX_PREVIEW_BYTES,
    content: isBinary ? undefined : buf.toString('utf8'),
    source: 'ssh',
  };
}

async function downloadViaSshExec(
  server: ServerConfig,
  rawPath: string,
): Promise<{ name: string; mimeType: string; data: Buffer }> {
  const vPath = normalizeVirtualPath(rawPath);
  const b64Path = Buffer.from(vPath, 'utf8').toString('base64');
  const inner = `F="$1"; [ -e "$F" ] || { echo "File not found: $F" >&2; exit 2; }; [ -d "$F" ] && { echo "Cannot download a directory" >&2; exit 21; }; SZ=$(wc -c < "$F"); [ "$SZ" -gt ${MAX_DOWNLOAD_BYTES} ] && { echo "File exceeds download size limit" >&2; exit 27; }; cat "$F"`;
  const cmd = `T=$(printf '%s' '${b64Path}' | base64 -d); sh -c '${inner}' _ "$T"`;

  const res = await execSshRaw(server, cmd, { timeoutMs: 25000, allowNonZero: true });
  if (res.exitCode && res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `Failed to download ${vPath}`);
  }
  const name = path.posix.basename(vPath);
  const { mimeType } = classifyBuffer(name, res.stdout);
  return { name, mimeType, data: res.stdout };
}

export async function listServerFiles(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath?: string,
  demoMode = false,
): Promise<FileListResponse> {
  if (demoMode) {
    return buildDemoFileList(config, server, rawPath);
  }

  if (canUseLocalHostFs(server)) {
    return listLocalDirectory(server, rawPath);
  }

  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`No filesystem transport available for ${server.id} (enable SSH or run locally on Linux)`);
  }

  try {
    return await withSshSftp(server, async (sftp) => {
      const homePath = await sftpRealpath(sftp, '.').catch(() => '/');
      const vPath = !rawPath || rawPath.trim() === '' || rawPath.trim() === '~'
        ? homePath
        : normalizeVirtualPath(rawPath);
      const rawEntries = await sftpReaddir(sftp, vPath);

      const entries: FileEntry[] = [];
      for (const item of rawEntries) {
        if (!item.filename || item.filename === '.' || item.filename === '..') continue;
        const childPath = path.posix.join(vPath, item.filename);
        const mode = item.attrs?.mode ?? 0;
        const fileType = mode & 0o170000;
        const kind: FileEntry['kind'] =
          fileType === 0o040000
            ? 'dir'
            : fileType === 0o120000
              ? 'symlink'
              : fileType === 0o100000
                ? 'file'
                : 'other';
        let isDir = kind === 'dir';

        if (kind === 'symlink') {
          try {
            const targetStats = await sftpStat(sftp, childPath);
            isDir = (targetStats.mode & 0o170000) === 0o040000;
          } catch {
            isDir = false;
          }
        }

        const perms = item.longname?.split(/\s+/)[0]?.slice(0, 10) || formatPosixMode(mode);
        const mtimeSec = item.attrs?.mtime ?? 0;
        entries.push({
          name: item.filename,
          path: childPath,
          kind,
          isDir,
          size: item.attrs?.size ?? 0,
          modifiedAt: mtimeSec ? new Date(mtimeSec * 1000).toISOString() : new Date().toISOString(),
          permissions: perms,
        });
      }

      return {
        serverId: server.id,
        path: vPath,
        parentPath: getParentPath(vPath),
        homePath,
        entries: sortFileEntries(entries),
        source: 'sftp',
      };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('sftp') || msg.toLowerCase().includes('subsystem')) {
      return listViaSshExec(server, rawPath);
    }
    throw err;
  }
}

export async function readServerFile(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath: string,
  demoMode = false,
): Promise<FileReadResponse> {
  if (demoMode) {
    return buildDemoFileRead(config, server, rawPath);
  }

  if (canUseLocalHostFs(server)) {
    return readLocalFile(server, rawPath);
  }

  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`No filesystem transport available for ${server.id}`);
  }

  const vPath = normalizeVirtualPath(rawPath);
  try {
    return await withSshSftp(server, async (sftp) => {
      const stats = await sftpStat(sftp, vPath);
      if ((stats.mode & 0o170000) === 0o040000) {
        throw new Error('Cannot preview a directory');
      }
      const size = stats.size ?? 0;
      const buf = size > 0 ? await sftpReadSlice(sftp, vPath, MAX_PREVIEW_BYTES) : Buffer.alloc(0);
      const name = path.posix.basename(vPath);
      const { mimeType, isBinary, isImage } = classifyBuffer(name, buf);
      return {
        serverId: server.id,
        path: vPath,
        name,
        size,
        modifiedAt: stats.mtime ? new Date(stats.mtime * 1000).toISOString() : new Date().toISOString(),
        mimeType,
        isBinary,
        isImage,
        truncated: size > MAX_PREVIEW_BYTES,
        content: isBinary ? undefined : buf.toString('utf8'),
        source: 'sftp',
      };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.toLowerCase().includes('sftp') && !msg.toLowerCase().includes('subsystem')) {
      throw err;
    }
    return readViaSshExec(server, rawPath);
  }
}

export async function downloadServerFile(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath: string,
  demoMode = false,
): Promise<{ name: string; mimeType: string; data: Buffer }> {
  if (demoMode) {
    return buildDemoRawFile(config, server, rawPath);
  }

  if (canUseLocalHostFs(server)) {
    return readLocalRaw(server, rawPath);
  }

  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`No filesystem transport available for ${server.id}`);
  }

  const vPath = normalizeVirtualPath(rawPath);
  try {
    return await withSshSftp(
      server,
      async (sftp) => {
        const stats = await sftpStat(sftp, vPath);
        if ((stats.mode & 0o170000) === 0o040000) {
          throw new Error('Cannot download a directory');
        }
        if ((stats.size ?? 0) > MAX_DOWNLOAD_BYTES) {
          throw new Error(`File exceeds ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB download limit`);
        }
        const data = stats.size > 0 ? await sftpReadSlice(sftp, vPath, MAX_DOWNLOAD_BYTES) : Buffer.alloc(0);
        const name = path.posix.basename(vPath);
        const { mimeType } = classifyBuffer(name, data);
        return { name, mimeType, data };
      },
      20000,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.toLowerCase().includes('sftp') && !msg.toLowerCase().includes('subsystem')) {
      throw err;
    }
    return downloadViaSshExec(server, rawPath);
  }
}
