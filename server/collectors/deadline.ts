// Time bounds for overview collection and forced-refresh throttling.
/** Upper bound for one host's collection so a single slow host cannot stall the overview poll. */
export const HOST_COLLECTION_DEADLINE_MS = 25_000;
/** Forced refreshes (`?refresh=1`, secrets save) closer together than this reuse the last result. */
export const MIN_FORCED_REFRESH_INTERVAL_MS = 2_000;

export function withDeadline<T>(task: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
    timer.unref?.();
  });
  return Promise.race([task, deadline]).finally(() => clearTimeout(timer));
}
