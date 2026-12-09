import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { z } from 'zod';

export const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export const NODE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const FINDING_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
export const OCI_PARAM_RE = /^[a-zA-Z0-9._:-]{2,180}$/;

export function isValidTargetHost(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed || /[\s;&|`$<>\\'"()[\]{}!\n\r\0]/.test(trimmed)) return false;
  return net.isIP(trimmed) !== 0 || HOSTNAME_RE.test(trimmed);
}

export function isValidIpAddress(val: string): boolean {
  const trimmed = val.trim();
  return net.isIP(trimmed) !== 0;
}

export const TargetHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .refine(isValidTargetHost, { message: 'Invalid IPv4, IPv6, or hostname target' });

export const IpAddressSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidIpAddress, { message: 'Invalid IPv4 or IPv6 address' });

export const PortSchema = z.coerce.number().int().min(1).max(65535);

export const NodeIdSchema = z
  .string()
  .trim()
  .regex(NODE_ID_RE, 'Invalid nodeId format');

export const FindingIdSchema = z
  .string()
  .trim()
  .regex(FINDING_ID_RE, 'Invalid findingId format');

export function resolveSafeConfigFilePath(
  rawPath: string,
  allowedRoots: string[] = [
    path.resolve(process.cwd(), 'config'),
    path.resolve(process.cwd(), 'data'),
    '/app/config',
    '/app/data',
  ],
): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Invalid file path');
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new Error('Path traversal ("..") is not permitted');
  }

  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(process.cwd(), trimmed);

  const normalizedRoots = allowedRoots.map((root) => {
    const abs = path.resolve(root);
    try {
      return fs.existsSync(abs) ? fs.realpathSync(abs) : abs;
    } catch {
      return abs;
    }
  });

  if (!fs.existsSync(candidate)) {
    const inLexicalRoot = normalizedRoots.some(
      (r) => candidate === r || candidate.startsWith(`${r}${path.sep}`),
    );
    if (!inLexicalRoot) {
      throw new Error(`Path "${rawPath}" is outside permitted config/data directories`);
    }
    throw new Error(`Configured file not found: ${candidate}`);
  }

  const realTarget = fs.realpathSync(candidate);
  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    throw new Error(`Configured path is not a regular file: ${candidate}`);
  }

  const inAllowedRoot = normalizedRoots.some(
    (r) => realTarget === r || realTarget.startsWith(`${r}${path.sep}`),
  );
  if (!inAllowedRoot) {
    throw new Error(`Path "${rawPath}" resolves outside permitted config/data directories`);
  }

  return realTarget;
}
