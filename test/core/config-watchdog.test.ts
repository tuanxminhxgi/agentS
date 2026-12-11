import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { AppConfigSchema, loadConfig } from '../../src/core/config/index.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const RATE = { factor: 2, minDelta: 0.2, minSamples: 20, maxRateWithoutBaseline: 0.7 };

const DEFAULTS = {
  breakers: {
    reach: {
      metric: 'post_media_view',
      metricsWindow: '24h',
      recentHours: 72,
      baselineDays: 28,
      minRecentPosts: 3,
      minBaselinePosts: 10,
      dropRatio: 0.3,
    },
    graph: { windowHours: 24, tripKinds: ['auth', 'permission', 'restricted'] },
    negativeComments: {
      windowHours: 24,
      baselineDays: 14,
      minComments: 20,
      minShare: 0.5,
      factor: 3,
    },
    scheduling: { windowHours: 24, maxFailures: 3 },
  },
  global: { windowHours: 24, baselineDays: 14, reviewRejection: RATE, guardFailure: RATE },
  moderation: {
    enabled: true,
    lookbackDays: 3,
    batchSize: 50,
    maxCommentsPerPage: 500,
    maxHideAttempts: 3,
  },
  digest: {
    outputDir: 'reports/digest',
    auditSampleShare: 0.05,
    bestWorstCount: 3,
    hiddenCommentsListed: 20,
    calibrationDays: 30,
    prices: {},
  },
};

const price = {
  inputPerMTok: 1,
  outputPerMTok: 2,
  cacheWritePerMTok: 3,
  cacheReadPerMTok: 0,
};

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('watchdog config', () => {
  it('fills every default when the block is omitted', () => {
    expect(AppConfigSchema.parse({}).watchdog).toEqual(DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', () => {
    const { watchdog } = AppConfigSchema.parse({
      watchdog: { breakers: { reach: { dropRatio: 0.5 } } },
    });

    expect(watchdog).toEqual({
      ...DEFAULTS,
      breakers: { ...DEFAULTS.breakers, reach: { ...DEFAULTS.breakers.reach, dropRatio: 0.5 } },
    });
  });

  it('accepts a price per model', () => {
    const { watchdog } = AppConfigSchema.parse({
      watchdog: { digest: { prices: { 'claude-opus-5-5': price } } },
    });

    expect(watchdog.digest.prices).toEqual({ 'claude-opus-5-5': price });
  });

  it.each([
    [{ breakers: { reach: { dropRatio: 1.5 } } }, 'watchdog.breakers.reach.dropRatio'],
    [{ moderation: { batchSize: 0 } }, 'watchdog.moderation.batchSize'],
    [
      { digest: { prices: { 'claude-opus-5-5': { ...price, inputPerMTok: -1 } } } },
      'watchdog.digest.prices.claude-opus-5-5.inputPerMTok',
    ],
  ])('rejects %j', (watchdog, path) => {
    expect(issuePaths(AppConfigSchema.safeParse({ watchdog }))).toEqual([path]);
  });

  it.each([
    [{ brakers: {} }, 'watchdog', 'brakers'],
    [{ breakers: { reach: { dropRate: 0.5 } } }, 'watchdog.breakers.reach', 'dropRate'],
  ])('rejects the unknown key in %j', (watchdog, path, key) => {
    const result = AppConfigSchema.safeParse({ watchdog });

    expect(issuePaths(result)).toEqual([path]);
    expect(result.error?.issues[0]?.message).toContain(key);
  });

  it('is written out in full in config/app.yaml', async () => {
    const { app } = await loadConfig(repoPath('config'));

    expect(app.watchdog).toEqual(DEFAULTS);
  });
});
