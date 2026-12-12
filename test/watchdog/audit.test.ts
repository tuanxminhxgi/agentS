import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { listAuditScores } from '../../src/db/repositories/audit-scores.js';
import { insertBrief } from '../../src/db/repositories/briefs.js';
import { insertDraft } from '../../src/db/repositories/drafts.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, markPostRemote, updatePostRemoteStatus } from '../../src/db/repositories/posts.js';
import { insertReview } from '../../src/db/repositories/reviews.js';
import {
  buildCalibrationReport,
  type CalibrationReport,
  NotFoundError,
  pickAuditSample,
  recordAuditScore,
  renderCalibration,
} from '../../src/watchdog/audit.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const EPOCH = new Date('2020-01-01T00:00:00Z');
const OPTS = { timezone: 'Asia/Ho_Chi_Minh', share: 0.05 };
const DAY = '2026-03-10';
const PREVIOUS_DAY = '2026-03-09';
// Noon in Asia/Ho_Chi_Minh.
const ON_DAY = new Date('2026-03-10T05:00:00Z');
const ON_PREVIOUS_DAY = new Date('2026-03-09T05:00:00Z');

describe('renderCalibration', () => {
  const report = (extra: Partial<CalibrationReport>): CalibrationReport => ({
    since: EPOCH,
    n: 0,
    meanAbsDiff: null,
    spearman: null,
    byPage: {},
    lenient: [],
    ...extra,
  });

  it('says that there are no scores yet', () => {
    expect(renderCalibration(report({}))).toBe('## Reviewer calibration\n\nNo owner scores yet.');
  });

  it('gives the count, both statistics and the lenient posts', () => {
    const text = renderCalibration(
      report({
        n: 4,
        meanAbsDiff: 3.5,
        spearman: 0.3,
        lenient: [{ postId: '12', pageId: alpha, owner: 1, reviewer: 8.5 }],
      }),
    );

    expect(text.startsWith('## Reviewer calibration\n')).toBe(true);
    expect(text).toContain('- n: 4');
    expect(text).toContain('3.50');
    expect(text).toContain('0.30');
    expect(text).toContain('post 12 (alpha-news): owner 1/5, reviewer 8.5/10');
  });

  it('shows a missing correlation as n/a', () => {
    const text = renderCalibration(report({ n: 2, meanAbsDiff: 1 }));

    expect(text).toContain('Spearman correlation: n/a');
  });

  it('lists at most 10 lenient posts', () => {
    const lenient = Array.from({ length: 12 }, (_, i) => ({
      postId: String(i + 1),
      pageId: beta,
      owner: 2,
      reviewer: 9,
    }));

    const text = renderCalibration(report({ n: 12, meanAbsDiff: 6.5, lenient }));

    expect(text.match(/^- post /gm)).toHaveLength(10);
  });
});

describe.skipIf(!hasTestDb())('owner audit', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let sequence = 0;

  async function seedPost(
    pageId: PageId,
    p: {
      scheduledAt?: Date;
      status?: 'pending' | 'scheduled' | 'published' | 'failed' | 'deleted';
      reviews?: { score: number; passed: boolean }[];
      withDraft?: boolean;
    } = {},
  ): Promise<string> {
    const { db } = testDb;
    const key = `k${(sequence += 1)}`;
    const scheduledAt = p.scheduledAt ?? ON_DAY;
    let draftId: string | null = null;
    if (p.withDraft ?? true) {
      const brief = await insertBrief(db, pageId, {
        slotKey: key,
        slotAt: scheduledAt,
        articleIds: [],
        content: {},
        attributes: {},
        status: 'scheduled',
      });
      const draft = await insertDraft(db, pageId, {
        briefId: brief.row.id,
        version: 1,
        text: 'text',
        caption: null,
        hashtags: [],
        promptVersion: null,
        model: null,
        fingerprint: null,
        status: 'accepted',
      });
      draftId = draft.row.id;
      for (const review of p.reviews ?? [{ score: 8, passed: true }]) {
        await insertReview(db, pageId, {
          ...review,
          draftId,
          issues: [],
          model: 'm',
          promptVersion: 'v1',
        });
      }
    }
    const { row } = await claimPost(db, pageId, { idempotencyKey: key, draftId, scheduledAt });
    const status = p.status ?? 'published';
    if (status !== 'pending') {
      const fbPostId = `fb-${key}`;
      await markPostRemote(db, pageId, row.id, {
        fbPostId,
        status: 'scheduled',
        permalink: `https://example.test/${key}`,
      });
      await updatePostRemoteStatus(db, pageId, fbPostId, {
        status,
        permalink: `https://example.test/${key}`,
      });
    }
    return row.id;
  }

  async function seedMany(count: number, scheduledAt = ON_DAY): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const pageId = i % 2 === 0 ? alpha : beta;
      const status = i % 3 === 0 ? 'scheduled' : 'published';
      ids.push(await seedPost(pageId, { scheduledAt, status }));
    }
    return ids;
  }

  const sampleIds = async (date: string, share = OPTS.share) =>
    (await pickAuditSample(testDb.db, date, { ...OPTS, share })).map((item) => item.postId);

  const calibrate = () =>
    buildCalibrationReport(testDb.db, { now: new Date(), days: 30, threshold: 7.5 });

  async function seedScored(pageId: PageId, owner: number, reviewer: number): Promise<string> {
    const id = await seedPost(pageId, { reviews: [{ score: reviewer, passed: true }] });
    await recordAuditScore(testDb.db, id, owner, null);
    return id;
  }

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const pageId of [alpha, beta]) {
      await upsertPage(testDb.db, { id: pageId, fbPageId: null, name: pageId, niche: 'news' });
    }
  });

  beforeEach(async () => {
    for (const table of ['audit_scores', 'posts', 'reviews', 'drafts', 'briefs'] as const) {
      await testDb.db.deleteFrom(table).execute();
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  describe('pickAuditSample', () => {
    it('draws 2 of 40 posts, the same ones every time, from the asked day only', async () => {
      const today = await seedMany(40);
      const before = await seedMany(40, ON_PREVIOUS_DAY);

      const first = await sampleIds(DAY);

      expect(first).toHaveLength(2);
      expect(today).toEqual(expect.arrayContaining(first));
      expect(await sampleIds(DAY)).toEqual(first);
      const other = await sampleIds(PREVIOUS_DAY);
      expect(other).toHaveLength(2);
      expect(before).toEqual(expect.arrayContaining(other));
    });

    it('draws at least one post when there are any, none otherwise or with share 0', async () => {
      expect(await sampleIds(DAY)).toEqual([]);

      await seedMany(5);

      expect(await sampleIds(DAY)).toHaveLength(1);
      expect(await sampleIds(DAY, 0)).toEqual([]);
    });

    it('only draws posted, unscored posts with a draft, scheduled within the local day', async () => {
      const atStart = await seedPost(alpha, { scheduledAt: new Date('2026-03-09T17:00:00Z') });
      const atEnd = await seedPost(beta, { scheduledAt: new Date('2026-03-10T16:59:59Z') });
      await seedPost(alpha, { scheduledAt: new Date('2026-03-09T16:59:59Z') });
      await seedPost(beta, { scheduledAt: new Date('2026-03-10T17:00:00Z') });
      await seedPost(alpha, { withDraft: false });
      await seedPost(alpha, { status: 'deleted' });
      await seedPost(beta, { status: 'failed' });
      await seedPost(beta, { status: 'pending' });
      await recordAuditScore(testDb.db, await seedPost(alpha), 3, null);

      const ids = await sampleIds(DAY, 1);

      expect(ids.sort()).toEqual([atStart, atEnd].sort());
    });

    it('gives the post with the score of its latest passing review', async () => {
      const id = await seedPost(beta, {
        reviews: [
          { score: 7.75, passed: true },
          { score: 8.5, passed: true },
          { score: 2, passed: false },
        ],
      });

      const items = await pickAuditSample(testDb.db, DAY, OPTS);

      expect(items).toEqual([
        {
          postId: id,
          pageId: beta,
          permalink: `https://example.test/k${sequence}`,
          scheduledAt: ON_DAY,
          reviewerScore: 8.5,
        },
      ]);
    });

    it('has no reviewer score for a draft that never passed', async () => {
      await seedPost(alpha, { reviews: [{ score: 4, passed: false }] });

      const [item] = await pickAuditSample(testDb.db, DAY, OPTS);

      expect(item?.reviewerScore).toBeNull();
    });
  });

  describe('recordAuditScore', () => {
    it('stores the score on the page of the post and overwrites it', async () => {
      const id = await seedPost(beta);

      expect(await recordAuditScore(testDb.db, id, 4, 'ok')).toEqual({
        pageId: beta,
        created: true,
      });
      expect(await recordAuditScore(testDb.db, id, 2, null)).toEqual({
        pageId: beta,
        created: false,
      });

      expect(await listAuditScores(testDb.db, beta, EPOCH)).toMatchObject([
        { postId: id, score: 2, note: null },
      ]);
      expect(await listAuditScores(testDb.db, alpha, EPOCH)).toEqual([]);
    });

    it.each([0, 6, 3.5])('rejects the score %s', async (score) => {
      const id = await seedPost(alpha);

      await expect(recordAuditScore(testDb.db, id, score, null)).rejects.toThrow(RangeError);
    });

    it.each(['999999999', 'abc', '99999999999999999999'])('does not know post %s', async (id) => {
      await expect(recordAuditScore(testDb.db, id, 3, null)).rejects.toThrow(NotFoundError);
    });
  });

  describe('buildCalibrationReport', () => {
    it('is empty without scores', async () => {
      expect(await calibrate()).toMatchObject({
        n: 0,
        meanAbsDiff: null,
        spearman: null,
        byPage: {},
        lenient: [],
      });
    });

    it('compares the owner with the reviewer', async () => {
      const second = await seedScored(alpha, 2, 8);
      const worst = await seedScored(alpha, 1, 9);
      await seedScored(beta, 3, 7);
      await seedScored(beta, 4, 8.5);
      await seedScored(beta, 5, 10);

      const report = await calibrate();

      expect(report.n).toBe(5);
      expect(report.meanAbsDiff).toBeCloseTo(3.5);
      expect(report.spearman).toBeCloseTo(0.3);
      expect(report.byPage).toEqual({ [alpha]: 2, [beta]: 3 });
      expect(report.lenient).toEqual([
        { postId: worst, pageId: alpha, owner: 1, reviewer: 9 },
        { postId: second, pageId: alpha, owner: 2, reviewer: 8 },
      ]);
    });

    it('leaves out old scores and posts without a passing review', async () => {
      const old = await seedScored(alpha, 1, 9);
      await testDb.db
        .updateTable('audit_scores')
        .set({ updated_at: EPOCH })
        .where('post_id', '=', old)
        .execute();
      const unreviewed = await seedPost(alpha, { reviews: [{ score: 3, passed: false }] });
      await recordAuditScore(testDb.db, unreviewed, 1, null);
      await seedScored(beta, 2, 7);

      const report = await calibrate();

      // A score of 2 with a reviewer score under the threshold is not lenient.
      expect(report).toMatchObject({ n: 1, byPage: { [beta]: 1 }, lenient: [] });
    });

    it('has no correlation for fewer than 3 pairs or a reviewer that never varies', async () => {
      await seedScored(alpha, 1, 8);
      await seedScored(alpha, 5, 8);

      expect((await calibrate()).spearman).toBeNull();

      await seedScored(beta, 3, 8);

      expect((await calibrate()).spearman).toBeNull();
    });
  });
});
