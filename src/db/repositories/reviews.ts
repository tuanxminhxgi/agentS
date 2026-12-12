// Reviewer verdicts, one row per review of a draft version.
import type { Selectable } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { ReviewsTable } from '../schema.js';
import { getDraft } from './drafts.js';
import { selectForPage } from './scope.js';

export interface ReviewRow {
  id: string;
  pageId: PageId;
  draftId: string;
  score: number;
  issues: unknown[];
  model: string;
  promptVersion: string | null;
  passed: boolean;
  createdAt: Date;
}

export interface NewReview {
  draftId: string;
  score: number;
  issues: unknown[];
  model: string;
  promptVersion: string;
  passed: boolean;
}

function toRow(pageId: PageId, row: Selectable<ReviewsTable>): ReviewRow {
  return {
    id: row.id,
    pageId,
    draftId: row.draft_id,
    score: Number(row.score),
    issues: row.issues as unknown[],
    model: row.model,
    promptVersion: row.prompt_version,
    passed: row.passed,
    createdAt: row.created_at,
  };
}

/** The draft has to belong to the page. */
export async function insertReview(
  db: Db,
  pageId: PageId,
  r: NewReview,
): Promise<{ id: string }> {
  if (!(await getDraft(db, pageId, r.draftId))) {
    throw new Error(`draft ${r.draftId} not found for page ${pageId}`);
  }
  return db
    .insertInto('reviews')
    .values({
      page_id: pageId,
      draft_id: r.draftId,
      score: r.score,
      issues: JSON.stringify(r.issues),
      model: r.model,
      prompt_version: r.promptVersion,
      passed: r.passed,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** Reviews of one draft, oldest first. */
export async function listReviews(db: Db, pageId: PageId, draftId: string): Promise<ReviewRow[]> {
  const rows = await selectForPage(db, 'reviews', pageId)
    .selectAll()
    .where('draft_id', '=', draftId)
    .orderBy('id')
    .execute();
  return rows.map((row) => toRow(pageId, row));
}

/** Reviews of every draft version of one brief, oldest first. */
export async function listReviewsForBrief(
  db: Db,
  pageId: PageId,
  briefId: string,
): Promise<ReviewRow[]> {
  const rows = await selectForPage(db, 'reviews', pageId)
    .selectAll()
    .where('draft_id', 'in', (eb) =>
      eb
        .selectFrom('drafts')
        .select('drafts.id')
        .where('drafts.page_id', '=', pageId)
        .where('drafts.brief_id', '=', briefId),
    )
    .orderBy('id')
    .execute();
  return rows.map((row) => toRow(pageId, row));
}
