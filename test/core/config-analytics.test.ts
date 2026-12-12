import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  AppConfigSchema,
  PageProfileSchema,
  parsePageProfile,
} from '../../src/core/config/index.js';
import {
  ANALYTICS_EVENTS,
  ATTRIBUTE_KEYS,
  EXPERIMENT_ATTRIBUTES,
  HOUR_BUCKETS,
  LENGTH_BUCKETS,
  METRIC_WINDOWS,
  OBJECTIVES,
  WINDOW_HOURS,
} from '../../src/analytics/types.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const ANALYTICS_DEFAULTS = {
  objective: 'reach',
  metrics: {
    reach: 'post_media_view',
    engagement: ['post_clicks', 'post_reactions_by_type_total'],
    followers: 'page_follows',
  },
  collect: {
    windows: ['24h', '7d'],
    overdueAfterHours: 6,
    maxPostAgeDays: 30,
    maxPostsPerPage: 200,
    snapshotBackfillDays: 7,
  },
  aggregate: { window: '7d', lookbackDays: 28, minSamples: 5 },
  analyst: { enabled: true, intervalDays: 7, minPosts: 10, maxExperiments: 2 },
};

const profile = (extra: Record<string, unknown> = {}) => ({
  facebookPageId: '1',
  name: 'Trang thử',
  niche: 'thử nghiệm',
  persona: 'Biên tập viên',
  voiceRules: ['Câu ngắn.'],
  sources: [{ kind: 'rss', url: 'https://example.com/feed.rss' }],
  postingWindows: [{ start: '07:00', end: '09:00' }],
  postsPerDay: 1,
  imageTemplates: ['headline-card'],
  ...extra,
});

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('analytics config', () => {
  it('fills every default when the block is omitted', () => {
    expect(AppConfigSchema.parse({}).analytics).toEqual(ANALYTICS_DEFAULTS);
  });

  it('fills every default of empty nested blocks', () => {
    const analytics = { metrics: {}, collect: {}, aggregate: {}, analyst: {} };

    expect(AppConfigSchema.parse({ analytics }).analytics).toEqual(ANALYTICS_DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', () => {
    const { analytics } = AppConfigSchema.parse({
      analytics: { objective: 'follower-growth', aggregate: { minSamples: 8 } },
    });

    expect(analytics).toEqual({
      ...ANALYTICS_DEFAULTS,
      objective: 'follower-growth',
      aggregate: { ...ANALYTICS_DEFAULTS.aggregate, minSamples: 8 },
    });
  });

  it.each([
    [{ objective: 'likes' }, 'analytics.objective'],
    [{ collect: { windows: [] } }, 'analytics.collect.windows'],
    [{ collect: { windows: ['24h', '24h'] } }, 'analytics.collect.windows'],
    [{ collect: { windows: ['30d'] } }, 'analytics.collect.windows.0'],
    [{ collect: { overdueAfterHours: 0 } }, 'analytics.collect.overdueAfterHours'],
    [{ collect: { maxPostAgeDays: 7 } }, 'analytics.collect.maxPostAgeDays'],
    [{ collect: { maxPostsPerPage: 5001 } }, 'analytics.collect.maxPostsPerPage'],
    [{ collect: { snapshotBackfillDays: 91 } }, 'analytics.collect.snapshotBackfillDays'],
    [{ aggregate: { window: '30d' } }, 'analytics.aggregate.window'],
    [{ aggregate: { lookbackDays: 6 } }, 'analytics.aggregate.lookbackDays'],
    [{ aggregate: { minSamples: 1 } }, 'analytics.aggregate.minSamples'],
    [{ analyst: { intervalDays: 0 } }, 'analytics.analyst.intervalDays'],
    [{ analyst: { minPosts: 0 } }, 'analytics.analyst.minPosts'],
    [{ analyst: { maxExperiments: 6 } }, 'analytics.analyst.maxExperiments'],
    [{ analyst: { enabled: 'yes' } }, 'analytics.analyst.enabled'],
    [{ metrics: { reach: 'Post Views' } }, 'analytics.metrics.reach'],
    [{ metrics: { followers: 'Page-Follows' } }, 'analytics.metrics.followers'],
    [{ metrics: { engagement: [] } }, 'analytics.metrics.engagement'],
    [{ metrics: { engagement: ['Post Clicks'] } }, 'analytics.metrics.engagement.0'],
    [{ unknownKey: 1 }, 'analytics'],
    [{ collect: { unknownKey: 1 } }, 'analytics.collect'],
  ])('rejects %j naming the path', (analytics, path) => {
    expect(issuePaths(AppConfigSchema.safeParse({ analytics }))).toEqual([path]);
  });

  it('accepts a single window', () => {
    const { analytics } = AppConfigSchema.parse({ analytics: { collect: { windows: ['7d'] } } });

    expect(analytics.collect.windows).toEqual(['7d']);
  });

  it('validates the repo config/app.yaml with every default written out', async () => {
    const raw: unknown = parse(await readFile(repoPath('config/app.yaml'), 'utf8'));
    const app = AppConfigSchema.parse(raw);

    expect(app.analytics).toEqual(ANALYTICS_DEFAULTS);
    expect((raw as { analytics: unknown }).analytics).toEqual(ANALYTICS_DEFAULTS);
  });

  it('writes the same objectives in the schema and in the shared types', () => {
    for (const objective of OBJECTIVES) {
      expect(AppConfigSchema.safeParse({ analytics: { objective } }).success).toBe(true);
      expect(PageProfileSchema.safeParse(profile({ analytics: { objective } })).success).toBe(true);
    }
    expect(OBJECTIVES).toEqual(['reach', 'engagement-rate', 'follower-growth']);
  });

  it('writes the same windows in the schema and in the shared types', () => {
    for (const window of METRIC_WINDOWS) {
      const analytics = { collect: { windows: [window] }, aggregate: { window } };

      expect(AppConfigSchema.safeParse({ analytics }).success).toBe(true);
    }
  });
});

describe('page analytics policy', () => {
  it('stays valid without the block', () => {
    const parsed = PageProfileSchema.parse(profile());

    expect(parsed.analytics).toBeUndefined();
  });

  it('accepts an objective override', () => {
    const parsed = PageProfileSchema.parse(profile({ analytics: { objective: 'engagement-rate' } }));

    expect(parsed.analytics).toEqual({ objective: 'engagement-rate' });
  });

  it('accepts an empty block', () => {
    expect(PageProfileSchema.parse(profile({ analytics: {} })).analytics).toEqual({});
  });

  it.each([
    [{ foo: 1 }, 'analytics'],
    [{ objective: 'likes' }, 'analytics.objective'],
  ])('rejects %j naming the path', (analytics, path) => {
    expect(issuePaths(PageProfileSchema.safeParse(profile({ analytics })))).toEqual([path]);
  });

  it('validates the page template', async () => {
    const file = 'config/pages/_template.yaml';
    const parsed = parsePageProfile('template', await readFile(repoPath(file), 'utf8'), file);

    expect(parsed.analytics).toBeUndefined();
  });
});

describe('analytics shared types', () => {
  it('lists the members of the constant tuples', () => {
    expect(METRIC_WINDOWS).toEqual(['24h', '7d']);
    expect(HOUR_BUCKETS).toEqual(['night', 'morning', 'midday', 'afternoon', 'evening', 'late']);
    expect(LENGTH_BUCKETS).toEqual(['short', 'medium', 'long']);
    expect(ATTRIBUTE_KEYS).toEqual([
      'format',
      'hookStyle',
      'hourBucket',
      'lengthBucket',
      'imageTemplate',
      'timeliness',
      'experimentArm',
    ]);
    expect(EXPERIMENT_ATTRIBUTES).toEqual(['format', 'hookStyle', 'imageTemplate']);
    expect(WINDOW_HOURS).toEqual({ '24h': 24, '7d': 168 });
    expect(ANALYTICS_EVENTS).toEqual({
      collect: 'analytics.collect',
      playbook: 'analytics.playbook',
    });
  });
});
