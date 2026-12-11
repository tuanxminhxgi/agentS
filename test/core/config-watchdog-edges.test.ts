import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { AppConfigSchema } from '../../src/core/config/index.js';

/** `at('a.b', 1)` -> `{ a: { b: 1 } }` */
const at = (path: string, value: unknown) =>
  path.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);

const check = (path: string, value: unknown) =>
  AppConfigSchema.safeParse({ watchdog: at(path, value) });

const issuePaths = (path: string, value: unknown) =>
  check(path, value).error?.issues.map((issue) => issue.path.join('.'));

// Bounds of the context pack table: [key, min, max, integer].
const RATE_BOUNDS = ['global.reviewRejection', 'global.guardFailure'].flatMap(
  (group): [string, number, number, boolean][] => [
    [`${group}.factor`, 1, 20, false],
    [`${group}.minDelta`, 0, 1, false],
    [`${group}.minSamples`, 1, 10_000, true],
    [`${group}.maxRateWithoutBaseline`, 0, 1, false],
  ],
);

const BOUNDS: [string, number, number, boolean][] = [
  ['breakers.reach.recentHours', 12, 336, true],
  ['breakers.reach.baselineDays', 7, 180, true],
  ['breakers.reach.minRecentPosts', 1, 50, true],
  ['breakers.reach.minBaselinePosts', 3, 500, true],
  ['breakers.reach.dropRatio', 0.01, 0.99, false],
  ['breakers.graph.windowHours', 1, 168, true],
  ['breakers.negativeComments.windowHours', 1, 168, true],
  ['breakers.negativeComments.baselineDays', 1, 90, true],
  ['breakers.negativeComments.minComments', 1, 10_000, true],
  ['breakers.negativeComments.minShare', 0, 1, false],
  ['breakers.negativeComments.factor', 1, 20, false],
  ['breakers.scheduling.windowHours', 1, 168, true],
  ['breakers.scheduling.maxFailures', 1, 100, true],
  ['global.windowHours', 1, 168, true],
  ['global.baselineDays', 1, 90, true],
  ...RATE_BOUNDS,
  ['moderation.lookbackDays', 1, 30, true],
  ['moderation.batchSize', 1, 200, true],
  ['moderation.maxCommentsPerPage', 1, 5000, true],
  ['moderation.maxHideAttempts', 1, 10, true],
  ['digest.auditSampleShare', 0, 1, false],
  ['digest.bestWorstCount', 0, 20, true],
  ['digest.hiddenCommentsListed', 0, 200, true],
  ['digest.calibrationDays', 1, 365, true],
];

const price = {
  inputPerMTok: 1,
  outputPerMTok: 1,
  cacheWritePerMTok: 1,
  cacheReadPerMTok: 1,
};

describe('watchdog config bounds', () => {
  it.each(BOUNDS)('%s accepts %d..%d and nothing outside', (path, min, max, integer) => {
    expect(check(path, min).success).toBe(true);
    expect(check(path, max).success).toBe(true);
    const step = integer ? 1 : 0.001;
    expect(issuePaths(path, min - step)).toEqual([`watchdog.${path}`]);
    expect(issuePaths(path, max + step)).toEqual([`watchdog.${path}`]);
    if (integer) expect(issuePaths(path, min + 0.5)).toEqual([`watchdog.${path}`]);
  });

  it.each(['breakers.reach.metric', 'breakers.reach.metricsWindow', 'digest.outputDir'])(
    'rejects an empty %s',
    (path) => {
      expect(issuePaths(path, '')).toEqual([`watchdog.${path}`]);
    },
  );

  it('takes any non-empty trip kinds', () => {
    expect(check('breakers.graph.tripKinds', ['transient']).success).toBe(true);
    expect(issuePaths('breakers.graph.tripKinds', ['auth', ''])).toEqual([
      'watchdog.breakers.graph.tripKinds.1',
    ]);
  });
});

describe('watchdog config strictness', () => {
  it.each([
    'breakers',
    'breakers.reach',
    'breakers.graph',
    'breakers.negativeComments',
    'breakers.scheduling',
    'global',
    'global.reviewRejection',
    'global.guardFailure',
    'moderation',
    'digest',
  ])('rejects an unknown key under %s', (path) => {
    const result = check(path, { surprise: 1 });

    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([`watchdog.${path}`]);
    expect(result.error?.issues[0]?.message).toContain('surprise');
  });

  it.each(Object.keys(price))('rejects a negative or infinite %s', (field) => {
    const path = `watchdog.digest.prices.claude-x.${field}`;

    for (const value of [-0.01, Infinity]) {
      expect(issuePaths('digest.prices', { 'claude-x': { ...price, [field]: value } })).toEqual([
        path,
      ]);
    }
  });

  it('rejects an incomplete price and a key that is not a model id', () => {
    expect(issuePaths('digest.prices', { 'claude-x': { ...price, outputPerMTok: undefined } }))
      .toEqual(['watchdog.digest.prices.claude-x.outputPerMTok']);
    expect(check('digest.prices', { 'gpt-x': price }).success).toBe(false);
  });
});

describe('config/app.yaml', () => {
  it('writes out every watchdog key instead of relying on the defaults', async () => {
    const text = await readFile(new URL('../../config/app.yaml', import.meta.url), 'utf8');
    const written = (parse(text) as { watchdog?: unknown }).watchdog;

    expect(written).toEqual(AppConfigSchema.parse({}).watchdog);
  });
});
