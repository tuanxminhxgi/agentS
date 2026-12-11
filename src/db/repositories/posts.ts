// Outgoing posts. The unique idempotency key is what keeps one post from being published twice.
import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { PostsTable } from '../schema.js';
import { selectForPage } from './scope.js';

export type PostStatus = 'pending' | 'scheduled' | 'published' | 'failed' | 'deleted';

export interface PostRow {
  id: string;
  pageId: PageId;
  draftId: string | null;
  idempotencyKey: string;
  fbPostId: string | null;
  scheduledAt: Date | null;
  status: PostStatus;
  permalink: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toRow(pageId: PageId, row: Selectable<PostsTable>): PostRow {
  return {
    id: row.id,
    pageId,
    draftId: row.draft_id,
    idempotencyKey: row.idempotency_key,
    fbPostId: row.fb_post_id,
    scheduledAt: row.scheduled_at,
    status: row.status as PostStatus,
    permalink: row.permalink,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const now = () => sql<Date>`now()`;

/**
 * Takes the key with a `pending` row, or returns the row that already has it. The unique
 * constraint decides, so of two concurrent callers only one gets `created: true`.
 */
export async function claimPost(
  db: Db,
  pageId: PageId,
  p: { idempotencyKey: string; draftId: string | null; scheduledAt: Date | null },
): Promise<{ row: PostRow; created: boolean }> {
  const inserted = await db
    .insertInto('posts')
    .values({
      page_id: pageId,
      draft_id: p.draftId,
      idempotency_key: p.idempotencyKey,
      fb_post_id: null,
      scheduled_at: p.scheduledAt,
      status: 'pending',
      permalink: null,
    })
    .onConflict((oc) => oc.column('idempotency_key').doNothing())
    .returningAll()
    .executeTakeFirst();
  if (inserted) return { row: toRow(pageId, inserted), created: true };

  const existing = await getPostByKey(db, pageId, p.idempotencyKey);
  if (!existing) throw new Error('idempotency key belongs to another page');
  return { row: existing, created: false };
}

export async function markPostRemote(
  db: Db,
  pageId: PageId,
  id: string,
  p: { fbPostId: string; status: 'scheduled' | 'published'; permalink?: string | null },
): Promise<void> {
  await db
    .updateTable('posts')
    .set({
      fb_post_id: p.fbPostId,
      status: p.status,
      ...(p.permalink === undefined ? {} : { permalink: p.permalink }),
      updated_at: now(),
    })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .execute();
}

export async function markPostFailed(db: Db, pageId: PageId, id: string): Promise<void> {
  await db
    .updateTable('posts')
    .set({ status: 'failed', updated_at: now() })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .execute();
}

/**
 * `failed` -> `pending`; false when the row was not `failed` (any more). A retry may be for
 * another time than the first attempt: `scheduledAt` replaces the stored one.
 */
export async function resetFailedPost(
  db: Db,
  pageId: PageId,
  id: string,
  p?: { scheduledAt: Date | null },
): Promise<boolean> {
  const result = await db
    .updateTable('posts')
    .set({
      status: 'pending',
      ...(p === undefined ? {} : { scheduled_at: p.scheduledAt }),
      updated_at: now(),
    })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .where('status', '=', 'failed')
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}

export async function getPostByKey(
  db: Db,
  pageId: PageId,
  key: string,
): Promise<PostRow | undefined> {
  const row = await selectForPage(db, 'posts', pageId)
    .selectAll()
    .where('idempotency_key', '=', key)
    .executeTakeFirst();
  return row && toRow(pageId, row);
}

export async function getPostByFbId(
  db: Db,
  pageId: PageId,
  fbPostId: string,
): Promise<PostRow | undefined> {
  const row = await selectForPage(db, 'posts', pageId)
    .selectAll()
    .where('fb_post_id', '=', fbPostId)
    .executeTakeFirst();
  return row && toRow(pageId, row);
}

export async function updatePostRemoteStatus(
  db: Db,
  pageId: PageId,
  fbPostId: string,
  p: { status: PostStatus; permalink: string | null },
): Promise<boolean> {
  const result = await db
    .updateTable('posts')
    .set({ status: p.status, permalink: p.permalink, updated_at: now() })
    .where('page_id', '=', pageId)
    .where('fb_post_id', '=', fbPostId)
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}
