import { describe, expect, it } from 'vitest';

import { PlaybookDocumentSchema } from '../../src/analytics/playbook-schema.js';
import { EXPERIMENT_ATTRIBUTES, OBJECTIVES } from '../../src/analytics/types.js';
import { AppConfigSchema, PageProfileSchema } from '../../src/core/config/index.js';
import { HOOK_STYLES, IMAGE_TEMPLATES, POST_FORMATS } from '../../src/pipeline/types.js';

const base = {
  summary: 's',
  doMore: [],
  doLess: [],
  timelyShare: null,
  formats: null,
  hookStyles: null,
  imageTemplates: null,
  experiments: [],
};

const paths = (r: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  r.error?.issues.map((i) => i.path.join('.'));

describe('playbook schema edges', () => {
  it.each([0, 1, 0.5])('accepts timelyShare %s', (timelyShare) => {
    expect(PlaybookDocumentSchema.safeParse({ ...base, timelyShare }).success).toBe(true);
  });

  it('accepts exactly 5 advice lines, 5 experiments and every enum member', () => {
    const experiment = { name: 'a-1', attribute: 'format', arms: ['x', 'y'], hypothesis: 'h' };
    const input = {
      ...base,
      doMore: ['1', '2', '3', '4', '5'],
      formats: [...POST_FORMATS],
      hookStyles: [...HOOK_STYLES],
      imageTemplates: [...IMAGE_TEMPLATES],
      experiments: Array.from({ length: 5 }, () => experiment),
    };

    expect(PlaybookDocumentSchema.safeParse(input).success).toBe(true);
  });

  it.each(EXPERIMENT_ATTRIBUTES)('accepts experiment attribute %s', (attribute) => {
    const experiments = [{ name: 'n', attribute, arms: ['a', 'b'], hypothesis: 'h' }];

    expect(PlaybookDocumentSchema.safeParse({ ...base, experiments }).success).toBe(true);
  });

  it.each(['timeliness', 'experimentArm', 'lengthBucket', ''])(
    'rejects experiment attribute %j',
    (attribute) => {
      const experiments = [{ name: 'n', attribute, arms: ['a', 'b'], hypothesis: 'h' }];

      expect(paths(PlaybookDocumentSchema.safeParse({ ...base, experiments }))).toEqual([
        'experiments.0.attribute',
      ]);
    },
  );

  it('rejects an empty arm and an empty experiment name', () => {
    const experiments = [{ name: '', attribute: 'format', arms: ['a', ''], hypothesis: 'h' }];

    expect(paths(PlaybookDocumentSchema.safeParse({ ...base, experiments }))?.sort()).toEqual([
      'experiments.0.arms.1',
      'experiments.0.name',
    ]);
  });

  it('rejects an undefined list (a missing key is not null)', () => {
    const rest: Record<string, unknown> = { ...base };
    delete rest.formats;

    expect(paths(PlaybookDocumentSchema.safeParse(rest))).toEqual(['formats']);
  });

  it('rejects a non-object document', () => {
    for (const value of [null, [], 'x', 1]) {
      expect(PlaybookDocumentSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('analytics config edges', () => {
  it('accepts the lower and upper bound of every integer', () => {
    const lo = {
      collect: { overdueAfterHours: 1, maxPostAgeDays: 8, maxPostsPerPage: 1, snapshotBackfillDays: 1 },
      aggregate: { lookbackDays: 7, minSamples: 2 },
      analyst: { intervalDays: 1, minPosts: 1, maxExperiments: 0 },
    };
    const hi = {
      collect: { overdueAfterHours: 168, maxPostAgeDays: 365, maxPostsPerPage: 5000, snapshotBackfillDays: 90 },
      aggregate: { lookbackDays: 365, minSamples: 1000 },
      analyst: { intervalDays: 30, minPosts: 1000, maxExperiments: 5 },
    };

    expect(AppConfigSchema.safeParse({ analytics: lo }).success).toBe(true);
    expect(AppConfigSchema.safeParse({ analytics: hi }).success).toBe(true);
  });

  it.each([
    [{ collect: { overdueAfterHours: 1.5 } }, 'analytics.collect.overdueAfterHours'],
    [{ collect: { overdueAfterHours: 169 } }, 'analytics.collect.overdueAfterHours'],
    [{ aggregate: { minSamples: 1001 } }, 'analytics.aggregate.minSamples'],
    [{ analyst: { maxExperiments: -1 } }, 'analytics.analyst.maxExperiments'],
    [{ metrics: { reach: '' } }, 'analytics.metrics.reach'],
    [{ metrics: { reach: 'post-media-view' } }, 'analytics.metrics.reach'],
    [{ metrics: { followers: 5 } }, 'analytics.metrics.followers'],
    [{ metrics: { extra: 'x' } }, 'analytics.metrics'],
    [{ aggregate: { unknown: 1 } }, 'analytics.aggregate'],
    [{ analyst: { unknown: 1 } }, 'analytics.analyst'],
    [{ objective: 'Reach' }, 'analytics.objective'],
  ])('rejects %j', (analytics, path) => {
    expect(paths(AppConfigSchema.safeParse({ analytics }))).toEqual([path]);
  });

  it('does not share default arrays between parses', () => {
    const a = AppConfigSchema.parse({});
    a.analytics.collect.windows.push('24h');
    a.analytics.metrics.engagement.push('x');

    const b = AppConfigSchema.parse({});
    expect(b.analytics.collect.windows).toEqual(['24h', '7d']);
    expect(b.analytics.metrics.engagement).toEqual(['post_clicks', 'post_reactions_by_type_total']);
  });

  it('keeps the page objective values equal to OBJECTIVES, and rejects a null block', () => {
    const profile = {
      facebookPageId: '1',
      name: 'n',
      niche: 'n',
      persona: 'p',
      voiceRules: ['v'],
      sources: [{ kind: 'rss', url: 'https://example.com/feed.rss' }],
      postingWindows: [{ start: '07:00', end: '09:00' }],
      postsPerDay: 1,
      imageTemplates: ['headline-card'],
    };
    for (const objective of OBJECTIVES) {
      expect(PageProfileSchema.safeParse({ ...profile, analytics: { objective } }).success).toBe(true);
    }

    expect(PageProfileSchema.safeParse({ ...profile, analytics: null }).success).toBe(false);
    expect(
      paths(PageProfileSchema.safeParse({ ...profile, analytics: { objective: 'Reach' } })),
    ).toEqual(['analytics.objective']);
  });
});
