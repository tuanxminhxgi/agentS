import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { listAuditScores, upsertAuditScore } from '../../src/db/repositories/audit-scores.js';
import {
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

describe.skipIf(!hasTestDb())('watchdog repositories, edge cases', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  const postIds = new Map<string, string>();

  const addPost = async (pageId: PageId, key: string) => {
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: key,
      draftId: null,
      scheduledAt: null,
    });
    postIds.set(key, row.id);
  };

  const postOf = (key: string) => postIds.get(key)!;

  const moderationRows = () =>
    testDb.db.selectFrom('comment_moderation').selectAll().orderBy('id').execute();

  const auditRows = () =>
    testDb.db.selectFrom('audit_scores').selectAll().orderBy('id').execute();

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const pageId of [alpha, beta]) {
      await upsertPage(testDb.db, { id: pageId, fbPageId: null, name: pageId, niche: 'news' });
    }
    await addPost(alpha, 'a1');
    await addPost(alpha, 'a2');
    await addPost(beta, 'b1');
  });

  beforeEach(async () => {
    await testDb.db.deleteFrom('comment_moderation').execute();
    await testDb.db.deleteFrom('audit_scores').execute();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  describe('insertClassifications', () => {
    it('keeps the first of two equal comment ids in one batch', async () => {
      const rows = [comment('c1'), comment('c1', { message: 'second' })];

      expect(await insertClassifications(testDb.db, alpha, rows)).toBe(1);
      expect((await moderationRows()).map((row) => row.message)).toEqual(['message of c1']);
    });

    it('counts only the new rows of a mixed batch', async () => {
      await insertClassifications(testDb.db, alpha, [comment('c1')]);

      const count = await insertClassifications(testDb.db, alpha, [comment('c1'), comment('c2')]);

      expect(count).toBe(1);
      expect(await moderationRows()).toHaveLength(2);
    });

    it.each([
      ['category', { category: 'bogus' as NewRow['category'] }],
      ['sentiment', { sentiment: 'bogus' as NewRow['sentiment'] }],
      ['action', { action: 'bogus' as NewRow['action'] }],
    ])('stores nothing of a batch with a bad %s', async (_name, bad) => {
      const rows = [comment('good'), comment('bad', bad)];

      await expect(insertClassifications(testDb.db, alpha, rows)).rejects.toMatchObject({
        code: '23514',
      });
      expect(await moderationRows()).toEqual([]);
    });

    it.each([
      ['of another page', () => postOf('b1')],
      ['that does not exist', () => '999999'],
    ])('stores nothing of a batch with a post %s', async (_name, badPost) => {
      const rows = [
        comment('good', { postId: postOf('a1') }),
        comment('bad', { postId: badPost() }),
      ];

      await expect(insertClassifications(testDb.db, alpha, rows)).rejects.toThrow(
        `post ${badPost()} not found for page alpha-news`,
      );
      expect(await moderationRows()).toEqual([]);
    });
  });

  describe('hides', () => {
    const insertOne = async (fbCommentId: string) => {
      await insertClassifications(testDb.db, alpha, [comment(fbCommentId)]);
      const row = (await moderationRows()).find((r) => r.fb_comment_id === fbCommentId);
      return row!.id;
    };

    it('orders by classification time, not by id', async () => {
      // The later id gets the earlier time: classified_at can be set on insert only.
      await insertOne('late');
      await testDb.db
        .insertInto('comment_moderation')
        .values({
          page_id: alpha,
          post_id: null,
          fb_post_id: 'fb-post-1',
          fb_comment_id: 'early',
          message: 'x',
          category: 'spam-scam',
          sentiment: 'neutral',
          action: 'pending-hide',
          model: 'm',
          prompt_version: 'moderation-v1',
          comment_created_at: EPOCH,
          classified_at: EPOCH,
        })
        .execute();

      const pending = await listPendingHides(testDb.db, alpha, 3);

      expect(pending.map((row) => row.fbCommentId)).toEqual(['early', 'late']);
    });

    it('lists nothing when no attempt is allowed', async () => {
      await insertOne('c1');

      expect(await listPendingHides(testDb.db, alpha, 0)).toEqual([]);
    });

    it('clears the earlier error when a failure comes without one', async () => {
      const id = await insertOne('c1');

      await recordHideResult(testDb.db, alpha, id, 'hide-failed', 'first');
      await recordHideResult(testDb.db, alpha, id, 'hide-failed');

      const [row] = await moderationRows();
      expect(row).toMatchObject({ hide_attempts: 2, last_error: null, hidden_at: null });
    });

    it('moves updated_at on a result', async () => {
      const id = await insertOne('c1');
      await testDb.db.updateTable('comment_moderation').set({ updated_at: EPOCH }).execute();

      await recordHideResult(testDb.db, alpha, id, 'hidden');

      const [row] = await moderationRows();
      expect(row!.updated_at.getTime()).toBeGreaterThan(EPOCH.getTime());
    });

    it('throws for an id that does not exist', async () => {
      await expect(recordHideResult(testDb.db, alpha, '999999', 'hidden')).rejects.toThrow(
        'comment moderation 999999 not found for page alpha-news',
      );
    });
  });

  describe('audit scores', () => {
    it('does not overwrite a row that belongs to another page', async () => {
      // Cannot happen through the repository; the contract still asks the upsert to check it.
      await testDb.db
        .insertInto('audit_scores')
        .values({ page_id: beta, post_id: postOf('a1'), score: 5, note: 'beta' })
        .execute();
      const before = await auditRows();

      const upsert = upsertAuditScore(testDb.db, alpha, {
        postId: postOf('a1'),
        score: 1,
        note: null,
      });

      await expect(upsert).rejects.toThrow(`post ${postOf('a1')} not found for page alpha-news`);
      expect(await auditRows()).toEqual(before);
    });

    it('keeps the old score when a new one is out of range', async () => {
      const postId = postOf('a1');
      await upsertAuditScore(testDb.db, alpha, { postId, score: 3, note: 'kept' });
      const before = await auditRows();

      await expect(
        upsertAuditScore(testDb.db, alpha, { postId, score: 0, note: null }),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await auditRows()).toEqual(before);
    });

    it('reports created once for two concurrent scorings', async () => {
      const s = { postId: postOf('a1'), score: 3, note: null };

      const results = await Promise.all([
        upsertAuditScore(testDb.db, alpha, s),
        upsertAuditScore(testDb.db, alpha, s),
      ]);

      expect(results.map((result) => result.created).sort()).toEqual([false, true]);
      expect(await auditRows()).toHaveLength(1);
    });

    it('reports created correctly inside one transaction', async () => {
      const s = { postId: postOf('a1'), score: 3, note: null };

      const created = await testDb.db.transaction().execute(async (trx) => {
        const first = await upsertAuditScore(trx, alpha, s);
        const second = await upsertAuditScore(trx, alpha, s);
        const third = await upsertAuditScore(trx, alpha, s);
        return [first.created, second.created, third.created];
      });

      expect(created).toEqual([true, false, false]);
    });

    it('includes the boundary time and orders by the last change', async () => {
      const first = await upsertAuditScore(testDb.db, alpha, {
        postId: postOf('a1'),
        score: 3,
        note: null,
      });
      const second = await upsertAuditScore(testDb.db, alpha, {
        postId: postOf('a2'),
        score: 4,
        note: null,
      });
      await testDb.db.updateTable('audit_scores').set({ updated_at: EPOCH }).execute();

      const atBoundary = await listAuditScores(testDb.db, alpha, EPOCH);
      expect(atBoundary.map((row) => row.id)).toEqual([first.row.id, second.row.id]);

      await upsertAuditScore(testDb.db, alpha, { postId: postOf('a1'), score: 1, note: null });

      const after = await listAuditScores(testDb.db, alpha, EPOCH);
      expect(after.map((row) => row.id)).toEqual([second.row.id, first.row.id]);
    });
  });
});
