import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WatchdogConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import {
  evaluateGlobalBreakers,
  evaluatePageBreakers,
  median,
  metaAuthTrip,
} from '../../src/watchdog/breakers.js';
import { tripAllPages, tripPage } from '../../src/watchdog/trip.js';
import type { GlobalSignals, PageSignals, Trip } from '../../src/watchdog/types.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { getPageState } from '../../src/db/repositories/page-state.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const cfg = WatchdogConfigSchema.parse({});
const NOW = new Date('2026-03-01T06:00:00Z');

function page(patch: Partial<PageSignals> = {}): PageSignals {
  return {
    pageId: asPageId('alpha-news'),
    now: NOW,
    recentSince: NOW,
    reach: { recent: [], baseline: [] },
    graph: { accessErrors: [], managed: 'ok' },
    comments: { recent: { failed: 0, total: 0 }, baseline: { failed: 0, total: 0 } },
    scheduling: { failures: [] },
    ...patch,
  };
}

function global(patch: Partial<GlobalSignals> = {}): GlobalSignals {
  return {
    now: NOW,
    recentSince: NOW,
    reviews: { recent: { failed: 0, total: 0 }, baseline: { failed: 0, total: 0 } },
    guards: { recent: { failed: 0, total: 0 }, baseline: { failed: 0, total: 0 } },
    ...patch,
  };
}

const status = (checks: { breaker: string; status: string }[], id: string) =>
  checks.find((c) => c.breaker === id)?.status;

describe('edge: median', () => {
  it('handles duplicates, negatives and a large even list', () => {
    expect(median([2, 2, 2, 2])).toBe(2);
    expect(median([-5, -1])).toBe(-3);
    expect(median([10, 0, 5, 5, 7, 3])).toBe(5);
  });
});

describe('edge: page breakers', () => {
  it('reach: even-length recent list uses the mean of the middle two', () => {
    const baseline = Array.from({ length: 10 }, () => 1000);
    // median(100, 200, 300, 400) = 250 -> 0.25 < 0.3
    const checks = evaluatePageBreakers(page({ reach: { recent: [400, 100, 300, 200], baseline } }), cfg);
    expect(status(checks, 'reach-drop')).toBe('tripped');
  });

  it('reach: respects a configured dropRatio and minimum counts', () => {
    const custom = WatchdogConfigSchema.parse({
      breakers: { reach: { dropRatio: 0.5, minRecentPosts: 1, minBaselinePosts: 3 } },
    });
    const checks = evaluatePageBreakers(
      page({ reach: { recent: [400], baseline: [1000, 1000, 1000] } }),
      custom,
    );
    expect(status(checks, 'reach-drop')).toBe('tripped');
  });

  it('reach: a zero baseline with insufficient posts stays insufficient-data', () => {
    const checks = evaluatePageBreakers(page({ reach: { recent: [0, 0, 0], baseline: [0] } }), cfg);
    expect(status(checks, 'reach-drop')).toBe('insufficient-data');
  });

  it('graph: counts error + lost page together and ignores non-trip kinds when managed is ok', () => {
    const checks = evaluatePageBreakers(
      page({
        graph: {
          accessErrors: [
            { kind: 'auth', at: NOW },
            { kind: 'permission', at: NOW },
            { kind: 'transient', at: NOW },
          ],
          managed: 'missing',
        },
      }),
      cfg,
    );
    const graph = checks.find((c) => c.breaker === 'graph-access');
    expect(graph?.status).toBe('tripped');
    expect(graph?.trip?.observed).toBe(3);
    expect(graph?.trip?.reason).toContain('auth');
    expect(graph?.trip?.reason).toContain('permission');
    expect(graph?.trip?.reason).not.toContain('transient');
  });

  it('graph: an empty tripKinds list only trips on a lost page', () => {
    const custom = WatchdogConfigSchema.parse({ breakers: { graph: { tripKinds: ['x'] } } });
    const errors = [{ kind: 'restricted', at: NOW }];
    expect(
      status(evaluatePageBreakers(page({ graph: { accessErrors: errors, managed: 'ok' } }), custom), 'graph-access'),
    ).toBe('ok');
    expect(
      status(
        evaluatePageBreakers(page({ graph: { accessErrors: errors, managed: 'cannot-publish' } }), custom),
        'graph-access',
      ),
    ).toBe('tripped');
  });

  it('negative: exactly the minimum share trips, one below the minimum count is insufficient', () => {
    const quiet = { failed: 0, total: 100 };
    const at = (failed: number, total: number) =>
      status(
        evaluatePageBreakers(page({ comments: { recent: { failed, total }, baseline: quiet } }), cfg),
        'negative-comments',
      );
    expect(at(10, 20)).toBe('tripped'); // 0.5 >= max(0.5, 0)
    expect(at(9, 20)).toBe('ok');
    expect(at(20, 20)).toBe('tripped');
    expect(at(20, 19)).toBe('insufficient-data');
  });

  it('negative: an empty baseline falls back to minShare', () => {
    const checks = evaluatePageBreakers(
      page({
        comments: {
          recent: { failed: 11, total: 20 },
          baseline: { failed: 0, total: 0 },
        },
      }),
      cfg,
    );
    const neg = checks.find((c) => c.breaker === 'negative-comments');
    expect(neg?.status).toBe('tripped');
    expect(neg?.trip?.threshold).toBe(0.5);
  });

  it('scheduling: a configured maxFailures and a single-source flood both trip', () => {
    const custom = WatchdogConfigSchema.parse({ breakers: { scheduling: { maxFailures: 1 } } });
    const failures = [{ source: 'post-failed' as const, at: NOW, kind: null }];
    expect(status(evaluatePageBreakers(page({ scheduling: { failures } }), custom), 'scheduling-failures')).toBe(
      'tripped',
    );
    const many = Array.from({ length: 5 }, () => ({ source: 'publish-error' as const, at: NOW, kind: null }));
    const result = evaluatePageBreakers(page({ scheduling: { failures: many } }), cfg).find(
      (c) => c.breaker === 'scheduling-failures',
    );
    expect(result?.trip).toMatchObject({ observed: 5, threshold: 3 });
  });

  it('does not mutate its input signals', () => {
    const signals = page({ reach: { recent: [3, 1, 2], baseline: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0] } });
    const copy = structuredClone(signals);
    evaluatePageBreakers(signals, cfg);
    expect(signals).toEqual(copy);
  });
});

describe('edge: global breakers', () => {
  it('baseline of exactly minSamples (20) is used; 19 falls back to the fixed ceiling', () => {
    // with baseline 4/20 = 0.2 -> threshold max(0.4, 0.4) = 0.4; recent 15/30 = 0.5 trips
    // recent 11/30 = 0.367 is ok against the baseline, but would also be ok against 0.7
    const withBaseline = evaluateGlobalBreakers(
      global({ reviews: { recent: { failed: 13, total: 30 }, baseline: { failed: 4, total: 20 } } }),
      cfg,
    );
    expect(status(withBaseline, 'review-rejection-rate')).toBe('tripped'); // 0.433 >= 0.4
    const without = evaluateGlobalBreakers(
      global({ reviews: { recent: { failed: 13, total: 30 }, baseline: { failed: 4, total: 19 } } }),
      cfg,
    );
    expect(status(without, 'review-rejection-rate')).toBe('ok'); // ceiling 0.7
  });

  it('a high baseline cannot push the threshold above 1 silently: factor beats delta', () => {
    // baseline 0.6 -> max(1.2, 0.8) = 1.2: a 100% rate cannot trip against a bad baseline
    const checks = evaluateGlobalBreakers(
      global({ guards: { recent: { failed: 30, total: 30 }, baseline: { failed: 24, total: 40 } } }),
      cfg,
    );
    expect(status(checks, 'guard-failure-rate')).toBe('ok');
  });

  it('a zero-total recent sample is insufficient, never a divide-by-zero trip', () => {
    const checks = evaluateGlobalBreakers(global(), cfg);
    expect(checks.map((c) => c.status)).toEqual(['insufficient-data', 'insufficient-data']);
  });

  it('a tripped check carries a trip whose breaker matches the check', () => {
    const checks = evaluateGlobalBreakers(
      global({ guards: { recent: { failed: 30, total: 30 }, baseline: { failed: 0, total: 0 } } }),
      cfg,
    );
    for (const check of checks) {
      if (check.status === 'tripped') expect(check.trip?.breaker).toBe(check.breaker);
      else expect(check.trip).toBeUndefined();
    }
    expect(status(checks, 'guard-failure-rate')).toBe('tripped');
  });

  it('respects a configured minSamples', () => {
    const custom = WatchdogConfigSchema.parse({ global: { reviewRejection: { minSamples: 5 } } });
    const checks = evaluateGlobalBreakers(
      global({ reviews: { recent: { failed: 5, total: 5 }, baseline: { failed: 0, total: 0 } } }),
      custom,
    );
    expect(status(checks, 'review-rejection-rate')).toBe('tripped');
  });
});

describe('edge: metaAuthTrip', () => {
  it('collapses whitespace and keeps the message in details', () => {
    const trip = metaAuthTrip('  a \t b\n\n c ');
    expect(trip.reason).toBe('meta-auth: a b c');
    expect(trip.details).toEqual({ message: 'a b c' });
  });
});

describe.skipIf(!hasTestDb())('edge: trip', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  const runId = newRunId();
  const alpha = asPageId('alpha-news');
  const beta = asPageId('beta-tech');
  const trip: Trip = {
    breaker: 'meta-auth',
    reason: 'meta-auth: token rejected',
    observed: 1,
    threshold: 1,
    details: {},
  };

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });
  afterAll(async () => {
    await testDb?.drop();
  });

  it('tripAllPages with no pages does nothing', async () => {
    expect(await tripAllPages(testDb.db, [], trip, { runId })).toEqual([]);
  });

  it('dry run on an already paused page reports alreadyPaused and writes nothing', async () => {
    await tripPage(testDb.db, alpha, trip, { runId });
    const before = await listEvents(testDb.db, alpha, { type: 'watchdog.trip' });
    const result = await tripPage(testDb.db, alpha, trip, { runId, dryRun: true });
    expect(result).toEqual({ newlyPaused: false, alreadyPaused: true });
    expect(await listEvents(testDb.db, alpha, { type: 'watchdog.trip' })).toHaveLength(before.length);
  });

  it('a page-level trip with global: true prefixes the reason and flags the event', async () => {
    await tripPage(testDb.db, beta, trip, { runId, global: true });
    expect((await getPageState(testDb.db, beta)).reason).toBe('global:meta-auth: token rejected');
    const events = await listEvents(testDb.db, beta, { type: 'watchdog.trip' });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ global: true, breaker: 'meta-auth' });
  });

  it('an unknown page throws instead of pretending to pause', async () => {
    await expect(tripPage(testDb.db, asPageId('nope-page'), trip, { runId })).rejects.toThrow();
  });
});
