import { describe, expect, it } from 'vitest';

import { WatchdogConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId } from '../../src/core/ids.js';
import {
  evaluateGlobalBreakers,
  evaluatePageBreakers,
  median,
  metaAuthTrip,
} from '../../src/watchdog/breakers.js';
import {
  PAGE_BREAKERS,
  type BreakerCheck,
  type GlobalSignals,
  type PageSignals,
} from '../../src/watchdog/types.js';

const cfg = WatchdogConfigSchema.parse({});
const NOW = new Date('2026-03-01T06:00:00Z');

function pageSignals(patch: Partial<PageSignals> = {}): PageSignals {
  return {
    pageId: asPageId('alpha-news'),
    now: NOW,
    recentSince: new Date('2026-02-28T06:00:00Z'),
    reach: { recent: [], baseline: [] },
    graph: { accessErrors: [], managed: 'ok' },
    comments: { recent: { failed: 0, total: 0 }, baseline: { failed: 0, total: 0 } },
    scheduling: { failures: [] },
    ...patch,
  };
}

function globalSignals(patch: Partial<GlobalSignals> = {}): GlobalSignals {
  return {
    now: NOW,
    recentSince: new Date('2026-02-28T06:00:00Z'),
    reviews: { recent: { failed: 0, total: 0 }, baseline: { failed: 0, total: 0 } },
    guards: { recent: { failed: 0, total: 0 }, baseline: { failed: 0, total: 0 } },
    ...patch,
  };
}

function pick(checks: BreakerCheck[], breaker: string): BreakerCheck {
  const found = checks.find((check) => check.breaker === breaker);
  if (!found) throw new Error(`no check for ${breaker}`);
  return found;
}

const baseline10 = (value: number) => Array.from({ length: 10 }, () => value);
const failures = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    source: i % 2 === 0 ? ('publish-error' as const) : ('post-failed' as const),
    at: NOW,
    kind: 'transient',
  }));

describe('median', () => {
  it('handles empty, odd and even inputs without mutating', () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    const input = [9, 1, 5];
    expect(median(input)).toBe(5);
    expect(input).toEqual([9, 1, 5]);
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });
});

describe('evaluatePageBreakers', () => {
  it('returns one check per page breaker, in order', () => {
    const checks = evaluatePageBreakers(pageSignals(), cfg);
    expect(checks.map((check) => check.breaker)).toEqual([...PAGE_BREAKERS]);
  });

  describe('reach-drop', () => {
    const check = (recent: number[], baseline: number[] = baseline10(1000)) =>
      pick(evaluatePageBreakers(pageSignals({ reach: { recent, baseline } }), cfg), 'reach-drop');

    it('trips when the recent median is under 30% of the baseline median', () => {
      const result = check([200, 250, 100]);
      expect(result.status).toBe('tripped');
      expect(result.trip?.reason.startsWith('reach-drop:')).toBe(true);
      expect(result.trip?.reason).toContain('0.2');
      expect(result.trip?.reason).toContain('0.3');
      expect(result.trip).toMatchObject({ breaker: 'reach-drop', observed: 0.2, threshold: 0.3 });
      expect(result.trip?.details).toMatchObject({ recentMedian: 200, baselineMedian: 1000 });
    });

    it('stays ok just above the ratio, and at exactly the ratio', () => {
      expect(check([400, 350, 300]).status).toBe('ok');
      expect(check([300, 300, 300]).status).toBe('ok');
    });

    it('is not fooled by one dead post', () => {
      expect(check([0, 900, 1000]).status).toBe('ok');
    });

    it('has insufficient data with 2 recent or 9 baseline posts', () => {
      expect(check([200, 250]).status).toBe('insufficient-data');
      expect(check([200, 250, 100], baseline10(1000).slice(1)).status).toBe('insufficient-data');
      expect(check([], []).status).toBe('insufficient-data');
    });

    it('does not trip on a zero baseline', () => {
      expect(check([0, 0, 0], baseline10(0)).status).toBe('ok');
    });
  });

  describe('graph-access', () => {
    const check = (patch: Partial<PageSignals['graph']>) =>
      pick(
        evaluatePageBreakers(
          pageSignals({ graph: { accessErrors: [], managed: 'ok', ...patch } }),
          cfg,
        ),
        'graph-access',
      );

    it('trips on one restricted error', () => {
      const result = check({ accessErrors: [{ kind: 'restricted', at: NOW }] });
      expect(result.status).toBe('tripped');
      expect(result.trip?.reason.startsWith('graph-access:')).toBe(true);
      expect(result.trip?.reason).toContain('restricted');
      expect(result.trip).toMatchObject({ observed: 1, threshold: 1 });
    });

    it('does not trip on a rate-limit error', () => {
      expect(check({ accessErrors: [{ kind: 'rate-limit', at: NOW }] }).status).toBe('ok');
    });

    it('trips when the page is missing or cannot publish', () => {
      expect(check({ managed: 'missing' }).status).toBe('tripped');
      expect(check({ managed: 'cannot-publish' }).status).toBe('tripped');
    });

    it('is ok when the managed status is unknown and there are no errors', () => {
      expect(check({ managed: 'unknown' }).status).toBe('ok');
    });

    it('follows a configured tripKinds list', () => {
      const custom = WatchdogConfigSchema.parse({ breakers: { graph: { tripKinds: ['transient'] } } });
      const signals = pageSignals({
        graph: { accessErrors: [{ kind: 'transient', at: NOW }], managed: 'ok' },
      });
      expect(pick(evaluatePageBreakers(signals, custom), 'graph-access').status).toBe('tripped');
    });
  });

  describe('negative-comments', () => {
    const check = (
      recent: { failed: number; total: number },
      baseline: { failed: number; total: number },
    ) =>
      pick(
        evaluatePageBreakers(pageSignals({ comments: { recent, baseline } }), cfg),
        'negative-comments',
      );

    it('trips on 12/20 negative against a quiet baseline', () => {
      const result = check({ failed: 12, total: 20 }, { failed: 2, total: 100 });
      expect(result.status).toBe('tripped');
      expect(result.trip?.reason.startsWith('negative-comments:')).toBe(true);
      expect(result.trip?.reason).toContain('12/20');
      expect(result.trip).toMatchObject({ observed: 0.6, threshold: 0.5 });
    });

    it('is ok at 9/20', () => {
      expect(check({ failed: 9, total: 20 }, { failed: 2, total: 100 }).status).toBe('ok');
    });

    it('needs the minimum comment count', () => {
      expect(check({ failed: 19, total: 19 }, { failed: 2, total: 100 }).status).toBe(
        'insufficient-data',
      );
    });

    it('scales the threshold with a noisy baseline', () => {
      // baseline 0.3 x factor 3 = 0.9
      expect(check({ failed: 15, total: 20 }, { failed: 30, total: 100 }).status).toBe('ok');
      expect(check({ failed: 19, total: 20 }, { failed: 30, total: 100 }).status).toBe('tripped');
    });
  });

  describe('scheduling-failures', () => {
    const check = (count: number) =>
      pick(
        evaluatePageBreakers(pageSignals({ scheduling: { failures: failures(count) } }), cfg),
        'scheduling-failures',
      );

    it('trips at 3 failures of either source', () => {
      const result = check(3);
      expect(result.status).toBe('tripped');
      expect(result.trip?.reason.startsWith('scheduling-failures:')).toBe(true);
      expect(result.trip).toMatchObject({ observed: 3, threshold: 3 });
    });

    it('is ok at 2', () => {
      expect(check(2).status).toBe('ok');
      expect(check(0).status).toBe('ok');
    });
  });
});

describe('evaluateGlobalBreakers', () => {
  it('returns the two rate breakers in order', () => {
    expect(evaluateGlobalBreakers(globalSignals(), cfg).map((check) => check.breaker)).toEqual([
      'review-rejection-rate',
      'guard-failure-rate',
    ]);
  });

  const cases = [
    { breaker: 'review-rejection-rate', key: 'reviews' },
    { breaker: 'guard-failure-rate', key: 'guards' },
  ] as const;

  for (const { breaker, key } of cases) {
    describe(breaker, () => {
      const check = (
        recent: { failed: number; total: number },
        baseline: { failed: number; total: number },
      ) =>
        pick(evaluateGlobalBreakers(globalSignals({ [key]: { recent, baseline } }), cfg), breaker);

      it('trips against a baseline: 12/30 vs 4/40', () => {
        const result = check({ failed: 12, total: 30 }, { failed: 4, total: 40 });
        expect(result.status).toBe('tripped');
        expect(result.trip?.reason.startsWith(`${breaker}:`)).toBe(true);
        expect(result.trip?.reason).toContain('12/30');
        expect(result.trip?.observed).toBeCloseTo(0.4);
        expect(result.trip?.threshold).toBeCloseTo(0.3);
      });

      it('is ok just below: 8/30 vs 4/40', () => {
        expect(check({ failed: 8, total: 30 }, { failed: 4, total: 40 }).status).toBe('ok');
      });

      it('uses the fixed ceiling with a small baseline', () => {
        expect(check({ failed: 22, total: 30 }, { failed: 5, total: 10 }).status).toBe('tripped');
        expect(check({ failed: 20, total: 30 }, { failed: 5, total: 10 }).status).toBe('ok');
      });

      it('has insufficient data with 19 recent samples', () => {
        expect(check({ failed: 19, total: 19 }, { failed: 4, total: 40 }).status).toBe(
          'insufficient-data',
        );
      });

      it('trips at exactly the threshold despite float noise', () => {
        // baseline 0.1 + minDelta 0.2 = 0.30000000000000004; 9/30 = 0.3
        expect(check({ failed: 9, total: 30 }, { failed: 4, total: 40 }).status).toBe('tripped');
      });
    });
  }

  it('reads each rule from its own sample', () => {
    const checks = evaluateGlobalBreakers(
      globalSignals({
        reviews: { recent: { failed: 12, total: 30 }, baseline: { failed: 4, total: 40 } },
        guards: { recent: { failed: 1, total: 30 }, baseline: { failed: 4, total: 40 } },
      }),
      cfg,
    );
    expect(pick(checks, 'review-rejection-rate').status).toBe('tripped');
    expect(pick(checks, 'guard-failure-rate').status).toBe('ok');
  });
});

describe('metaAuthTrip', () => {
  it('builds a meta-auth trip with a one-line reason', () => {
    const trip = metaAuthTrip('Error validating\naccess token');
    expect(trip).toMatchObject({ breaker: 'meta-auth', observed: 1, threshold: 1 });
    expect(trip.reason).toBe('meta-auth: Error validating access token');
  });

  it('never gives an empty reason', () => {
    expect(metaAuthTrip('  ').reason.length).toBeGreaterThan('meta-auth: '.length);
  });
});
