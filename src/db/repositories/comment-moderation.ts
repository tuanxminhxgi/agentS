// One row per classified comment: what was decided about it and whether the hide went through.
import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { CommentModerationTable } from '../schema.js';
import { selectForPage } from './scope.js';

export interface CommentModerationRow {
  id: string;
  pageId: PageId;
  postId: string | null;
  fbPostId: string;
  fbCommentId: string;
  message: string;
  category: 'spam-scam' | 'abusive' | 'normal';
  sentiment: 'negative' | 'neutral' | 'positive';
  action: 'none' | 'pending-hide' | 'hidden' | 'hide-failed';
  hideAttempts: number;
  lastError: string | null;
  model: string;
  promptVersion: string;
  commentCreatedAt: Date;
  classifiedAt: Date;
  hiddenAt: Date | null;
}

function toRow(pageId: PageId, row: Selectable<CommentModerationTable>): CommentModerationRow {
  return {
    id: row.id,
    pageId,
    postId: row.post_id,
    fbPostId: row.fb_post_id,
    fbCommentId: row.fb_comment_id,
    message: row.message,
    category: row.category as CommentModerationRow['category'],
    sentiment: row.sentiment as CommentModerationRow['sentiment'],
    action: row.action as CommentModerationRow['action'],
    hideAttempts: row.hide_attempts,
    lastError: row.last_error,
    model: row.model,
    promptVersion: row.prompt_version,
    commentCreatedAt: row.comment_created_at,
    classifiedAt: row.classified_at,
    hiddenAt: row.hidden_at,
  };
}

const now = () => sql<Date>`now()`;

/**
 * Stores the comments that have no row yet and returns how many that were; a stored row is never
 * changed. A `postId` has to belong to the page.
 */
export async function insertClassifications(
  db: Db,
  pageId: PageId,
  rows: Omit<
    CommentModerationRow,
    'id' | 'pageId' | 'hideAttempts' | 'lastError' | 'classifiedAt' | 'hiddenAt'
  >[],
): Promise<number> {
  if (rows.length === 0) return 0;

  const postIds = [...new Set(rows.flatMap((row) => (row.postId === null ? [] : [row.postId])))];
  if (postIds.length > 0) {
    const owned = await selectForPage(db, 'posts', pageId)
      .select('id')
      .where('id', 'in', postIds)
      .execute();
    const known = new Set(owned.map((post) => post.id));
    const foreign = postIds.find((id) => !known.has(id));
    if (foreign !== undefined) throw new Error(`post ${foreign} not found for page ${pageId}`);
  }

  const inserted = await db
    .insertInto('comment_moderation')
    .values(
      rows.map((row) => ({
        page_id: pageId,
        post_id: row.postId,
        fb_post_id: row.fbPostId,
        fb_comment_id: row.fbCommentId,
        message: row.message,
        category: row.category,
        sentiment: row.sentiment,
        action: row.action,
        model: row.model,
        prompt_version: row.promptVersion,
        comment_created_at: row.commentCreatedAt,
      })),
    )
    .onConflict((oc) => oc.columns(['page_id', 'fb_comment_id']).doNothing())
    .returning('id')
    .execute();
  return inserted.length;
}

/** Which of these comments already have a row on this page. */
export async function classifiedCommentIds(
  db: Db,
  pageId: PageId,
  fbCommentIds: string[],
): Promise<Set<string>> {
  if (fbCommentIds.length === 0) return new Set();
  const rows = await selectForPage(db, 'comment_moderation', pageId)
    .select('fb_comment_id')
    .where('fb_comment_id', 'in', fbCommentIds)
    .execute();
  return new Set(rows.map((row) => row.fb_comment_id));
}

/** Hides still to be done, including failed ones with attempts left, oldest classification first. */
export async function listPendingHides(
  db: Db,
  pageId: PageId,
  maxAttempts: number,
): Promise<CommentModerationRow[]> {
  const rows = await selectForPage(db, 'comment_moderation', pageId)
    .selectAll()
    .where('action', 'in', ['pending-hide', 'hide-failed'])
    .where('hide_attempts', '<', maxAttempts)
    .orderBy('classified_at')
    .orderBy('id')
    .execute();
  return rows.map((row) => toRow(pageId, row));
}

/** Counts one hide attempt. A success clears the error of earlier attempts. */
export async function recordHideResult(
  db: Db,
  pageId: PageId,
  id: string,
  result: 'hidden' | 'hide-failed',
  error?: string,
): Promise<void> {
  const updated = await db
    .updateTable('comment_moderation')
    .set((eb) => ({
      action: result,
      hide_attempts: eb('hide_attempts', '+', 1),
      last_error: result === 'hidden' ? null : (error ?? null),
      ...(result === 'hidden' ? { hidden_at: now() } : {}),
      updated_at: now(),
    }))
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (updated.numUpdatedRows === 0n) {
    throw new Error(`comment moderation ${id} not found for page ${pageId}`);
  }
}
