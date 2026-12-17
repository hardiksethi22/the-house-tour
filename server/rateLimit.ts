import type { IncomingMessage } from 'node:http';
import { normalizeIp } from './auth.js';

export type RateLimitScope = 'login' | 'pin';

export const DEFAULT_RATE_LIMIT_MAX_FAILURES = 5;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_KEYS = 10_000;

export interface RateLimitCheckResult {
  limited: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * In-memory fixed-window-per-event sliding rate limiter keyed by scope and normalized client IP.
 */
export class AuthRateLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options?: { maxFailures?: number; windowMs?: number; now?: () => number }) {
    this.maxFailures = options?.maxFailures ?? DEFAULT_RATE_LIMIT_MAX_FAILURES;
    this.windowMs = options?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
    this.now = options?.now ?? (() => Date.now());
  }

  private bucketKey(scope: RateLimitScope, clientIp: string): string {
    return `${scope}:${clientIp || 'unknown'}`;
  }

  private pruneBucket(key: string, currentNow: number): number[] {
    const existing = this.buckets.get(key);
    if (!existing || existing.length === 0) return [];
    const cutoff = currentNow - this.windowMs;
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.buckets.delete(key);
    } else if (recent.length !== existing.length) {
      this.buckets.set(key, recent);
    }
    return recent;
  }

  check(scope: RateLimitScope, clientIp: string): RateLimitCheckResult {
    const currentNow = this.now();
    const key = this.bucketKey(scope, clientIp);
    const recent = this.pruneBucket(key, currentNow);
    if (recent.length >= this.maxFailures) {
      const oldestTs = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + this.windowMs - currentNow) / 1000));
      return { limited: true, remaining: 0, retryAfterSeconds };
    }
    return {
      limited: false,
      remaining: Math.max(0, this.maxFailures - recent.length),
      retryAfterSeconds: 0,
    };
  }

  recordFailure(scope: RateLimitScope, clientIp: string): RateLimitCheckResult {
    const currentNow = this.now();
    const key = this.bucketKey(scope, clientIp);
    const recent = this.pruneBucket(key, currentNow);
    recent.push(currentNow);
    if (!this.buckets.has(key) && this.buckets.size >= MAX_TRACKED_KEYS) {
      for (const existingKey of Array.from(this.buckets.keys())) {
        this.pruneBucket(existingKey, currentNow);
        if (this.buckets.size < MAX_TRACKED_KEYS) break;
      }
      if (this.buckets.size >= MAX_TRACKED_KEYS) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey) this.buckets.delete(oldestKey);
      }
    }
    this.buckets.set(key, recent);
    return this.check(scope, clientIp);
  }

  reset(scope: RateLimitScope, clientIp: string): void {
    this.buckets.delete(this.bucketKey(scope, clientIp));
  }
}

export function getClientRateLimitIp(req: IncomingMessage): string {
  return normalizeIp(req.socket?.remoteAddress) || 'unknown';
}

const runtimeLimiters = new WeakMap<object, AuthRateLimiter>();

export function getAuthRateLimiterForRuntime(runtimeKey: object): AuthRateLimiter {
  let limiter = runtimeLimiters.get(runtimeKey);
  if (!limiter) {
    limiter = new AuthRateLimiter();
    runtimeLimiters.set(runtimeKey, limiter);
  }
  return limiter;
}
