import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  aggregateFacts,
  aggregatePage,
  compareExperiments,
  postValues,
  toPostFact,
} from '../../src/analytics/aggregate.js';
import type { PostAttributes, PostFact } from '../../src/analytics/types.js';
import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId, type PageId } from '../../src/core/ids.js';
import { insertBrief } from '../../src/db/repositories/briefs.js';
import { insertDraft } from '../../src/db/repositories/drafts.js';
import { insertPageSnapshot } from '../../src/db/repositories/page-snapshots.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { insertPlaybookVersion } from '../../src/db/repositories/playbooks.js';
import { insertPostMetrics } from '../../src/db/repositories/post-metrics.js';
import {
  claimPost,
  markPostRemote,
  updatePostRemoteStatus,
} from '../../src/db/repositories/posts.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

type Row = Parameters<typeof toPostFact>[0];

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/analytics/aggregate/${name}`, import.meta.url), 'utf8'),
  );

const facts = (fixture('facts.json') as (Omit<Row, 'scheduledAt'> & { scheduledAt: string })[]).map(
  (row) => toPostFact({ ...row, scheduledAt: new Date(row.scheduledAt) }),
);

const metrics = AppConfigSchema.parse({}).analytics.metrics;
const byReach = { objectiveUsed: 'reach' as const, metrics, minSamples: 5 };
const byRate = { ...byReach, objectiveUsed: 'engagement-rate' as const };
const hookTest = { name: 'hook-test', arms: ['question', 'number'] };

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

const fact = (
  values: PostFact['metrics'],
  over: Partial<PostAttributes> = {},
): PostFact => ({
  postId: '1',
  scheduledAt: new Date(0),
  status: 'published',
  attributes: attributes(over),
  captionChars: 100,
  metrics: values,
});

const armFacts = (experiment: string, arm: PostAttributes['hookStyle'], reach: number[]) =>
  reach.map((views) =>
    fact({ post_media_view: views }, { experiment, experimentArm: arm, hookStyle: arm }),
  );

describe('toPostFact', () => {
  it('drops attributes and metric values of an unknown shape', () => {
    const result = toPostFact({
      postId: '1',
      scheduledAt: new Date(0),
      status: 'published',
      attributes: { format: 'news-brief' },
      captionChars: null,
      metrics: { a: 1, b: { x: 2 }, c: 'text', d: null, e: { x: 'y' } },
    });

    expect(result.attributes).toBeNull();
    expect(result.metrics).toEqual({ a: 1, b: { x: 2 } });
  });
});

describe('postValues', () => {
  it('sums object values and the other engagement metrics, then divides by reach', () => {
    const post = fact({
      post_media_view: 100,
      post_clicks: 6,
      post_reactions_by_type_total: { like: 3, love: 1 },
    });

    expect(postValues(post, metrics)).toEqual({
      reach: 100,
      engagements: 10,
      engagementRate: 0.1,
    });
  });

  it('gives no rate when reach is 0 or missing', () => {
    expect(postValues(fact({ post_media_view: 0, post_clicks: 2 }), metrics)).toEqual({
      reach: 0,
      engagements: 2,
      engagementRate: null,
    });
    expect(postValues(fact({ post_clicks: 2 }), metrics).engagementRate).toBeNull();
  });

  it('gives no engagements when no engagement metric is there', () => {
    expect(postValues(fact({ post_media_view: 5 }), metrics)).toEqual({
      reach: 5,
      engagements: null,
      engagementRate: null,
    });
  });
});

describe('aggregateFacts', () => {
  it('gives the hand-computed figures per attribute value, in a fixed order', () => {
    const stats = aggregateFacts(facts, byReach);

    expect(
      stats.map(({ key, value, n, meanObjective, medianObjective }) => ({
        key,
        value,
        n,
        meanObjective,
        medianObjective,
      })),
    ).toEqual(
      (fixture('expected.json') as { meanObjective: number }[]).map((row) => ({
        ...row,
        meanObjective: expect.closeTo(row.meanObjective, 6) as number,
      })),
    );
    expect(aggregateFacts([...facts].reverse(), byReach)).toEqual(stats);
  });

  it('marks values below minSamples', () => {
    const few = aggregateFacts(facts, byReach).filter((stat) => !stat.enough);

    expect(few.map((stat) => [stat.key, stat.value])).toEqual([['lengthBucket', 'short']]);
  });

  it('compares on the engagement rate, with ties ordered by value', () => {
    const stats = aggregateFacts(facts, byRate);
    const of = (key: string) =>
      stats.filter((stat) => stat.key === key).map((stat) => [stat.value, stat.meanObjective]);

    expect(of('format')).toEqual([
      ['listicle', 0.2],
      ['news-brief', 0.1],
      ['explainer', 0.04],
    ]);
    expect(of('experimentArm')).toEqual([
      ['number', 0.07],
      ['question', 0.07],
    ]);
  });

  it('leaves a post without a rate out of the rate figures only', () => {
    const [format] = aggregateFacts(
      [
        fact({ post_media_view: 0, post_clicks: 3 }),
        fact({ post_media_view: 100, post_clicks: 5 }),
        fact({ post_clicks: 5 }),
      ],
      byRate,
    );

    expect(format).toMatchObject({
      n: 1,
      meanObjective: 0.05,
      meanReach: 50,
      meanEngagementRate: 0.05,
    });
  });
});

describe('compareExperiments', () => {
  it('names the arm with the higher mean once every arm has enough posts', () => {
    const [result] = compareExperiments(facts, [hookTest], byReach);

    expect(result).toEqual({
      name: 'hook-test',
      attribute: 'hookStyle',
      enough: true,
      leader: 'number',
      arms: [
        { arm: 'question', n: 6, meanObjective: 750, medianObjective: 750, liftVsFirst: 0 },
        {
          arm: 'number',
          n: 6,
          meanObjective: 850,
          medianObjective: 850,
          liftVsFirst: expect.closeTo(850 / 750 - 1, 9) as number,
        },
      ],
    });
  });

  it('names no leader while an arm is short of posts', () => {
    const [result] = compareExperiments(
      [
        ...armFacts('hook-test', 'question', [1, 2, 3, 4, 5, 6]),
        ...armFacts('hook-test', 'number', [100, 100, 100, 100]),
      ],
      [hookTest],
      byReach,
    );

    expect(result).toMatchObject({ enough: false, leader: null });
    expect(result?.arms.map((arm) => arm.n)).toEqual([6, 4]);
  });

  it('names no leader on a tie', () => {
    const [result] = compareExperiments(facts, [hookTest], byRate);

    expect(result).toMatchObject({ enough: true, leader: null });
  });

  it('keeps a given experiment without posts, then adds those only the posts name', () => {
    const results = compareExperiments(
      [...armFacts('old-b', 'number', [10]), ...armFacts('old-a', 'quote', [20])],
      [{ name: 'new-test', arms: ['news-brief', 'quote'] }],
      byReach,
    );

    expect(results.map((result) => [result.name, result.attribute])).toEqual([
      ['new-test', 'format'],
      // `quote` is also a format, but these posts carry it as their hook style.
      ['old-a', 'hookStyle'],
      ['old-b', 'hookStyle'],
    ]);
    expect(results[0]?.arms.map((arm) => [arm.n, arm.meanObjective])).toEqual([
      [0, null],
      [0, null],
    ]);
    expect(results[1]).toMatchObject({ enough: false, leader: null });
  });

  it('takes the attribute the experiment states', () => {
    const [result] = compareExperiments(
      [],
      [{ name: 'q', arms: ['quote', 'direct'], attribute: 'format' }],
      byReach,
    );

    expect(result?.attribute).toBe('format');
  });
});

describe.skipIf(!hasTestDb())('aggregatePage', () => {
  const alpha = asPageId('alpha-news');
  const beta = asPageId('beta-tech');
  const NOW = new Date('2026-03-20T12:00:00Z');
  const DAY = 24 * 3_600_000;
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
  const app = AppConfigSchema.parse({ analytics: { objective: 'follower-growth' } });
  const profile = {
    ...PageProfileSchema.parse({
      facebookPageId: '1',
      name: 'Alpha',
      niche: 'news',
      persona: 'p',
      voiceRules: ['v'],
      sources: [{ kind: 'rss', url: 'https://example.com/rss' }],
      postingWindows: [{ start: '08:00', end: '10:00' }],
      postsPerDay: 1,
      imageTemplates: ['headline-card'],
    }),
    key: alpha,
  };

  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let sequence = 0;

  async function post(pageId: PageId, age: number, views: number, window = '7d') {
    const n = ++sequence;
    const brief = await insertBrief(testDb.db, pageId, {
      slotKey: `slot-${n}`,
      slotAt: NOW,
      articleIds: [],
      content: {},
      attributes: { ...attributes({ experiment: 'hook-test', experimentArm: 'question' }) },
      status: 'scheduled',
    });
    const draft = await insertDraft(testDb.db, pageId, {
      briefId: brief.row.id,
      version: 1,
      text: 'text',
      caption: 'x'.repeat(600),
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `key-${n}`,
      draftId: draft.row.id,
      scheduledAt: daysAgo(age),
    });
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId: `fb-${n}`, status: 'scheduled' });
    await insertPostMetrics(testDb.db, pageId, {
      postId: row.id,
      window,
      metrics: { post_media_view: views },
      collectedAt: NOW,
    });
    return `fb-${n}`;
  }

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it('reads one page over the lookback, with followers and the playbook', async () => {
    await post(alpha, 8, 100);
    const deleted = await post(alpha, 10, 300);
    await updatePostRemoteStatus(testDb.db, alpha, deleted, {
      status: 'deleted',
      permalink: null,
    });
    await post(alpha, 9, 999, '24h'); // no numbers for the 7d window
    await post(alpha, 6, 5000); // window not due yet
    await post(alpha, 29, 5000); // older than the lookback
    await post(beta, 8, 7000);

    for (const [date, followers] of [
      ['2026-02-19', 1000],
      ['2026-03-12', 1200],
      ['2026-03-19', 1240],
    ] as const) {
      await insertPageSnapshot(testDb.db, alpha, {
        date,
        metrics: { page_follows: followers },
        unsupported: [],
      });
    }
    await insertPageSnapshot(testDb.db, beta, {
      date: '2026-03-20',
      metrics: { page_follows: 9 },
      unsupported: [],
    });
    await insertPlaybookVersion(testDb.db, alpha, {
      content: {
        summary: 's',
        doMore: [],
        doLess: [],
        timelyShare: null,
        formats: null,
        hookStyles: null,
        imageTemplates: null,
        experiments: [
          { name: 'hook-test', attribute: 'hookStyle', arms: ['question', 'number'], hypothesis: 'h' },
        ],
      },
      model: 'm',
      promptVersion: 'analyst-v1',
      runId: null,
      basedOn: {},
    });

    const result = await aggregatePage(testDb.db, app, profile, NOW);

    expect(result).toMatchObject({
      pageId: alpha,
      objective: 'follower-growth',
      objectiveUsed: 'reach',
      window: '7d',
      since: daysAgo(28),
      until: daysAgo(7),
      posts: { total: 3, withMetrics: 2, deleted: 1 },
      followers: { latest: 1240, change7d: 40, change28d: 240 },
      playbookVersion: 1,
    });
    expect(result.attributes.find((stat) => stat.key === 'lengthBucket')).toMatchObject({
      value: 'medium',
      n: 2,
      meanObjective: 200,
    });
    expect(result.experiments).toHaveLength(1);
    expect(result.experiments[0]?.arms.map((arm) => [arm.arm, arm.n])).toEqual([
      ['question', 2],
      ['number', 0],
    ]);
  });

  it('is empty for a page with nothing stored', async () => {
    const empty = asPageId('gamma-empty');
    await upsertPage(testDb.db, { id: empty, fbPageId: null, name: 'Gamma', niche: 'news' });

    const result = await aggregatePage(testDb.db, app, { ...profile, key: empty }, NOW);

    expect(result).toMatchObject({
      posts: { total: 0, withMetrics: 0, deleted: 0 },
      followers: { latest: null, change7d: null, change28d: null },
      attributes: [],
      experiments: [],
      playbookVersion: null,
    });
  });
});
