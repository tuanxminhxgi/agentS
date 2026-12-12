import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { listAuditScores, upsertAuditScore } from '../../src/db/repositories/audit-scores.js';
import {
  classifiedCommentIds,
  type CommentModerationRow,
  insertClassifications,
  listPendingHides,
  recordHideResult,
} from '../../src/db/repositories/comment-moderation.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost } from '../../src/db/repositories/posts.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const EPOCH = new Date('2020-01-01T00:00:00Z');
const FUTURE = new Date('2100-01-01T00:00:00Z');

type NewRow = Parameters<typeof insertClassifications>[2][number];

const comment = (fbCommentId: string, extra: Partial<NewRow> = {}): NewRow => ({
  postId: null,
  fbPostId: 'fb-post-1',
  fbCommentId,
  message: `message of ${fbCommentId}`,
  category: 'spam-scam',
  sentiment: 'neutral',
  action: 'pending-hide',
  model: 'm',
  promptVersion: 'moderation-v1',
  commentCreatedAt: new Date('2026-03-01T03:00:00Z'),
  ...extra,
});

describe.skipIf(!hasTestDb())('watchdog repositories', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  const postIds = new Map<PageId, string>();

  const postOf = (pageId: PageId) => postIds.get(pageId)!;

  const rowsOf = (pageId: PageId) =>
    testDb.db
      .selectFrom('comment_moderation')
      .selectAll()
      .where('page_id', '=', pageId)
      .orderBy('id')
      .execute();

  const idOf = async (pageId: PageId, fbCommentId: string) => {
    const row = (await rowsOf(pageId)).find((r) => r.fb_comment_id === fbCommentId);
    return row!.id;
  };

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const pageId of [alpha, beta]) {
      await upsertPage(testDb.db, { id: pageId, fbPageId: null, name: pageId, niche: 'news' });
      const { row } = await claimPost(testDb.db, pageId, {
        idempotencyKey: `key-${pageId}`,
        draftId: null,
        scheduledAt: null,
      });
      postIds.set(pageId, row.id);
    }
  });

  beforeEach(async () => {
    await testDb.db.deleteFrom('comment_moderation').execute();
    await testDb.db.deleteFrom('audit_scores').execute();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  describe('comment moderation', () => {
    it('stores a comment once per page and leaves the first row unchanged', async () => {
      const rows = [comment('c1', { postId: postOf(alpha) }), comment('c2')];

      expect(await insertClassifications(testDb.db, alpha, rows)).toBe(2);
      const first = await rowsOf(alpha);
      const again = rows.map((row) => ({ ...row, message: 'changed', action: 'none' as const }));
      expect(await insertClassifications(testDb.db, alpha, again)).toBe(0);
      expect(await rowsOf(alpha)).toEqual(first);

      expect(await insertClassifications(testDb.db, beta, [comment('c1')])).toBe(1);
      expect(await rowsOf(beta)).toHaveLength(1);
      expect(await rowsOf(alpha)).toEqual(first);
    });

    it('inserts nothing for an empty list', async () => {
      expect(await insertClassifications(testDb.db, alpha, [])).toBe(0);
    });

    it('rejects a category outside the check constraint', async () => {
      const bogus = comment('c1', { category: 'bogus' as NewRow['category'] });

      await expect(insertClassifications(testDb.db, alpha, [bogus])).rejects.toMatchObject({
        code: '23514',
      });
    });

    it('rejects a post of another page', async () => {
      const rows = [comment('c1', { postId: postOf(beta) })];

      await expect(insertClassifications(testDb.db, alpha, rows)).rejects.toThrow(
        `post ${postOf(beta)} not found for page alpha-news`,
      );
      expect(await rowsOf(alpha)).toEqual([]);
    });

    it("returns only the page's known comment ids", async () => {
      await insertClassifications(testDb.db, alpha, [comment('c1'), comment('c2')]);
      await insertClassifications(testDb.db, beta, [comment('b1')]);

      const known = await classifiedCommentIds(testDb.db, alpha, ['c1', 'c2', 'unknown', 'b1']);

      expect(known).toEqual(new Set(['c1', 'c2']));
    });

    it('makes no query for an empty id list', async () => {
      const select = vi.spyOn(testDb.db, 'selectFrom');

      expect(await classifiedCommentIds(testDb.db, alpha, [])).toEqual(new Set());

      expect(select).not.toHaveBeenCalled();
      select.mockRestore();
    });

    it('lists pending and failed hides with attempts left, oldest first', async () => {
      // One insert each, so that classified_at differs.
      await insertClassifications(testDb.db, alpha, [comment('oldest')]);
      await insertClassifications(testDb.db, alpha, [comment('failed-once')]);
      await insertClassifications(testDb.db, alpha, [comment('used-up')]);
      await insertClassifications(testDb.db, alpha, [comment('done')]);
      await insertClassifications(testDb.db, alpha, [comment('normal', { action: 'none' })]);
      await insertClassifications(testDb.db, beta, [comment('of-beta')]);

      await recordHideResult(
        testDb.db,
        alpha,
        await idOf(alpha, 'failed-once'),
        'hide-failed',
        'x',
      );
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await recordHideResult(testDb.db, alpha, await idOf(alpha, 'used-up'), 'hide-failed', 'x');
      }
      await recordHideResult(testDb.db, alpha, await idOf(alpha, 'done'), 'hidden');

      const pending = await listPendingHides(testDb.db, alpha, 3);

      expect(pending.map((row) => row.fbCommentId)).toEqual(['oldest', 'failed-once']);
    });

    it('records the error of a failed hide and the time of a successful one', async () => {
      await insertClassifications(testDb.db, alpha, [comment('c1', { postId: postOf(alpha) })]);
      const id = await idOf(alpha, 'c1');

      await recordHideResult(testDb.db, alpha, id, 'hide-failed', 'rate limited');

      const [failed] = await listPendingHides(testDb.db, alpha, 3);
      const expected: CommentModerationRow = {
        ...comment('c1', { postId: postOf(alpha), action: 'hide-failed' }),
        id,
        pageId: alpha,
        hideAttempts: 1,
        lastError: 'rate limited',
        classifiedAt: expect.any(Date) as Date,
        hiddenAt: null,
      };
      expect(failed).toEqual(expected);

      await recordHideResult(testDb.db, alpha, id, 'hidden');

      const [hidden] = await rowsOf(alpha);
      expect(hidden).toMatchObject({ action: 'hidden', hide_attempts: 2, last_error: null });
      expect(hidden?.hidden_at).toBeInstanceOf(Date);
    });

    it('does not record a result on a row of another page', async () => {
      await insertClassifications(testDb.db, beta, [comment('b1')]);
      const id = await idOf(beta, 'b1');
      const before = await rowsOf(beta);

      await expect(recordHideResult(testDb.db, alpha, id, 'hidden')).rejects.toThrow(
        `comment moderation ${id} not found for page alpha-news`,
      );
      expect(await rowsOf(beta)).toEqual(before);
    });
  });

  describe('audit scores', () => {
    it('keeps one score per post and overwrites it', async () => {
      const postId = postOf(alpha);

      const first = await upsertAuditScore(testDb.db, alpha, { postId, score: 4, note: 'good' });
      const second = await upsertAuditScore(testDb.db, alpha, { postId, score: 2, note: null });

      expect(first).toMatchObject({ created: true, row: { postId, score: 4, note: 'good' } });
      expect(second).toMatchObject({ created: false, row: { postId, score: 2, note: null } });
      expect(second.row.id).toBe(first.row.id);
      expect(await listAuditScores(testDb.db, alpha, EPOCH)).toEqual([second.row]);
    });

    it('rejects a score outside 1..5', async () => {
      const upsert = upsertAuditScore(testDb.db, alpha, {
        postId: postOf(alpha),
        score: 6,
        note: null,
      });

      await expect(upsert).rejects.toMatchObject({ code: '23514' });
    });

    it('rejects a post of another page', async () => {
      const upsert = upsertAuditScore(testDb.db, alpha, {
        postId: postOf(beta),
        score: 3,
        note: null,
      });

      await expect(upsert).rejects.toThrow(`post ${postOf(beta)} not found for page alpha-news`);
      expect(await listAuditScores(testDb.db, beta, EPOCH)).toEqual([]);
    });

    it("lists only the page's scores since the given time", async () => {
      await upsertAuditScore(testDb.db, alpha, { postId: postOf(alpha), score: 5, note: null });
      await upsertAuditScore(testDb.db, beta, { postId: postOf(beta), score: 1, note: null });

      const rows = await listAuditScores(testDb.db, alpha, EPOCH);

      expect(rows.map((row) => [row.pageId, row.score])).toEqual([[alpha, 5]]);
      expect(await listAuditScores(testDb.db, alpha, FUTURE)).toEqual([]);
    });
  });
});
