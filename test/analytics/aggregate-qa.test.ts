// QA edge cases of the T-073 contract.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  aggregateFacts,
  aggregatePage,
  compareExperiments,
  postValues,
} from '../../src/analytics/aggregate.js';
import { renderReport } from '../../src/analytics/report.js';
import type { PostAttributes, PostFact } from '../../src/analytics/types.js';
import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { insertBrief } from '../../src/db/repositories/briefs.js';
import { insertDraft } from '../../src/db/repositories/drafts.js';
import { insertPageSnapshot } from '../../src/db/repositories/page-snapshots.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { insertPlaybookVersion } from '../../src/db/repositories/playbooks.js';
import { insertPostMetrics } from '../../src/db/repositories/post-metrics.js';
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const metrics = AppConfigSchema.parse({}).analytics.metrics;
const byReach = { objectiveUsed: 'reach' as const, metrics, minSamples: 2 };
const byRate = { ...byReach, objectiveUsed: 'engagement-rate' as const };

const attributes = (over: Partial<PostAttributes> = {}): PostAttributes => ({
  v: 1,
  format: 'news-brief',
  hookStyle: 'question',
  hourBucket: 'morning',
  imageTemplate: 'headline-card',
  timeliness: 'timely',
  experiment: null,
  experimentArm: null,
  playbookVersion: null,
  ...over,
});

const fact = (values: PostFact['metrics'], over: Partial<PostAttributes> = {}): PostFact => ({
  postId: '1',
  scheduledAt: new Date(0),
  status: 'published',
  attributes: attributes(over),
  captionChars: null,
  metrics: values,
});

const arm = (experimentArm: string, views: number) =>
  fact({ post_media_view: views }, { experiment: 'e', experimentArm });

describe('edge cases of the pure parts', () => {
  it('counts an empty reaction object as zero engagements', () => {
    const post = fact({ post_media_view: 10, post_reactions_by_type_total: {} });

    expect(postValues(post, metrics)).toEqual({ reach: 10, engagements: 0, engagementRate: 0 });
  });

  it('takes the middle of an even and of an odd number of values', () => {
    const median = (views: number[]) =>
      aggregateFacts(
        views.map((value) => fact({ post_media_view: value })),
        byReach,
      )[0]?.medianObjective;

    expect(median([40, 10, 30, 20])).toBe(25);
    expect(median([50, 10, 30])).toBe(30);
  });

  it('has no length bucket without a caption length', () => {
    const keys = aggregateFacts([fact({ post_media_view: 1 })], byReach).map((stat) => stat.key);

    expect(keys).toEqual(['format', 'hookStyle', 'hourBucket', 'imageTemplate', 'timeliness']);
  });

  it('puts values without a mean last', () => {
    const stats = aggregateFacts(
      [
        fact({ post_media_view: 0 }, { format: 'explainer' }),
        fact({ post_media_view: 10, post_clicks: 1 }, { format: 'news-brief' }),
        fact({}, { format: 'listicle' }),
      ],
      byRate,
    ).filter((stat) => stat.key === 'format');

    expect(stats.map((stat) => [stat.value, stat.n])).toEqual([
      ['news-brief', 1],
      ['explainer', 0],
      ['listicle', 0],
    ]);
  });

  it('gives no lift when the first arm has a mean of zero', () => {
    const [result] = compareExperiments(
      [
        arm('question', 0),
        arm('question', 0),
        arm('number', 5),
        arm('number', 5),
      ],
      [{ name: 'e', arms: ['question', 'number'] }],
      byReach,
    );

    expect(result).toMatchObject({ enough: true, leader: 'number' });
    expect(result?.arms.map((item) => item.liftVsFirst)).toEqual([null, null]);
  });

  it('never calls a retired experiment with one arm enough', () => {
    const [result] = compareExperiments(
      [arm('question', 1), arm('question', 2)],
      [],
      byReach,
    );

    expect(result).toMatchObject({ name: 'e', enough: false, leader: null });
  });
});

describe.skipIf(!hasTestDb())('aggregatePage edge cases', () => {
  const pageId = asPageId('qa-page');
  // 18:00 UTC is already 2026-03-21 in Asia/Ho_Chi_Minh.
  const NOW = new Date('2026-03-20T18:00:00Z');
  const HOUR = 3_600_000;
  const app = AppConfigSchema.parse({ analytics: { aggregate: { window: '24h' } } });
  const profile = {
    ...PageProfileSchema.parse({
      facebookPageId: '1',
      name: 'QA',
      niche: 'news',
      persona: 'p',
      voiceRules: ['v'],
      sources: [{ kind: 'rss', url: 'https://example.com/rss' }],
      postingWindows: [{ start: '08:00', end: '10:00' }],
      postsPerDay: 1,
      imageTemplates: ['headline-card'],
      analytics: { objective: 'engagement-rate' },
    }),
    key: pageId,
  };

  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let sequence = 0;

  async function post(ageHours: number, views: number, armName: string) {
    const n = ++sequence;
    const brief = await insertBrief(testDb.db, pageId, {
      slotKey: `slot-${n}`,
      slotAt: NOW,
      articleIds: [],
      content: {},
      attributes: { ...attributes({ experiment: 'gone', experimentArm: armName }) },
      status: 'scheduled',
    });
    const draft = await insertDraft(testDb.db, pageId, {
      briefId: brief.row.id,
      version: 1,
      text: 'text',
      caption: 'short',
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `key-${n}`,
      draftId: draft.row.id,
      scheduledAt: new Date(NOW.getTime() - ageHours * HOUR),
    });
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId: `fb-${n}`, status: 'scheduled' });
    await insertPostMetrics(testDb.db, pageId, {
      postId: row.id,
      window: '24h',
      metrics: { post_media_view: views, post_clicks: 1 },
      collectedAt: NOW,
    });
  }

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, { id: pageId, fbPageId: null, name: 'QA', niche: 'news' });
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it('uses the configured window, the page objective and the local day of the followers', async () => {
    await post(24, 10, 'question'); // due exactly now
    await post(28 * 24, 20, 'question'); // first instant of the lookback
    await post(23, 1000, 'question'); // not due
    for (const [date, snapshot] of [
      ['2026-03-13', { page_follows: 100 }],
      ['2026-03-21', { page_follows: 90 }],
    ] as const) {
      await insertPageSnapshot(testDb.db, pageId, { date, metrics: snapshot, unsupported: [] });
    }
    await insertPlaybookVersion(testDb.db, pageId, {
      content: { not: 'a playbook' },
      model: 'm',
      promptVersion: 'analyst-v1',
      runId: null,
      basedOn: {},
    });

    const result = await aggregatePage(testDb.db, app, profile, NOW);

    expect(result).toMatchObject({
      objective: 'engagement-rate',
      objectiveUsed: 'engagement-rate',
      window: '24h',
      posts: { total: 2, withMetrics: 2, deleted: 0 },
      // 03-14 and 02-21 have no snapshot, so neither change can be told.
      followers: { latest: 90, change7d: null, change28d: null },
      playbookVersion: 1,
    });
    expect(result.experiments).toEqual([
      expect.objectContaining({ name: 'gone', attribute: 'hookStyle', leader: null }),
    ]);
    expect(renderReport(result)).toContain('| question | 2 | 7.50% | 7.50% | 0.0% |\n');
  });

  it('skips a snapshot without a follower count and reports a loss', async () => {
    await insertPageSnapshot(testDb.db, pageId, {
      date: '2026-03-14',
      metrics: { page_follows: 95 },
      unsupported: [],
    });
    await insertPageSnapshot(testDb.db, pageId, {
      date: '2026-03-22',
      metrics: { page_follows: 500 },
      unsupported: [],
    });
    await insertPageSnapshot(testDb.db, pageId, {
      date: '2026-03-20',
      metrics: {},
      unsupported: ['page_follows'],
    });

    const result = await aggregatePage(testDb.db, app, profile, NOW);

    // The snapshot after the local day is not read.
    expect(result.followers).toEqual({ latest: 90, change7d: -5, change28d: null });
  });
});
