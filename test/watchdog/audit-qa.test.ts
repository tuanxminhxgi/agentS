// QA edge cases for the owner audit: boundaries the task contract names.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { listAuditScores } from '../../src/db/repositories/audit-scores.js';
import { insertBrief } from '../../src/db/repositories/briefs.js';
import { insertDraft } from '../../src/db/repositories/drafts.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import { insertReview } from '../../src/db/repositories/reviews.js';
import {
  buildCalibrationReport,
  pickAuditSample,
  recordAuditScore,
  renderCalibration,
} from '../../src/watchdog/audit.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const EPOCH = new Date('2020-01-01T00:00:00Z');
const DAY_MS = 86_400_000;
const NOON = new Date('2026-03-10T05:00:00Z');

describe.skipIf(!hasTestDb())('owner audit (QA edge cases)', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let sequence = 0;

  async function seedPost(
    pageId: PageId,
    p: { scheduledAt?: Date; reviews?: { score: number; passed: boolean }[] } = {},
  ): Promise<string> {
    const { db } = testDb;
    const key = `q${(sequence += 1)}`;
    const scheduledAt = p.scheduledAt ?? NOON;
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
    for (const review of p.reviews ?? [{ score: 8, passed: true }]) {
      await insertReview(db, pageId, {
        ...review,
        draftId: draft.row.id,
        issues: [],
        model: 'm',
        promptVersion: 'v1',
      });
    }
    const { row } = await claimPost(db, pageId, {
      idempotencyKey: key,
      draftId: draft.row.id,
      scheduledAt,
    });
    await markPostRemote(db, pageId, row.id, { fbPostId: `fb-${key}`, status: 'published' });
    return row.id;
  }

  async function seedScored(pageId: PageId, owner: number, reviewer: number): Promise<string> {
    const id = await seedPost(pageId, { reviews: [{ score: reviewer, passed: true }] });
    await recordAuditScore(testDb.db, id, owner, null);
    return id;
  }

  const age = (postId: string, days: number, now: Date) =>
    testDb.db
      .updateTable('audit_scores')
      .set({ updated_at: new Date(now.getTime() - days * DAY_MS) })
      .where('post_id', '=', postId)
      .execute();

  const calibrate = (now = new Date()) =>
    buildCalibrationReport(testDb.db, { now, days: 30, threshold: 7.5 });

  const sampleAll = async (date: string, timezone: string) =>
    (await pickAuditSample(testDb.db, date, { timezone, share: 1 })).map((i) => i.postId).sort();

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

  it('counts a reviewer score equal to the threshold as lenient, and owner 3 as not', async () => {
    const atThreshold = await seedScored(alpha, 2, 7.5);
    await seedScored(beta, 2, 7.25);
    await seedScored(beta, 3, 10);

    const report = await calibrate();

    expect(report.lenient).toEqual([{ postId: atThreshold, pageId: alpha, owner: 2, reviewer: 7.5 }]);
    expect(renderCalibration(report)).toContain(
      `post ${atThreshold} (alpha-news): owner 2/5, reviewer 7.5/10`,
    );
  });

  it('keeps a score inside the calibration window and drops one outside it', async () => {
    const now = new Date();
    const inside = await seedScored(alpha, 1, 9);
    const outside = await seedScored(beta, 1, 9);
    await age(inside, 29, now);
    await age(outside, 31, now);

    const report = await calibrate(now);

    expect(report.since).toEqual(new Date(now.getTime() - 30 * DAY_MS));
    expect(report.lenient.map((p) => p.postId)).toEqual([inside]);
    expect(report.byPage).toEqual({ [alpha]: 1 });
  });

  it('compares with the latest passing review, not an earlier or a later failing one', async () => {
    const id = await seedPost(alpha, {
      reviews: [
        { score: 3, passed: true },
        { score: 9, passed: true },
        { score: 1, passed: false },
      ],
    });
    await recordAuditScore(testDb.db, id, 1, null);

    const report = await calibrate();

    expect(report.meanAbsDiff).toBe(9);
    expect(report.lenient).toEqual([{ postId: id, pageId: alpha, owner: 1, reviewer: 9 }]);
  });

  it('gives tied scores the mean rank in the correlation', async () => {
    await seedScored(alpha, 1, 2);
    await seedScored(alpha, 1, 4);
    await seedScored(beta, 3, 4);
    await seedScored(beta, 5, 9);

    const report = await calibrate();

    expect(report.meanAbsDiff).toBeCloseTo(2);
    expect(report.spearman).toBeCloseTo(3.75 / 4.5);
  });

  it('stores nothing for a rejected score', async () => {
    const id = await seedPost(alpha);

    for (const score of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      await expect(recordAuditScore(testDb.db, id, score, null)).rejects.toThrow(RangeError);
    }

    expect(await listAuditScores(testDb.db, alpha, EPOCH)).toEqual([]);
  });

  it('takes the local day across a daylight saving change', async () => {
    // 2026-03-08 in New York is 23 hours long: 05:00Z up to 04:00Z the next day.
    const first = await seedPost(alpha, { scheduledAt: new Date('2026-03-08T05:00:00Z') });
    const last = await seedPost(beta, { scheduledAt: new Date('2026-03-09T03:59:59Z') });
    await seedPost(alpha, { scheduledAt: new Date('2026-03-08T04:59:59Z') });
    await seedPost(beta, { scheduledAt: new Date('2026-03-09T04:00:00Z') });

    expect(await sampleAll('2026-03-08', 'America/New_York')).toEqual([first, last].sort());
  });

  it('takes the local day at a year end', async () => {
    const last = await seedPost(alpha, { scheduledAt: new Date('2026-12-31T16:59:59Z') });
    await seedPost(beta, { scheduledAt: new Date('2026-12-31T17:00:00Z') });

    expect(await sampleAll('2026-12-31', 'Asia/Ho_Chi_Minh')).toEqual([last]);
  });
});
