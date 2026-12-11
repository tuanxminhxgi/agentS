import { describe, expect, it } from 'vitest';

import { MetaAuthError, MetaRateLimitError, MetaTransientError } from '../../src/meta/errors.js';
import { isRetryable } from '../../src/meta/errors.js';
import { type RetryPolicy, backoffDelay, withRetry } from '../../src/meta/retry.js';

const POLICY: RetryPolicy = { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 5000 };

/** Runs `withRetry` on a function that fails with `errors` in turn and then returns 'ok'. */
function run(errors: Error[]) {
  const slept: number[] = [];
  const attempts: number[] = [];
  const result = withRetry(
    (attempt) => {
      attempts.push(attempt);
      const error = errors[attempt - 1];
      return error ? Promise.reject(error) : Promise.resolve('ok');
    },
    {
      policy: POLICY,
      retryOn: isRetryable,
      random: () => 0.5,
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    },
  );
  return { result, slept, attempts };
}

describe('backoffDelay', () => {
  const CAPS = [1000, 2000, 4000, 5000, 5000];

  it.each([0, 0.5, 1])('is random() = %s times the capped exponential', (value) => {
    const delays = CAPS.map((_, index) => backoffDelay(index + 1, POLICY, () => value));
    expect(delays).toEqual(CAPS.map((cap) => cap * value));
  });
});

describe('withRetry', () => {
  const transient = () => new MetaTransientError('boom');

  it('returns the first success', async () => {
    const { result, slept, attempts } = run([transient(), transient()]);
    await expect(result).resolves.toBe('ok');
    expect(attempts).toEqual([1, 2, 3]);
    expect(slept).toEqual([500, 1000]);
  });

  it('stops after maxAttempts and throws the last error', async () => {
    const errors = [transient(), transient(), transient(), transient(), transient()];
    const { result, slept, attempts } = run(errors);
    await expect(result).rejects.toBe(errors[3]);
    expect(attempts).toEqual([1, 2, 3, 4]);
    expect(slept).toHaveLength(3);
  });

  it('waits retryAfterMs when it is larger than the backoff', async () => {
    const { result, slept } = run([
      new MetaRateLimitError('slow', { retryAfterMs: 9000 }),
      new MetaRateLimitError('slow', { retryAfterMs: 1 }),
    ]);
    await expect(result).resolves.toBe('ok');
    expect(slept).toEqual([9000, 1000]);
  });

  it('does not retry a non-retryable error', async () => {
    const error = new MetaAuthError('expired');
    const { result, slept, attempts } = run([error]);
    await expect(result).rejects.toBe(error);
    expect(attempts).toEqual([1]);
    expect(slept).toEqual([]);
  });

  it('reports each retry', async () => {
    const seen: { attempt: number; delayMs: number }[] = [];
    await withRetry(
      (attempt) => (attempt === 1 ? Promise.reject(transient()) : Promise.resolve(attempt)),
      {
        policy: POLICY,
        retryOn: isRetryable,
        random: () => 0.5,
        sleep: () => Promise.resolve(),
        onRetry: ({ attempt, delayMs }) => seen.push({ attempt, delayMs }),
      },
    );
    expect(seen).toEqual([{ attempt: 1, delayMs: 500 }]);
  });
});
