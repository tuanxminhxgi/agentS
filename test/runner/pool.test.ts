import { describe, expect, it } from 'vitest';

import { runBounded } from '../../src/runner/pool.js';

interface Deferred {
  promise: Promise<number>;
  resolve: (value: number) => void;
}

function deferred(): Deferred {
  let resolve!: (value: number) => void;
  const promise = new Promise<number>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('runBounded', () => {
  it('never runs more than `limit` items at once and keeps input order', async () => {
    const gates = Array.from({ length: 6 }, () => deferred());
    let inFlight = 0;
    let peak = 0;
    const started: number[] = [];

    const run = runBounded([0, 1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        return await gates[item]!.promise;
      } finally {
        inFlight -= 1;
      }
    });

    await tick();
    expect(started).toEqual([0, 1]);
    // finish out of order: the later item first
    gates[1]!.resolve(11);
    await tick();
    expect(started).toEqual([0, 1, 2]);
    for (const [i, gate] of gates.entries()) gate.resolve(i * 10 + 1);

    const results = await run;
    expect(peak).toBe(2);
    expect(results).toEqual([0, 1, 2, 3, 4, 5].map((i) => ({ status: 'fulfilled', value: i * 10 + 1 })));
  });

  it('records a throwing item at its index and still runs the others', async () => {
    const boom = new Error('boom');
    const results = await runBounded(['a', 'b', 'c'], 2, (item, index) => {
      if (item === 'b') return Promise.reject(boom);
      return Promise.resolve(`${item}${index}`);
    });

    expect(results).toEqual([
      { status: 'fulfilled', value: 'a0' },
      { status: 'rejected', reason: boom },
      { status: 'fulfilled', value: 'c2' },
    ]);
  });

  it('records a synchronous throw as a rejection too', async () => {
    const results = await runBounded([1], 1, (): Promise<number> => {
      throw new Error('sync');
    });
    expect(results[0]?.status).toBe('rejected');
  });

  it('works with a limit larger than the item count', async () => {
    const results = await runBounded([1, 2], 10, (n) => Promise.resolve(n * 2));
    expect(results).toEqual([
      { status: 'fulfilled', value: 2 },
      { status: 'fulfilled', value: 4 },
    ]);
  });

  it('resolves an empty list to []', async () => {
    expect(await runBounded([], 3, () => Promise.resolve(1))).toEqual([]);
  });

  it('rejects a limit below 1 with RangeError', async () => {
    const identity = (n: number): Promise<number> => Promise.resolve(n);
    await expect(runBounded([1], 0, identity)).rejects.toBeInstanceOf(RangeError);
    await expect(runBounded([1], -2, identity)).rejects.toBeInstanceOf(RangeError);
    await expect(runBounded([1], Number.NaN, identity)).rejects.toBeInstanceOf(RangeError);
  });
});
