import React, { useEffect, useState } from 'react';

export type StreamState = 'connecting' | 'live' | 'reconnecting' | 'paused' | 'static';

interface FreshnessIndicatorProps {
  /** Epoch ms of the last applied snapshot, or null before the first one. */
  lastUpdatedAt: number | null;
  streamState: StreamState;
  /** Age (seconds) after which the data is labelled stale. */
  staleAfterSec: number;
}

function formatAge(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  return `${Math.floor(sec / 3600)}h`;
}

/**
 * Owns the once-per-second age tick so that only this leaf rerenders, not the
 * whole workspace. The tick is suspended while the tab is hidden.
 */
export const FreshnessIndicator: React.FC<FreshnessIndicatorProps> = ({
  lastUpdatedAt,
  streamState,
  staleAfterSec,
}) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let timer: number | null = null;
    const start = () => {
      if (timer === null && document.visibilityState !== 'hidden') {
        setNow(Date.now());
        timer = window.setInterval(() => setNow(Date.now()), 1000);
      }
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => (document.visibilityState === 'hidden' ? stop() : start());
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const ageSec = lastUpdatedAt === null ? null : Math.max(0, Math.floor((now - lastUpdatedAt) / 1000));
  const stale = ageSec !== null && ageSec >= staleAfterSec;
  const label =
    ageSec === null ? '—' : stale ? `stale · ${formatAge(ageSec)}` : formatAge(ageSec);
  // Attributes change only on state transitions; the visible age is the only per-second update.
  const description =
    ageSec === null
      ? 'No data received yet'
      : stale
        ? 'Time since last update. Data may be out of date.'
        : streamState === 'reconnecting'
          ? 'Time since last update. Reconnecting to the server.'
          : 'Time since last update';

  return (
    <span
      className={`font-mono text-[11px] tabular-nums ${stale ? 'text-amber-400' : 'ink-3'}`}
      title={description}
      data-testid="freshness-indicator"
    >
      <span className="sr-only">{description}: </span>
      {label}
    </span>
  );
};

export function streamStateLabel(state: StreamState, demoMode: boolean): string {
  if (demoMode) return 'Demo Sandbox';
  switch (state) {
    case 'live':
      return 'Live Stream';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'paused':
      return 'Paused (tab hidden)';
    case 'connecting':
      return 'Connecting…';
    default:
      return 'Snapshot';
  }
}
