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
