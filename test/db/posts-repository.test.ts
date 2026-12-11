import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId } from '../../src/core/ids.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import {
  claimPost,
  getPostByFbId,
  getPostByKey,
  markPostFailed,
  markPostRemote,
  resetFailedPost,
  updatePostRemoteStatus,
} from '../../src/db/repositories/posts.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const AT = new Date('2026-02-01T10:00:00Z');
const LONG_AGO = new Date('2020-01-01T00:00:00Z');

describe.skipIf(!hasTestDb())('posts repository', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  const claim = (idempotencyKey: string, pageId = alpha) =>
    claimPost(testDb.db, pageId, { idempotencyKey, draftId: null, scheduledAt: AT });

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('claims a key once and returns the same row afterwards', async () => {
    const first = await claim('claim-once');
    const second = await claim('claim-once');

    expect(first.created).toBe(true);
    expect(first.row).toMatchObject({
      pageId: alpha,
      draftId: null,
      idempotencyKey: 'claim-once',
      fbPostId: null,
      scheduledAt: AT,
      status: 'pending',
      permalink: null,
    });
    expect(second).toEqual({ row: first.row, created: false });
  });

  it('refuses a key that another page holds', async () => {
    await claim('shared-key');

    await expect(claim('shared-key', beta)).rejects.toThrow(
      'idempotency key belongs to another page',
    );
    expect(await getPostByKey(testDb.db, beta, 'shared-key')).toBeUndefined();
  });

  it('records the remote post and finds it only under its own page', async () => {
    const { row } = await claim('remote');
    await testDb.db
      .updateTable('posts')
      .set({ updated_at: LONG_AGO })
      .where('id', '=', row.id)
      .execute();

    await markPostRemote(testDb.db, beta, row.id, { fbPostId: 'x_1', status: 'published' });
    expect(await getPostByKey(testDb.db, alpha, 'remote')).toMatchObject({ status: 'pending' });

    await markPostRemote(testDb.db, alpha, row.id, { fbPostId: '1_2', status: 'scheduled' });

    const found = await getPostByFbId(testDb.db, alpha, '1_2');
    expect(found).toMatchObject({ id: row.id, fbPostId: '1_2', status: 'scheduled' });
    expect(found?.updatedAt.getTime()).toBeGreaterThan(LONG_AGO.getTime());
    expect(await getPostByFbId(testDb.db, beta, '1_2')).toBeUndefined();
  });

  it('resets only a failed post', async () => {
    const { row } = await claim('reset');
    expect(await resetFailedPost(testDb.db, alpha, row.id)).toBe(false);

    await markPostFailed(testDb.db, alpha, row.id);
    expect(await resetFailedPost(testDb.db, beta, row.id)).toBe(false);
    expect(await resetFailedPost(testDb.db, alpha, row.id)).toBe(true);
    expect(await getPostByKey(testDb.db, alpha, 'reset')).toMatchObject({
      status: 'pending',
      scheduledAt: AT,
    });

    await markPostFailed(testDb.db, alpha, row.id);
    expect(await resetFailedPost(testDb.db, alpha, row.id, { scheduledAt: null })).toBe(true);
    expect(await getPostByKey(testDb.db, alpha, 'reset')).toMatchObject({ scheduledAt: null });
  });

  it('updates the remote status of one page only', async () => {
    const { row } = await claim('status');
    await markPostRemote(testDb.db, alpha, row.id, { fbPostId: '1_9', status: 'scheduled' });
    const next = { status: 'published', permalink: 'https://example.test/p/9' } as const;

    expect(await updatePostRemoteStatus(testDb.db, beta, '1_9', next)).toBe(false);
    expect(await updatePostRemoteStatus(testDb.db, alpha, '1_9', next)).toBe(true);
    expect(await getPostByFbId(testDb.db, alpha, '1_9')).toMatchObject(next);
  });
});
