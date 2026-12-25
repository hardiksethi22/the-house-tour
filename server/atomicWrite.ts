import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Replace `filePath` atomically: write a sibling temp file, fsync it, then rename.
 * A crash or full disk mid-write leaves the previous file intact instead of a
 * truncated JSON document. Single-file bind mounts cannot be renamed over
 * (EBUSY/EXDEV), so those fall back to an in-place write.
 */
export function writeFileAtomicSync(filePath: string, data: string, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  // rename() would replace a file the operator deliberately made read-only (e.g. a SOPS
  // export); open for writing without creating/truncating to verify writability with no TOCTOU race.
  try {
    const checkFd = fs.openSync(filePath, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
    fs.closeSync(checkFd);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, 'wx', mode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // already closed
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // temp file was never created or already renamed
    }
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EBUSY' || code === 'EXDEV') {
      const targetFd = fs.openSync(
        filePath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0),
        mode,
      );
      try {
        fs.writeFileSync(targetFd, data);
        fs.fsyncSync(targetFd);
      } finally {
        fs.closeSync(targetFd);
      }
      return;
    }
    throw err;
  }
}
