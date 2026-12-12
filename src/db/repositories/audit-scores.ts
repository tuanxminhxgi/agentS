// The owner's 1-5 score of a sampled post, to compare with the reviewer's.
import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { AuditScoresTable } from '../schema.js';
import { selectForPage } from './scope.js';

export interface AuditScoreRow {
  id: string;
  pageId: PageId;
  postId: string;
  score: number;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toRow(pageId: PageId, row: Selectable<AuditScoresTable>): AuditScoreRow {
  return {
    id: row.id,
    pageId,
    postId: row.post_id,
    score: row.score,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const now = () => sql<Date>`now()`;

/** One score per post: scoring again overwrites. The post has to belong to the page. */
export async function upsertAuditScore(
  db: Db,
  pageId: PageId,
  s: { postId: string; score: number; note: string | null },
): Promise<{ row: AuditScoreRow; created: boolean }> {
  const post = await selectForPage(db, 'posts', pageId)
    .select('id')
    .where('id', '=', s.postId)
    .executeTakeFirst();
  if (!post) throw new Error(`post ${s.postId} not found for page ${pageId}`);

  const row = await db
    .insertInto('audit_scores')
    .values({ page_id: pageId, post_id: s.postId, score: s.score, note: s.note })
    .onConflict((oc) =>
      oc
        .column('post_id')
        .doUpdateSet({ score: s.score, note: s.note, updated_at: now() })
        .where('audit_scores.page_id', '=', pageId),
    )
    .returningAll()
    // Postgres leaves xmax at 0 on a freshly inserted row and sets it on an updated one.
    .returning(sql<boolean>`xmax = 0`.as('created'))
    .executeTakeFirst();
  if (!row) throw new Error(`post ${s.postId} not found for page ${pageId}`);
  return { row: toRow(pageId, row), created: row.created };
}

/** Scores given or changed since `since`, oldest first. */
export async function listAuditScores(
  db: Db,
  pageId: PageId,
  since: Date,
): Promise<AuditScoreRow[]> {
  const rows = await selectForPage(db, 'audit_scores', pageId)
    .selectAll()
    .where('updated_at', '>=', since)
    .orderBy('updated_at')
    .orderBy('id')
    .execute();
  return rows.map((row) => toRow(pageId, row));
}
