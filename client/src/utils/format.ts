import type { ContainerImageUpdate } from '../../../shared/types';

/**
 * Formats container memory values given in MiB consistently as MiB or GiB.
 */
export function formatMemoryMb(mb: number | null | undefined): string {
  if (mb === null || mb === undefined || Number.isNaN(mb)) return '—';
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GiB`;
  }
  return `${Math.round(mb)} MiB`;
}

/**
 * Formats a gigabyte figure with at most one decimal (trailing ".0" dropped),
 * and as a whole number from 100 upwards where a decimal adds only noise.
 */
export function formatGb(gb: number | null | undefined): string {
  if (gb === null || gb === undefined || !Number.isFinite(gb)) return '—';
  if (Math.abs(gb) >= 100) return String(Math.round(gb));
  return String(Math.round(gb * 10) / 10);
}

/** Formats a used/total gigabyte pair, e.g. `3.9/12G` or `412/931 GB`. */
export function formatGbUsage(
  used: number | null | undefined,
  total: number | null | undefined,
  unit = 'G',
): string {
  return `${formatGb(used)}/${formatGb(total)}${unit}`;
}

const RAW_DIGEST_RE = /^sha256:[a-f0-9]{12,}$/i;

/**
 * Formats an image update label while keeping digest-only updates compact.
 */
export function formatImageUpdateLabel(
  upd: Pick<ContainerImageUpdate, 'currentTag' | 'latestTag'>,
  digestFallback = 'new digest',
): string {
  const currentIsDigest = RAW_DIGEST_RE.test(upd.currentTag);
  const latestIsDigest = Boolean(upd.latestTag && RAW_DIGEST_RE.test(upd.latestTag));
  if (currentIsDigest || latestIsDigest) {
    return digestFallback === 'tag' ? 'new digest' : digestFallback;
  }
  if (upd.latestTag && upd.latestTag !== upd.currentTag) {
    return `${upd.currentTag} → ${upd.latestTag}`;
  }
  return digestFallback === 'tag' ? `new :${upd.currentTag}` : digestFallback;
}

/**
 * Strips container-internal host mount prefixes (default `/hostfs`) for UI display
 * while preserving the underlying filesystem path for backend requests.
 */
export function normalizeDisplayMountPath(rawPath: string, hostFsPrefix = '/hostfs'): string {
  if (!rawPath) return rawPath;
  const stripped = hostFsPrefix.trim().replace(/^\/+|\/+$/g, '');
  const normalizedPrefix = stripped ? `/${stripped}` : '/hostfs';
  if (rawPath === normalizedPrefix || rawPath === `${normalizedPrefix}/`) {
    return '/';
  }
  if (rawPath.startsWith(`${normalizedPrefix}/`)) {
    return rawPath.slice(normalizedPrefix.length);
  }
  return rawPath;
}
