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

export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024;
export const MAX_PREVIEW_BYTES = MAX_TEXT_PREVIEW_BYTES;
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const FS_OP_TIMEOUT_MS = 7000;

export function validateUploadFilename(rawName: string): string {
  const trimmed = rawName.trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    /[\x00-\x1f]/.test(trimmed) // eslint-disable-line no-control-regex
  ) {
    throw new Error('Invalid upload filename');
  }
  return trimmed;
}

const RASTER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
/** Upper bound on directory entries returned by a single local listing. */
export const MAX_DIR_ENTRIES = 5000;
const SENSITIVE_NAME_RE =
  /^(?:\.env(?:\..+)?|id_(?:ed25519|rsa|ecdsa|dsa)(?:\..*)?|authorized_keys|shadow|gshadow|master\.key|\.netrc|_netrc|\.pgpass|\.htpasswd|\.git-credentials|credentials|tailscaled\.state|ssh_host_[a-z0-9]+_key)$/i;
const SENSITIVE_SUBSTR_RE = /(?:\.pem|\.key|\.p12|\.pfx|\.kdbx|secret|credential|\.kubeconfig)$/i;
const SENSITIVE_SSH_DIR_KEY_RE =
  /(?:^|\/)(?:\.ssh|app\/keys)\/(?!(?:known_hosts(?:\.old)?|config|authorized_keys\.bak|.*\.pub)$)[^/]+$/i;
const SENSITIVE_PATH_RE =
  /(?:^|\/)(?:\.kube\/config|\.docker\/config\.json|proc\/(?:\d+|self|thread-self)\/environ)$/i;

export function isSensitiveFilename(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  if (
    SENSITIVE_NAME_RE.test(base) ||
    SENSITIVE_SUBSTR_RE.test(base) ||
    SENSITIVE_SSH_DIR_KEY_RE.test(normalized) ||
    SENSITIVE_PATH_RE.test(normalized)
  ) {
    return true;
  }
  return base.toLowerCase().includes('secret') || base.toLowerCase().includes('token');
}

export class FileExistsError extends Error {
  readonly statusCode = 409;
  readonly code = 'ERR_FILE_EXISTS';

  constructor(filePath: string) {
    super(`A file named ${path.posix.basename(filePath)} already exists (${filePath})`);
    this.name = 'FileExistsError';
  }
}

export interface UploadOptions {
  /** Replace an existing regular file. Symlinks and directories are always refused. */
  overwrite?: boolean;
}

export class NotRegularFileError extends Error {
  readonly statusCode = 400;
  readonly code = 'ERR_NOT_REGULAR_FILE';

  constructor(filePath: string) {
    super(`Only regular files can be previewed or downloaded (${path.posix.basename(filePath)})`);
    this.name = 'NotRegularFileError';
  }
}

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;

/** Rejects directories, devices, FIFOs and sockets reported via SFTP/POSIX mode bits. */
function assertRegularFileMode(mode: number | undefined, filePath: string, dirMessage: string): void {
  const fileType = (mode ?? 0) & S_IFMT;
  if (fileType === S_IFDIR) throw new Error(dirMessage);
  if (fileType !== S_IFREG) throw new NotRegularFileError(filePath);
}

/**
 * SFTP failures that justify retrying over the exec channel. Timeouts and
 * policy rejections must not trigger a second attempt (doubles latency and can
 * repeat a partially applied upload).
 */
export function isSftpUnavailableError(err: unknown): boolean {
  if (err instanceof SensitiveFileAccessError || err instanceof NotRegularFileError || err instanceof FileExistsError) {
    return false;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('timed out') || msg.includes('timeout')) return false;
  return msg.includes('subsystem') || msg.includes('sftp');
}

const LOCAL_OPEN_FLAGS =
  fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0);

/**
 * Opens a canonical local path and validates the *opened descriptor* is a
 * regular file. O_NONBLOCK keeps FIFOs from blocking a libuv worker; fstat on
 * the descriptor avoids a stat/open race; O_NOFOLLOW rejects a symlink swapped
 * in after realpath canonicalisation.
 */
async function openLocalRegularFile(
  diskPath: string,
  vPath: string,
  dirMessage: string,
): Promise<{ handle: fs.promises.FileHandle; stat: fs.Stats }> {
  const handle = await withFsTimeout(fs.promises.open(diskPath, LOCAL_OPEN_FLAGS), FS_OP_TIMEOUT_MS, `Open ${vPath}`);
  try {
    const stat = await withFsTimeout(handle.stat(), FS_OP_TIMEOUT_MS, `Stat ${vPath}`);
    if (stat.isDirectory()) throw new Error(dirMessage);
    if (!stat.isFile()) throw new NotRegularFileError(vPath);
    return { handle, stat };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}

async function readHandleBounded(handle: fs.promises.FileHandle, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buf, offset, length - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return offset === length ? buf : buf.subarray(0, offset);
}

export function isSensitiveFileReadAllowed(): boolean {
  return process.env.ALLOW_SENSITIVE_FILE_READ === 'true' || process.env.ALLOW_SENSITIVE_FILE_READ === '1';
}

export class SensitiveFileAccessError extends Error {
  readonly statusCode = 403;
  readonly code = 'ERR_SENSITIVE_FILE';

  constructor(filePath: string) {
    super(
      `Access denied for sensitive file (${path.posix.basename(filePath)}). Set ALLOW_SENSITIVE_FILE_READ=true to allow reading or downloading sensitive files.`,
    );
    this.name = 'SensitiveFileAccessError';
  }
}

export function assertSensitiveFileAllowed(...pathsToCheck: string[]): void {
  if (isSensitiveFileReadAllowed()) return;
  for (const candidate of pathsToCheck) {
    if (candidate && isSensitiveFilename(candidate)) {
      throw new SensitiveFileAccessError(candidate);
    }
  }
}

export function withFsTimeout<T>(promise: Promise<T>, timeoutMs = FS_OP_TIMEOUT_MS, label = 'Filesystem operation'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s (possible stale mount or unreachable host)`));
      }
    }, timeoutMs);
    promise.then(
      (val) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(val);
        }
      },
      (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(err);
        }
      },
    );
  });
}

function formatFsError(err: unknown, serverId: string, targetPath?: string): Error {
  if (err instanceof SensitiveFileAccessError || err instanceof NotRegularFileError || err instanceof FileExistsError) {
    return err;
  }
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: string | number }).code) : '';
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const pathSuffix = targetPath ? ` (${targetPath})` : '';

  if (code === 'EACCES' || code === 'EPERM' || lower.includes('permission denied')) {
    return new Error(`Permission denied${pathSuffix} on ${serverId}`);
  }
  if (code === 'ENOENT' || lower.includes('no such file')) {
    return new Error(`Path not found${pathSuffix} on ${serverId}`);
  }
  if (
    code === 'ESTALE' ||
    code === 'ETIMEDOUT' ||
    code === 'EHOSTDOWN' ||
    lower.includes('timed out')
  ) {
    return new Error(`Stale mount or timeout${pathSuffix} on ${serverId}: ${msg}`);
  }
  if (lower.includes('authentication') || lower.includes('econnrefused') || lower.includes('unreachable')) {
    return new Error(`SSH unreachable on ${serverId}: ${msg}`);
  }
  return err instanceof Error ? err : new Error(msg);
}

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

export async function canonicalizeLocalDiskPath(hostRoot: string, rawVPath: string): Promise<string> {
  const lexicalDiskPath = resolveLocalDiskPath(hostRoot, rawVPath);
  const absRoot = path.resolve(hostRoot);
  if (absRoot !== '/' && lexicalDiskPath !== absRoot && !lexicalDiskPath.startsWith(`${absRoot}${path.sep}`)) {
    throw new Error('Invalid filesystem path');
  }
  const rootReal = await withFsTimeout(fs.promises.realpath(absRoot), FS_OP_TIMEOUT_MS, 'Resolving host root');
  const diskReal = await withFsTimeout(fs.promises.realpath(lexicalDiskPath), FS_OP_TIMEOUT_MS, `Resolving ${rawVPath}`);
  const rootPrefix = rootReal === '/' ? '/' : `${rootReal}/`;
  if (diskReal !== rootReal && !diskReal.startsWith(rootPrefix)) {
    throw new Error(`Access denied: symlink resolves outside permitted root (${rawVPath})`);
  }
  return diskReal;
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

export async function listLocalDirectory(
  server: ServerConfig,
  rawPath?: string,
  hostRoot = getLocalHostRoot(),
): Promise<FileListResponse> {
  const homePath = resolveLocalHomePath(server, hostRoot);
  const vPath = !rawPath || rawPath.trim() === '' || rawPath.trim() === '~'
    ? homePath
    : normalizeVirtualPath(rawPath);

  try {
    const lexicalDirPath = resolveLocalDiskPath(hostRoot, vPath);
    const lexicalDirPrefix = lexicalDirPath === '/' ? '/' : `${lexicalDirPath}/`;
    const diskPath = await canonicalizeLocalDiskPath(hostRoot, vPath);
    const dirents = await withFsTimeout(
      fs.promises.readdir(diskPath, { withFileTypes: true }),
      FS_OP_TIMEOUT_MS,
      `Listing ${vPath}`,
    );
    const truncated = dirents.length > MAX_DIR_ENTRIES;
    const slots: Array<FileEntry | null> = new Array(Math.min(dirents.length, MAX_DIR_ENTRIES)).fill(null);

    const statEntry = async (index: number): Promise<void> => {
      const dirent = dirents[index];
      if (!dirent.name || dirent.name === '.' || dirent.name === '..' || /[/\\\0]/.test(dirent.name)) return;
      const childVPath = path.posix.join(vPath, dirent.name);
      const childDiskPath = resolveLocalDiskPath(hostRoot, childVPath);
      if (!childDiskPath.startsWith(lexicalDirPrefix)) return;
      try {
        const lstat = await withFsTimeout(fs.promises.lstat(childDiskPath), 2000, `Stat ${dirent.name}`);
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
            const targetDiskPath = await canonicalizeLocalDiskPath(hostRoot, targetVPath);
            const targetStat = await withFsTimeout(fs.promises.stat(targetDiskPath), 2000, `Stat ${dirent.name}`);
            isDir = targetStat.isDirectory();
          } catch {
            isDir = false;
          }
        } else if (lstat.isFile()) {
          kind = 'file';
        }

        slots[index] = {
          name: dirent.name,
          path: childVPath,
          kind,
          isDir,
          size: lstat.size,
          modifiedAt: lstat.mtime.toISOString(),
          permissions: formatPosixMode(lstat.mode),
          linkTarget,
        };
      } catch {
        // Skip unreadable or timed-out child entries
      }
    };

    // Bounded parallelism: fast on large directories without flooding the libuv pool.
    let next = 0;
    const workers = Array.from({ length: Math.min(16, slots.length) }, async () => {
      while (next < slots.length) {
        await statEntry(next++);
      }
    });
    await Promise.all(workers);
    const entries = slots.filter((e): e is FileEntry => e !== null);

    return {
      serverId: server.id,
      path: vPath,
      parentPath: getParentPath(vPath),
      homePath,
      entries: sortFileEntries(entries),
      source: 'local-fs',
      ...(truncated ? { truncated: true, totalEntries: dirents.length } : {}),
    };
  } catch (err) {
    throw formatFsError(err, server.id, vPath);
  }
}

export async function readLocalFile(
  server: ServerConfig,
  rawPath: string,
  hostRoot = getLocalHostRoot(),
): Promise<FileReadResponse> {
  const vPath = normalizeVirtualPath(rawPath);
  assertSensitiveFileAllowed(vPath);
  try {
    const diskPath = await canonicalizeLocalDiskPath(hostRoot, vPath);
    assertSensitiveFileAllowed(vPath, diskPath);
    const { handle, stat } = await openLocalRegularFile(diskPath, vPath, 'Cannot preview a directory');
    try {
      const name = path.posix.basename(vPath);
      const ext = path.posix.extname(name).toLowerCase();
      const isImageExt = RASTER_IMAGE_EXTS.has(ext);
      const limit = isImageExt ? MAX_IMAGE_PREVIEW_BYTES : MAX_TEXT_PREVIEW_BYTES;
      const isSensitive = isSensitiveFilename(vPath) || isSensitiveFilename(diskPath);

      if (stat.size > limit) {
        return {
          serverId: server.id,
          path: vPath,
          name,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
          isBinary: isImageExt,
          isImage: isImageExt,
          truncated: false,
          tooLargeToPreview: true,
          previewLimitBytes: limit,
          isSensitive,
          source: 'local-fs',
        };
      }

      const buf =
        stat.size > 0
          ? await withFsTimeout(readHandleBounded(handle, Math.min(stat.size, limit)), FS_OP_TIMEOUT_MS, `Reading ${vPath}`)
          : Buffer.alloc(0);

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
        truncated: false,
        tooLargeToPreview: false,
        previewLimitBytes: limit,
        isSensitive,
        content: isBinary ? undefined : buf.toString('utf8'),
        source: 'local-fs',
      };
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    throw formatFsError(err, server.id, vPath);
  }
}

export async function readLocalRaw(
  server: ServerConfig,
  rawPath: string,
  hostRoot = getLocalHostRoot(),
): Promise<{ name: string; mimeType: string; data: Buffer }> {
  const vPath = normalizeVirtualPath(rawPath);
  assertSensitiveFileAllowed(vPath);
  try {
    const diskPath = await canonicalizeLocalDiskPath(hostRoot, vPath);
    assertSensitiveFileAllowed(vPath, diskPath);
    const { handle, stat } = await openLocalRegularFile(diskPath, vPath, 'Cannot download a directory');
    try {
      if (stat.size > MAX_DOWNLOAD_BYTES) {
        throw new Error(`File exceeds ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB download limit`);
      }
      const data =
        stat.size > 0 ? await withFsTimeout(readHandleBounded(handle, stat.size), 15000, `Reading ${vPath}`) : Buffer.alloc(0);
      const name = path.posix.basename(vPath);
      const { mimeType } = classifyBuffer(name, data);
      return { name, mimeType, data };
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    throw formatFsError(err, server.id, vPath);
  }
}

export async function uploadLocalFile(
  server: ServerConfig,
  rawDirPath: string,
  rawFilename: string,
  data: Buffer,
  hostRoot = getLocalHostRoot(),
  options: UploadOptions = {},
): Promise<{ path: string; name: string; size: number; source: 'local-fs' }> {
  const overwrite = options.overwrite === true;
  const filename = validateUploadFilename(rawFilename);
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new Error(`File exceeds ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit`);
  }
  const homePath = resolveLocalHomePath(server, hostRoot);
  const vDir =
    !rawDirPath || rawDirPath.trim() === '' || rawDirPath.trim() === '~'
      ? homePath
      : normalizeVirtualPath(rawDirPath);
  const vTarget = path.posix.join(vDir, filename);

  let resolvedDest = '';
  let allowedPrefix = '';
  try {
    const dirDiskPath = await canonicalizeLocalDiskPath(hostRoot, vDir);
    const dirStat = await withFsTimeout(fs.promises.stat(dirDiskPath), FS_OP_TIMEOUT_MS, `Stat ${vDir}`);
    if (!dirStat.isDirectory()) {
      throw new Error(`Upload destination is not a directory (${vDir})`);
    }

    const destDiskPath = path.join(dirDiskPath, filename);
    resolvedDest = path.resolve(destDiskPath);
    allowedPrefix = dirDiskPath === '/' ? '/' : `${dirDiskPath}/`;
    if (!resolvedDest.startsWith(allowedPrefix)) {
      throw new Error('Invalid upload destination path');
    }

    // Open atomically without a prior lstat check to avoid TOCTOU races.
    // O_NOFOLLOW refuses symlinks (ELOOP); O_EXCL refuses existing files when not overwriting (EEXIST);
    // omitting O_TRUNC ensures non-regular files (e.g. FIFOs/devices) are never truncated before fstat.
    const flags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      (overwrite ? 0 : fs.constants.O_EXCL) |
      (fs.constants.O_NOFOLLOW ?? 0);
    const handle = await withFsTimeout(fs.promises.open(resolvedDest, flags), FS_OP_TIMEOUT_MS, `Opening ${vTarget}`);
    try {
      const openStat = await withFsTimeout(handle.stat(), FS_OP_TIMEOUT_MS, `Stat ${vTarget}`);
      if (!openStat.isFile()) {
        throw new Error(`Upload destination is not a regular file (${vTarget})`);
      }
      if (overwrite) {
        await withFsTimeout(handle.truncate(0), FS_OP_TIMEOUT_MS, `Truncating ${vTarget}`);
      }
      await withFsTimeout(handle.writeFile(data), 20000, `Uploading ${vTarget}`);
    } finally {
      await handle.close().catch(() => {});
    }
    return { path: vTarget, name: filename, size: data.length, source: 'local-fs' };
  } catch (err) {
    const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
    if (code === 'ELOOP') {
      throw new Error(`Refusing to overwrite symlink (${vTarget})`, { cause: err });
    }
    if (code === 'EISDIR') {
      throw new Error(`A directory with that name already exists (${vTarget})`, { cause: err });
    }
    if (code === 'EEXIST') {
      // POSIX O_CREAT|O_EXCL|O_NOFOLLOW reports EEXIST even when the existing entry is a symlink or directory.
      const existingStat =
        resolvedDest && allowedPrefix && resolvedDest.startsWith(allowedPrefix)
          ? await fs.promises.lstat(resolvedDest).catch(() => null)
          : null;
      if (existingStat?.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink (${vTarget})`, { cause: err });
      }
      if (existingStat?.isDirectory()) {
        throw new Error(`A directory with that name already exists (${vTarget})`, { cause: err });
      }
      throw new FileExistsError(vTarget);
    }
    throw formatFsError(err, server.id, vTarget);
  }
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

function sftpLstat(sftp: SFTPWrapper, target: string): Promise<Stats | null> {
  return new Promise((resolve) => {
    sftp.lstat(target, (err, stats) => {
      if (err) resolve(null);
      else resolve(stats);
    });
  });
}

function sftpWriteBuffer(sftp: SFTPWrapper, target: string, data: Buffer, overwrite: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    // 'wx' maps to SSH_FXF_CREAT|SSH_FXF_EXCL so a file created after the lstat check is never clobbered.
    sftp.open(target, overwrite ? 'w' : 'wx', 0o644, (openErr, handle) => {
      if (openErr) {
        if (overwrite) {
          reject(openErr);
          return;
        }
        // OpenSSH speaks SFTP v3, which reports an EXCL collision as a generic failure.
        sftp.lstat(target, (statErr) => reject(statErr ? openErr : new FileExistsError(target)));
        return;
      }
      let offset = 0;
      const chunkSize = 65536;

      const closeAndFinish = (err?: unknown) => {
        sftp.close(handle, () => {
          if (err) reject(err);
          else resolve();
        });
      };

      const writeNext = () => {
        if (offset >= data.length) {
          closeAndFinish();
          return;
        }
        const len = Math.min(chunkSize, data.length - offset);
        sftp.write(handle, data, offset, len, offset, (writeErr) => {
          if (writeErr) {
            closeAndFinish(writeErr);
            return;
          }
          offset += len;
          writeNext();
        });
      };

      writeNext();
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

async function resolveRemoteRealpathViaSsh(server: ServerConfig, vPath: string): Promise<string> {
  const b64Path = Buffer.from(vPath, 'utf8').toString('base64');
  const inner = [
    'F="$1";',
    '[ -e "$F" ] || { echo "File not found: $F" >&2; exit 2; };',
    '[ -d "$F" ] && { echo "Cannot read or download a directory" >&2; exit 21; };',
    'R=$(realpath -- "$F" 2>/dev/null || readlink -f -- "$F" 2>/dev/null || python3 -c "import os,sys;print(os.path.realpath(sys.argv[1]))" "$F" 2>/dev/null || true);',
    '[ -n "$R" ] || { echo "Unable to resolve canonical path for $F" >&2; exit 22; };',
    'printf "%s" "$R"',
  ].join(' ');
  const cmd = `T=$(printf '%s' '${b64Path}' | base64 -d); sh -c '${inner}' _ "$T"`;
  const res = await execSshRaw(server, cmd, { timeoutMs: 8000, allowNonZero: true });
  if (res.exitCode && res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `Failed to resolve path ${vPath}`);
  }
  const resolved = res.stdout.toString('utf8').trim();
  if (!resolved) {
    throw new Error(`Unable to resolve canonical path for ${vPath}`);
  }
  return normalizeVirtualPath(resolved);
}

async function readViaSshExec(server: ServerConfig, rawPath: string): Promise<FileReadResponse> {
  const vPath = normalizeVirtualPath(rawPath);
  assertSensitiveFileAllowed(vPath);
  const resolvedPath = await resolveRemoteRealpathViaSsh(server, vPath);
  assertSensitiveFileAllowed(vPath, resolvedPath);

  const name = path.posix.basename(vPath);
  const ext = path.posix.extname(name).toLowerCase();
  const isImageExt = RASTER_IMAGE_EXTS.has(ext);
  const limit = isImageExt ? MAX_IMAGE_PREVIEW_BYTES : MAX_TEXT_PREVIEW_BYTES;
  const isSensitive = isSensitiveFilename(vPath) || isSensitiveFilename(resolvedPath);
  const b64Path = Buffer.from(resolvedPath, 'utf8').toString('base64');
  const inner = `F="$1"; [ -e "$F" ] || { echo "File not found: $F" >&2; exit 2; }; [ -d "$F" ] && { echo "Cannot preview a directory" >&2; exit 21; }; [ -f "$F" ] || { echo "Only regular files can be previewed or downloaded" >&2; exit 23; }; SZ=$(wc -c < "$F"); printf "__SIZE__%s\\n" "$SZ"; if [ "$SZ" -le ${limit} ]; then cat "$F" | base64; fi`;
  const cmd = `T=$(printf '%s' '${b64Path}' | base64 -d); sh -c '${inner}' _ "$T"`;

  try {
    const res = await execSshRaw(server, cmd, { timeoutMs: 8000, allowNonZero: true });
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

    if (size > limit) {
      return {
        serverId: server.id,
        path: resolvedPath,
        name,
        size,
        modifiedAt: new Date().toISOString(),
        mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
        isBinary: isImageExt,
        isImage: isImageExt,
        truncated: false,
        tooLargeToPreview: true,
        previewLimitBytes: limit,
        isSensitive,
        source: 'ssh',
      };
    }

    const buf = Buffer.from(b64Lines.join(''), 'base64');
    const { mimeType, isBinary, isImage } = classifyBuffer(name, buf);
    return {
      serverId: server.id,
      path: resolvedPath,
      name,
      size,
      modifiedAt: new Date().toISOString(),
      mimeType,
      isBinary,
      isImage,
      truncated: false,
      tooLargeToPreview: false,
      previewLimitBytes: limit,
      isSensitive,
      content: isBinary ? undefined : buf.toString('utf8'),
      source: 'ssh',
    };
  } catch (err) {
    throw formatFsError(err, server.id, vPath);
  }
}

async function downloadViaSshExec(
  server: ServerConfig,
  rawPath: string,
): Promise<{ name: string; mimeType: string; data: Buffer }> {
  const vPath = normalizeVirtualPath(rawPath);
  assertSensitiveFileAllowed(vPath);
  const resolvedPath = await resolveRemoteRealpathViaSsh(server, vPath);
  assertSensitiveFileAllowed(vPath, resolvedPath);

  const b64Path = Buffer.from(resolvedPath, 'utf8').toString('base64');
  const inner = `F="$1"; [ -e "$F" ] || { echo "File not found: $F" >&2; exit 2; }; [ -d "$F" ] && { echo "Cannot download a directory" >&2; exit 21; }; [ -f "$F" ] || { echo "Only regular files can be previewed or downloaded" >&2; exit 23; }; SZ=$(wc -c < "$F"); [ "$SZ" -gt ${MAX_DOWNLOAD_BYTES} ] && { echo "File exceeds download size limit" >&2; exit 27; }; cat "$F"`;
  const cmd = `T=$(printf '%s' '${b64Path}' | base64 -d); sh -c '${inner}' _ "$T"`;

  const res = await execSshRaw(server, cmd, { timeoutMs: 25000, allowNonZero: true });
  if (res.exitCode && res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `Failed to download ${vPath}`);
  }
  const name = path.posix.basename(vPath);
  const { mimeType } = classifyBuffer(name, res.stdout);
  return { name, mimeType, data: res.stdout };
}

async function uploadViaSshExec(
  server: ServerConfig,
  rawDirPath: string,
  filename: string,
  data: Buffer,
  overwrite: boolean,
): Promise<{ path: string; name: string; size: number; source: 'ssh' }> {
  const requestedDir = !rawDirPath || rawDirPath.trim() === '' || rawDirPath.trim() === '~'
    ? '~'
    : normalizeVirtualPath(rawDirPath);
  const b64Dir = Buffer.from(requestedDir, 'utf8').toString('base64');
  const b64Name = Buffer.from(filename, 'utf8').toString('base64');
  const inner = [
    'D="$1"; N="$2"; O="$3"',
    '[ -d "$D" ] || { echo "Directory not found: $D" >&2; exit 2; }',
    'DEST="$D/$N"',
    '[ -L "$DEST" ] && { echo "Refusing to overwrite symlink" >&2; exit 22; }',
    '[ -d "$DEST" ] && { echo "Target is a directory" >&2; exit 21; }',
    // noclobber makes the redirect itself refuse an existing file, closing the check/write race.
    '[ "$O" = 1 ] || { [ -e "$DEST" ] && { echo "__EXISTS__$DEST" >&2; exit 17; }; set -C; }',
    'cat > "$DEST"',
    'printf "__DEST__%s\\n" "$DEST"',
  ].join('; ');
  const cmd = [
    'SSH_HOME=$(cd ~ && pwd)',
    `D=$(printf '%s' '${b64Dir}' | base64 -d)`,
    `N=$(printf '%s' '${b64Name}' | base64 -d)`,
    '[ -z "$D" ] || [ "$D" = "~" ] && D="$SSH_HOME"',
    `sh -c '${inner}' _ "$D" "$N" ${overwrite ? '1' : '0'}`,
  ].join('; ');

  const res = await execSshRaw(server, cmd, { timeoutMs: 25000, stdinData: data, allowNonZero: true });
  const stdout = res.stdout.toString('utf8');
  if (res.exitCode && res.exitCode !== 0) {
    const stderr = res.stderr.trim();
    const existing = stderr.match(/^__EXISTS__(.+)$/m);
    // dash/ash report a noclobber refusal as "File exists"; bash as "cannot overwrite existing file".
    if (existing || (!overwrite && /file exists|cannot overwrite existing file/i.test(stderr))) {
      throw new FileExistsError(
        existing ? normalizeVirtualPath(existing[1].trim()) : path.posix.join(requestedDir === '~' ? '/' : requestedDir, filename),
      );
    }
    throw new Error(stderr || `Upload failed (exit ${res.exitCode})`);
  }
  const destLine = stdout.split(/\r?\n/).find((l) => l.startsWith('__DEST__'));
  const resolvedDest = destLine ? normalizeVirtualPath(destLine.slice('__DEST__'.length).trim()) : path.posix.join(requestedDir === '~' ? '/' : requestedDir, filename);
  return { path: resolvedDest, name: filename, size: data.length, source: 'ssh' };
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
      const requestedPath = !rawPath || rawPath.trim() === '' || rawPath.trim() === '~'
        ? homePath
        : normalizeVirtualPath(rawPath);
      const resolvedReal = await sftpRealpath(sftp, requestedPath).catch(() => requestedPath);
      const vPath = normalizeVirtualPath(resolvedReal);
      const allEntries = await sftpReaddir(sftp, vPath);
      const rawEntries = allEntries.slice(0, MAX_DIR_ENTRIES);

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
        ...(allEntries.length > MAX_DIR_ENTRIES ? { truncated: true, totalEntries: allEntries.length } : {}),
      };
    }, 7500);
  } catch (err) {
    if (isSftpUnavailableError(err)) {
      return listViaSshExec(server, rawPath).catch((sshErr) => {
        throw formatFsError(sshErr, server.id, rawPath);
      });
    }
    throw formatFsError(err, server.id, rawPath);
  }
}

export async function readServerFile(
  config: HomelabConfig,
  server: ServerConfig,
  rawPath: string,
  demoMode = false,
): Promise<FileReadResponse> {
  const vPath = normalizeVirtualPath(rawPath);
  assertSensitiveFileAllowed(vPath);

  if (demoMode) {
    const res = buildDemoFileRead(config, server, rawPath);
    assertSensitiveFileAllowed(vPath, res.path);
    return { ...res, isSensitive: isSensitiveFilename(res.path) };
  }

  if (canUseLocalHostFs(server)) {
    return readLocalFile(server, rawPath);
  }

  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`No filesystem transport available for ${server.id}`);
  }

  const name = path.posix.basename(vPath);
  const ext = path.posix.extname(name).toLowerCase();
  const isImageExt = RASTER_IMAGE_EXTS.has(ext);
  const limit = isImageExt ? MAX_IMAGE_PREVIEW_BYTES : MAX_TEXT_PREVIEW_BYTES;
  const isSensitive = isSensitiveFilename(vPath);

  try {
    return await withSshSftp(server, async (sftp) => {
      const canonical = normalizeVirtualPath(await sftpRealpath(sftp, vPath));
      assertSensitiveFileAllowed(vPath, canonical);
      const stats = await sftpStat(sftp, canonical);
      assertRegularFileMode(stats.mode, canonical, 'Cannot preview a directory');
      const size = stats.size ?? 0;
      if (size > limit) {
        return {
          serverId: server.id,
          path: canonical,
          name,
          size,
          modifiedAt: stats.mtime ? new Date(stats.mtime * 1000).toISOString() : new Date().toISOString(),
          mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
          isBinary: isImageExt,
          isImage: isImageExt,
          truncated: false,
          tooLargeToPreview: true,
          previewLimitBytes: limit,
          isSensitive: isSensitive || isSensitiveFilename(canonical),
          source: 'sftp',
        };
      }
      const buf = size > 0 ? await sftpReadSlice(sftp, canonical, limit) : Buffer.alloc(0);
      const { mimeType, isBinary, isImage } = classifyBuffer(name, buf);
      return {
        serverId: server.id,
        path: canonical,
        name,
        size,
        modifiedAt: stats.mtime ? new Date(stats.mtime * 1000).toISOString() : new Date().toISOString(),
        mimeType,
        isBinary,
        isImage,
        truncated: false,
        tooLargeToPreview: false,
        previewLimitBytes: limit,
        isSensitive: isSensitive || isSensitiveFilename(canonical),
        content: isBinary ? undefined : buf.toString('utf8'),
        source: 'sftp',
      };
    }, 8000);
  } catch (err) {
    if (!isSftpUnavailableError(err)) {
      throw formatFsError(err, server.id, vPath);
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
  const vPath = normalizeVirtualPath(rawPath);
  assertSensitiveFileAllowed(vPath);

  if (demoMode) {
    const res = buildDemoRawFile(config, server, rawPath);
    assertSensitiveFileAllowed(vPath, res.name);
    return res;
  }

  if (canUseLocalHostFs(server)) {
    return readLocalRaw(server, rawPath);
  }

  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`No filesystem transport available for ${server.id}`);
  }

  try {
    return await withSshSftp(
      server,
      async (sftp) => {
        const canonical = normalizeVirtualPath(await sftpRealpath(sftp, vPath));
        assertSensitiveFileAllowed(vPath, canonical);
        const stats = await sftpStat(sftp, canonical);
        assertRegularFileMode(stats.mode, canonical, 'Cannot download a directory');
        if ((stats.size ?? 0) > MAX_DOWNLOAD_BYTES) {
          throw new Error(`File exceeds ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB download limit`);
        }
        const data = stats.size > 0 ? await sftpReadSlice(sftp, canonical, MAX_DOWNLOAD_BYTES) : Buffer.alloc(0);
        const name = path.posix.basename(vPath);
        const { mimeType } = classifyBuffer(name, data);
        return { name, mimeType, data };
      },
      20000,
    );
  } catch (err) {
    if (!isSftpUnavailableError(err)) {
      throw formatFsError(err, server.id, vPath);
    }
    return downloadViaSshExec(server, rawPath);
  }
}

export async function uploadServerFile(
  _config: HomelabConfig,
  server: ServerConfig,
  rawDirPath: string,
  rawFilename: string,
  data: Buffer,
  demoMode = false,
  options: UploadOptions = {},
): Promise<{ path: string; name: string; size: number; source: 'local-fs' | 'sftp' | 'ssh' }> {
  if (demoMode) {
    throw new Error('File uploads are disabled in Demo Mode');
  }
  if (typeof rawDirPath !== 'string' || typeof rawFilename !== 'string' || !Buffer.isBuffer(data)) {
    throw new Error('Invalid upload parameters');
  }
  const overwrite = options.overwrite === true;
  const filename = validateUploadFilename(rawFilename);
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new Error(`File exceeds ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit`);
  }

  if (canUseLocalHostFs(server)) {
    try {
      return await uploadLocalFile(server, rawDirPath, filename, data, undefined, { overwrite });
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      // If Docker mounted /hostfs:ro cleanly fall back to SSH/SFTP when available
      if (!(server.ssh?.enabled && (msg.includes('read-only') || msg.includes('erofs')))) {
        throw err;
      }
    }
  }

  if (!server.ssh || server.ssh.enabled === false) {
    throw new Error(`No writable filesystem transport available for ${server.id}`);
  }

  try {
    return await withSshSftp(
      server,
      async (sftp) => {
        const homePath = await sftpRealpath(sftp, '.').catch(() => '/');
        const requestedDir = !rawDirPath || rawDirPath.trim() === '' || rawDirPath.trim() === '~'
          ? homePath
          : normalizeVirtualPath(rawDirPath);
        const canonicalDir = normalizeVirtualPath(await sftpRealpath(sftp, requestedDir));
        const dirStats = await sftpStat(sftp, canonicalDir);
        if ((dirStats.mode & 0o170000) !== 0o040000) {
          throw new Error(`Upload destination is not a directory (${canonicalDir})`);
        }
        const targetPath = path.posix.join(canonicalDir, filename);
        const existing = await sftpLstat(sftp, targetPath);
        if (existing) {
          const fileType = (existing.mode ?? 0) & 0o170000;
          if (fileType === 0o120000) {
            throw new Error(`Refusing to overwrite symlink (${targetPath})`);
          }
          if (fileType === 0o040000) {
            throw new Error(`A directory with that name already exists (${targetPath})`);
          }
          if (!overwrite) {
            throw new FileExistsError(targetPath);
          }
        }
        await sftpWriteBuffer(sftp, targetPath, data, overwrite);
        return { path: targetPath, name: filename, size: data.length, source: 'sftp' as const };
      },
      20000,
    );
  } catch (err) {
    if (!isSftpUnavailableError(err)) {
      throw formatFsError(err, server.id, rawDirPath);
    }
    return uploadViaSshExec(server, rawDirPath, filename, data, overwrite).catch((sshErr) => {
      throw formatFsError(sshErr, server.id, rawDirPath);
    });
  }
}
