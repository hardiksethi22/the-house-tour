import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FileExistsError,
  MAX_UPLOAD_BYTES,
  canonicalizeLocalDiskPath,
  listLocalDirectory,
  normalizeVirtualPath,
  readLocalFile,
  readLocalRaw,
  uploadLocalFile,
  validateUploadFilename,
} from '../server/files.js';
import { makeServerConfig } from './fixtures.js';

const supportsSymlinks = process.platform !== 'win32';

describe.skipIf(!supportsSymlinks)('Local filesystem root containment', () => {
  const server = makeServerConfig({
    id: 'local',
    metricsMode: 'local-linux',
    ssh: { host: '127.0.0.1', username: 'ops' },
  });
  let base: string;
  let root: string;
  let outside: string;

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tht-files-')));
    root = path.join(base, 'hostfs');
    outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(root, 'home/ops/docs'), { recursive: true });
    fs.mkdirSync(path.join(root, 'srv/readonly-file-parent'), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'payload.txt'), 'outside-payload');
    fs.writeFileSync(path.join(base, 'sibling.txt'), 'sibling-payload');
    fs.writeFileSync(path.join(root, 'home/ops/docs/notes.txt'), 'hello notes');
    fs.writeFileSync(path.join(root, 'home/ops/docs/blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
    fs.writeFileSync(path.join(root, 'srv/plain-file'), 'x');
    fs.symlinkSync(outside, path.join(root, 'home/ops/escape-dir'));
    fs.symlinkSync(path.join(outside, 'payload.txt'), path.join(root, 'home/ops/escape-file'));
    fs.symlinkSync('../../../outside/payload.txt', path.join(root, 'home/ops/relative-escape'));
    fs.symlinkSync('docs', path.join(root, 'home/ops/docs-link'));
    fs.symlinkSync('docs/notes.txt', path.join(root, 'home/ops/notes-link'));
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('normalises traversal sequences into the virtual root', () => {
    expect(normalizeVirtualPath('/../../etc/passwd')).toBe('/etc/passwd');
    expect(normalizeVirtualPath('home/../../..')).toBe('/');
    expect(normalizeVirtualPath('')).toBe('/');
  });

  it('never reads files above the host root through ".." segments', async () => {
    await expect(readLocalFile(server, '/../sibling.txt', root)).rejects.toThrow(/Path not found/);
    await expect(readLocalRaw(server, '/../../sibling.txt', root)).rejects.toThrow(/Path not found/);
    const listing = await listLocalDirectory(server, '/../..', root);
    expect(listing.path).toBe('/');
    expect(listing.entries.map((e) => e.name).sort()).toEqual(['home', 'srv']);
  });

  it('rejects absolute and relative symlinks that resolve outside the root', async () => {
    for (const target of ['/home/ops/escape-file', '/home/ops/relative-escape', '/home/ops/escape-dir/payload.txt']) {
      await expect(readLocalFile(server, target, root), target).rejects.toThrow(/outside permitted root/);
      await expect(readLocalRaw(server, target, root), target).rejects.toThrow(/outside permitted root/);
    }
    await expect(listLocalDirectory(server, '/home/ops/escape-dir', root)).rejects.toThrow(/outside permitted root/);
    await expect(canonicalizeLocalDiskPath(root, '/home/ops/escape-dir')).rejects.toThrow(/outside permitted root/);
  });

  it('follows symlinks that stay inside the root', async () => {
    const viaLink = await readLocalFile(server, '/home/ops/notes-link', root);
    expect(viaLink.content).toBe('hello notes');
    const dirViaLink = await listLocalDirectory(server, '/home/ops/docs-link', root);
    expect(dirViaLink.entries.map((e) => e.name)).toContain('notes.txt');
  });

  it('lists home by default and labels symlinks without resolving escaping targets as directories', async () => {
    const listing = await listLocalDirectory(server, '~', root);
    expect(listing.path).toBe('/home/ops');
    expect(listing.homePath).toBe('/home/ops');
    const byName = new Map(listing.entries.map((e) => [e.name, e]));
    expect(byName.get('docs')).toMatchObject({ kind: 'dir', isDir: true });
    expect(byName.get('docs-link')).toMatchObject({ kind: 'symlink', isDir: true, linkTarget: 'docs' });
    expect(byName.get('escape-dir')).toMatchObject({ kind: 'symlink', isDir: false });
  });

  it('classifies text and binary previews', async () => {
    const text = await readLocalFile(server, '/home/ops/docs/notes.txt', root);
    expect(text).toMatchObject({ isBinary: false, content: 'hello notes', source: 'local-fs', size: 11 });
    const bin = await readLocalFile(server, '/home/ops/docs/blob.bin', root);
    expect(bin.isBinary).toBe(true);
    expect(bin.content).toBeUndefined();
    await expect(readLocalFile(server, '/home/ops/docs', root)).rejects.toThrow(/directory/i);
  });

  it('rejects unsafe upload filenames', () => {
    for (const bad of ['', '   ', '.', '..', 'a/b', '../x', 'a\\b', 'x\u0000y', 'line\nbreak']) {
      expect(() => validateUploadFilename(bad), JSON.stringify(bad)).toThrow(/Invalid upload filename/);
    }
    expect(validateUploadFilename('  report 2026.pdf ')).toBe('report 2026.pdf');
  });

  it('uploads into the requested directory and refuses symlinks, directories and escapes', async () => {
    const ok = await uploadLocalFile(server, '/home/ops/docs', 'new.txt', Buffer.from('fresh'), root);
    expect(ok).toEqual({ path: '/home/ops/docs/new.txt', name: 'new.txt', size: 5, source: 'local-fs' });
    expect(fs.readFileSync(path.join(root, 'home/ops/docs/new.txt'), 'utf8')).toBe('fresh');

    const home = await uploadLocalFile(server, '~', 'home.txt', Buffer.from('h'), root);
    expect(home.path).toBe('/home/ops/home.txt');

    const clash = await uploadLocalFile(server, '/home/ops/docs', 'new.txt', Buffer.from('stale'), root).catch((e: unknown) => e);
    expect(clash).toBeInstanceOf(FileExistsError);
    expect(clash).toMatchObject({ statusCode: 409, message: 'A file named new.txt already exists (/home/ops/docs/new.txt)' });
    expect(fs.readFileSync(path.join(root, 'home/ops/docs/new.txt'), 'utf8')).toBe('fresh');
    await uploadLocalFile(server, '/home/ops/docs', 'new.txt', Buffer.from('v2'), root, { overwrite: true });
    expect(fs.readFileSync(path.join(root, 'home/ops/docs/new.txt'), 'utf8')).toBe('v2');
    await expect(
      uploadLocalFile(server, '/home/ops', 'escape-file', Buffer.from('pwn'), root, { overwrite: true }),
    ).rejects.toThrow(/Refusing to overwrite symlink/);

    await expect(uploadLocalFile(server, '/home/ops', 'escape-file', Buffer.from('pwn'), root)).rejects.toThrow(
      /Refusing to overwrite symlink/,
    );
    expect(fs.readFileSync(path.join(outside, 'payload.txt'), 'utf8')).toBe('outside-payload');

    await expect(uploadLocalFile(server, '/home/ops', 'docs', Buffer.from('x'), root)).rejects.toThrow(
      /directory with that name already exists/,
    );
    await expect(uploadLocalFile(server, '/srv/plain-file', 'x.txt', Buffer.from('x'), root)).rejects.toThrow(
      /not a directory/,
    );
    await expect(uploadLocalFile(server, '/home/ops/escape-dir', 'x.txt', Buffer.from('x'), root)).rejects.toThrow(
      /outside permitted root/,
    );
    expect(fs.readdirSync(outside)).toEqual(['payload.txt']);
    await expect(uploadLocalFile(server, '/home/ops', '../x.txt', Buffer.from('x'), root)).rejects.toThrow(
      /Invalid upload filename/,
    );
    await expect(
      uploadLocalFile(server, '/home/ops', 'big.bin', Buffer.alloc(MAX_UPLOAD_BYTES + 1), root),
    ).rejects.toThrow(/upload limit/);
  });
});
