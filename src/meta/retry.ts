// Exponential backoff with full jitter. The caller decides which errors are worth repeating.
import { setTimeout as delay } from 'node:timers/promises';
import type { MetaConfig } from '../core/config/app-schema.js';
import { MetaRateLimitError } from './errors.js';

export type RetryPolicy = MetaConfig['retry'];

/** `attempt` is the number of the attempt that just failed, starting at 1. */
export function backoffDelay(
  attempt: number,
  policy: RetryPolicy,
  random: () => number = Math.random,
): number {
  return random() * Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: {
    policy: RetryPolicy;
    retryOn: (e: unknown) => boolean;
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
    onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  },
): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => delay(ms));
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt >= opts.policy.maxAttempts || !opts.retryOn(error)) throw error;
      const retryAfterMs = error instanceof MetaRateLimitError ? (error.retryAfterMs ?? 0) : 0;
      const delayMs = Math.max(backoffDelay(attempt, opts.policy, opts.random), retryAfterMs);
      opts.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
}
