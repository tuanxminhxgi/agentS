import type { WatchdogConfig } from '../core/config/app-schema.js';
import {
  PAGE_BREAKERS,
  type BreakerCheck,
  type BreakerId,
  type GlobalSignals,
  type PageSignals,
  type RateSample,
  type Trip,
} from './types.js';

// Pure rules: signals in, verdicts out. No database, no clock, no side effect.

// Absorbs the float noise of `baseline + minDelta` and `baseline * factor`.
const EPSILON = 1e-9;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] as number;
  if (sorted.length % 2 === 1) return upper;
  return (((sorted[mid - 1] as number) + upper) / 2);
}

function rate(sample: RateSample): number {
  return sample.total === 0 ? 0 : sample.failed / sample.total;
}

function fmt(value: number): string {
  return String(Number(value.toFixed(3)));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function ok(breaker: BreakerId, note: string): BreakerCheck {
  return { breaker, status: 'ok', note };
}

function insufficient(breaker: BreakerId, note: string): BreakerCheck {
  return { breaker, status: 'insufficient-data', note };
}

function tripped(trip: Trip, note: string): BreakerCheck {
  return { breaker: trip.breaker, status: 'tripped', note, trip };
}

function checkReach(s: PageSignals, cfg: WatchdogConfig): BreakerCheck {
  const rule = cfg.breakers.reach;
  const breaker = 'reach-drop';
  if (s.reach.recent.length < rule.minRecentPosts) {
    return insufficient(
      breaker,
      `${s.reach.recent.length} recent posts with reach data, need ${rule.minRecentPosts}`,
    );
  }
  if (s.reach.baseline.length < rule.minBaselinePosts) {
    return insufficient(
      breaker,
      `${s.reach.baseline.length} baseline posts with reach data, need ${rule.minBaselinePosts}`,
    );
  }
  const recentMedian = median(s.reach.recent) as number;
  const baselineMedian = median(s.reach.baseline) as number;
  if (baselineMedian <= 0) return ok(breaker, 'baseline median reach is 0, nothing to drop from');

  const ratio = recentMedian / baselineMedian;
  const note = `median reach ${fmt(recentMedian)} of ${s.reach.recent.length} recent posts is ${fmt(ratio)} of the baseline median ${fmt(baselineMedian)} (trips below ${fmt(rule.dropRatio)})`;
  if (ratio >= rule.dropRatio) return ok(breaker, note);

  return tripped(
    {
      breaker,
      reason: `${breaker}: median reach ${fmt(recentMedian)} of ${s.reach.recent.length} recent posts vs baseline median ${fmt(baselineMedian)}, ratio ${fmt(ratio)} < ${fmt(rule.dropRatio)}`,
      observed: ratio,
      threshold: rule.dropRatio,
      details: {
        metric: rule.metric,
        metricsWindow: rule.metricsWindow,
        recentMedian,
        baselineMedian,
        recentPosts: s.reach.recent.length,
        baselinePosts: s.reach.baseline.length,
      },
    },
    note,
  );
}

function checkGraph(s: PageSignals, cfg: WatchdogConfig): BreakerCheck {
  const breaker = 'graph-access';
  const tripKinds = new Set(cfg.breakers.graph.tripKinds);
  const matching = s.graph.accessErrors.filter((error) => tripKinds.has(error.kind));
  const kinds = [...new Set(matching.map((error) => error.kind))].sort();
  const managedLost = s.graph.managed === 'missing' || s.graph.managed === 'cannot-publish';

  if (matching.length === 0 && !managedLost) {
    return ok(
      breaker,
      `no ${[...tripKinds].join('/')} errors in the window, page access ${s.graph.managed}`,
    );
  }

  const parts: string[] = [];
  if (matching.length > 0) parts.push(`${matching.length} access error(s): ${kinds.join(', ')}`);
  if (managedLost) parts.push(`page is ${s.graph.managed} among the managed pages`);
  const reason = `${breaker}: ${parts.join('; ')} (trips at 1)`;
  return tripped(
    {
      breaker,
      reason,
      observed: matching.length + (managedLost ? 1 : 0),
      threshold: 1,
      details: { errorKinds: kinds, errorCount: matching.length, managed: s.graph.managed },
    },
    reason,
  );
}

function checkNegativeComments(s: PageSignals, cfg: WatchdogConfig): BreakerCheck {
  const rule = cfg.breakers.negativeComments;
  const breaker = 'negative-comments';
  const { recent, baseline } = s.comments;
  if (recent.total < rule.minComments) {
    return insufficient(
      breaker,
      `${recent.total} classified comments in the window, need ${rule.minComments}`,
    );
  }
  const share = rate(recent);
  const baselineShare = rate(baseline);
  const threshold = Math.max(rule.minShare, baselineShare * rule.factor);
  const note = `${recent.failed}/${recent.total} negative or abusive (share ${fmt(share)}), trips at ${fmt(threshold)} (baseline share ${fmt(baselineShare)} x ${fmt(rule.factor)}, minimum ${fmt(rule.minShare)})`;
  if (share + EPSILON < threshold) return ok(breaker, note);

  return tripped(
    {
      breaker,
      reason: `${breaker}: ${recent.failed}/${recent.total} comments negative or abusive, share ${fmt(share)} >= ${fmt(threshold)}`,
      observed: share,
      threshold,
      details: {
        recent,
        baseline,
        baselineShare,
        factor: rule.factor,
        minShare: rule.minShare,
      },
    },
    note,
  );
}

function checkScheduling(s: PageSignals, cfg: WatchdogConfig): BreakerCheck {
  const rule = cfg.breakers.scheduling;
  const breaker = 'scheduling-failures';
  const failures = s.scheduling.failures;
  const publishErrors = failures.filter((failure) => failure.source === 'publish-error').length;
  const postsFailed = failures.length - publishErrors;
  const note = `${failures.length} scheduling failures in the window (${publishErrors} publish errors, ${postsFailed} failed posts), trips at ${rule.maxFailures}`;
  if (failures.length < rule.maxFailures) return ok(breaker, note);

  return tripped(
    {
      breaker,
      reason: `${breaker}: ${failures.length} failures (${publishErrors} publish errors, ${postsFailed} failed posts) >= ${rule.maxFailures}`,
      observed: failures.length,
      threshold: rule.maxFailures,
      details: {
        publishErrors,
        postsFailed,
        kinds: [...new Set(failures.map((failure) => failure.kind ?? 'unknown'))].sort(),
      },
    },
    note,
  );
}

export function evaluatePageBreakers(s: PageSignals, cfg: WatchdogConfig): BreakerCheck[] {
  const checks: Record<(typeof PAGE_BREAKERS)[number], BreakerCheck> = {
    'reach-drop': checkReach(s, cfg),
    'graph-access': checkGraph(s, cfg),
    'negative-comments': checkNegativeComments(s, cfg),
    'scheduling-failures': checkScheduling(s, cfg),
  };
  return PAGE_BREAKERS.map((breaker) => checks[breaker]);
}

interface RateRule {
  factor: number;
  minDelta: number;
  minSamples: number;
  maxRateWithoutBaseline: number;
}

function checkRate(
  breaker: BreakerId,
  label: string,
  sample: { recent: RateSample; baseline: RateSample },
  rule: RateRule,
): BreakerCheck {
  const { recent, baseline } = sample;
  if (recent.total < rule.minSamples) {
    return insufficient(
      breaker,
      `${recent.total} ${label} in the window, need ${rule.minSamples}`,
    );
  }
  const recentRate = rate(recent);
  const baselineRate = rate(baseline);
  const hasBaseline = baseline.total >= rule.minSamples;
  const threshold = hasBaseline
    ? Math.max(baselineRate * rule.factor, baselineRate + rule.minDelta)
    : rule.maxRateWithoutBaseline;
  const basis = hasBaseline
    ? `baseline ${baseline.failed}/${baseline.total} = ${fmt(baselineRate)}`
    : `no baseline (${baseline.total}/${rule.minSamples} samples), fixed ceiling`;
  const note = `${recent.failed}/${recent.total} = ${fmt(recentRate)}, trips at ${fmt(threshold)} (${basis})`;
  if (recentRate + EPSILON < threshold) return ok(breaker, note);

  return tripped(
    {
      breaker,
      reason: `${breaker}: ${label} ${recent.failed}/${recent.total} = ${fmt(recentRate)} >= ${fmt(threshold)} (${basis})`,
      observed: recentRate,
      threshold,
      details: { recent, baseline, baselineRate, hasBaseline },
    },
    note,
  );
}

export function evaluateGlobalBreakers(s: GlobalSignals, cfg: WatchdogConfig): BreakerCheck[] {
  return [
    checkRate('review-rejection-rate', 'reviews rejected', s.reviews, cfg.global.reviewRejection),
    checkRate('guard-failure-rate', 'drafts failing the guard', s.guards, cfg.global.guardFailure),
  ];
}

export function metaAuthTrip(message: string): Trip {
  const text = oneLine(message);
  return {
    breaker: 'meta-auth',
    reason: `meta-auth: ${text === '' ? 'Meta rejected the access token' : text}`,
    observed: 1,
    threshold: 1,
    details: { message: text },
  };
}
