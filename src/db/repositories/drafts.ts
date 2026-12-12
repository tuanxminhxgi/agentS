// Every version of a draft with its guard result and image, kept for provenance and shadow review.
import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { DraftsTable } from '../schema.js';
import { type BriefRow, briefToRow, type BriefStatus, getBrief } from './briefs.js';
import { selectForPage } from './scope.js';

export type DraftStatus = 'pending-review' | 'guard-failed' | 'rejected' | 'accepted';

export interface DraftRow {
  id: string;
  pageId: PageId;
  briefId: string;
  version: number;
  text: string;
  caption: string | null;
  hashtags: string[];
  guard: Record<string, unknown> | null;
  image: Record<string, unknown> | null;
  imagePath: string | null;
  promptVersion: string | null;
  model: string | null;
  fingerprint: string | null;
  status: DraftStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewDraft {
  briefId: string;
  version: number;
  text: string;
  caption: string | null;
  hashtags: string[];
  promptVersion: string | null;
  model: string | null;
  fingerprint: string | null;
  status: DraftStatus;
}

function toRow(pageId: PageId, row: Selectable<DraftsTable>): DraftRow {
  return {
    id: row.id,
    pageId,
    briefId: row.brief_id,
    version: row.version,
    text: row.text,
    caption: row.caption,
    hashtags: row.hashtags,
    guard: row.guard as Record<string, unknown> | null,
    image: row.image as Record<string, unknown> | null,
    imagePath: row.image_path,
    promptVersion: row.prompt_version,
    model: row.model,
    fingerprint: row.fingerprint,
    status: row.status as DraftStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const now = () => sql<Date>`now()`;

function notFound(pageId: PageId, id: string): Error {
  return new Error(`draft ${id} not found for page ${pageId}`);
}

/**
 * Stores version `d.version` of a brief, or returns the row that already has it (the unique
 * `(brief_id, version)` decides). The brief has to belong to the page.
 */
export async function insertDraft(
  db: Db,
  pageId: PageId,
  d: NewDraft,
): Promise<{ row: DraftRow; created: boolean }> {
  if (!(await getBrief(db, pageId, d.briefId))) {
    throw new Error(`brief ${d.briefId} not found for page ${pageId}`);
  }
  const inserted = await db
    .insertInto('drafts')
    .values({
      page_id: pageId,
      brief_id: d.briefId,
      version: d.version,
      text: d.text,
      caption: d.caption,
      hashtags: d.hashtags,
      prompt_version: d.promptVersion,
      model: d.model,
      fingerprint: d.fingerprint,
      status: d.status,
    })
    .onConflict((oc) => oc.columns(['brief_id', 'version']).doNothing())
    .returningAll()
    .executeTakeFirst();
  if (inserted) return { row: toRow(pageId, inserted), created: true };

  const existing = await selectForPage(db, 'drafts', pageId)
    .selectAll()
    .where('brief_id', '=', d.briefId)
    .where('version', '=', d.version)
    .executeTakeFirstOrThrow();
  return { row: toRow(pageId, existing), created: false };
}

export async function getDraft(db: Db, pageId: PageId, id: string): Promise<DraftRow | undefined> {
  const row = await selectForPage(db, 'drafts', pageId)
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  return row && toRow(pageId, row);
}

/** All versions of a brief's draft, oldest version first. */
export async function listDrafts(db: Db, pageId: PageId, briefId: string): Promise<DraftRow[]> {
  const rows = await selectForPage(db, 'drafts', pageId)
    .selectAll()
    .where('brief_id', '=', briefId)
    .orderBy('version')
    .execute();
  return rows.map((row) => toRow(pageId, row));
}

export async function latestDraft(
  db: Db,
  pageId: PageId,
  briefId: string,
): Promise<DraftRow | undefined> {
  const row = await selectForPage(db, 'drafts', pageId)
    .selectAll()
    .where('brief_id', '=', briefId)
    .orderBy('version', 'desc')
    .executeTakeFirst();
  return row && toRow(pageId, row);
}

export async function setDraftGuard(
  db: Db,
  pageId: PageId,
  id: string,
  guard: Record<string, unknown>,
  status: DraftStatus,
): Promise<void> {
  const result = await db
    .updateTable('drafts')
    .set({ guard: JSON.stringify(guard), status, updated_at: now() })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw notFound(pageId, id);
}

export async function setDraftStatus(
  db: Db,
  pageId: PageId,
  id: string,
  status: DraftStatus,
): Promise<void> {
  const result = await db
    .updateTable('drafts')
    .set({ status, updated_at: now() })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw notFound(pageId, id);
}

export async function setDraftCaption(
  db: Db,
  pageId: PageId,
  id: string,
  caption: string,
  fingerprint: string | null,
): Promise<void> {
  const result = await db
    .updateTable('drafts')
    .set({ caption, fingerprint, updated_at: now() })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw notFound(pageId, id);
}

export async function setDraftImage(
  db: Db,
  pageId: PageId,
  id: string,
  imagePath: string,
  image: Record<string, unknown>,
): Promise<void> {
  const result = await db
    .updateTable('drafts')
    .set({ image_path: imagePath, image: JSON.stringify(image), updated_at: now() })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw notFound(pageId, id);
}

const POSTED_BRIEF_STATUSES: BriefStatus[] = ['scheduled', 'awaiting-approval'];

/**
 * Captions of this page's accepted drafts whose brief is scheduled or waiting for approval,
 * created since `since` - what a new caption must not repeat.
 */
export async function recentPostedCaptions(
  db: Db,
  pageId: PageId,
  since: Date,
): Promise<{ draftId: string; caption: string; fingerprint: string | null }[]> {
  const rows = await selectForPage(db, 'drafts', pageId)
    .select(['id', 'caption', 'fingerprint'])
    .where('status', '=', 'accepted')
    .where('caption', 'is not', null)
    .where('created_at', '>=', since)
    .where('brief_id', 'in', (eb) =>
      eb
        .selectFrom('briefs')
        .select('briefs.id')
        .where('briefs.page_id', '=', pageId)
        .where('briefs.status', 'in', POSTED_BRIEF_STATUSES),
    )
    .orderBy('id')
    .$narrowType<{ caption: string }>()
    .execute();
  return rows.map((row) => ({
    draftId: row.id,
    caption: row.caption,
    fingerprint: row.fingerprint,
  }));
}

/** Briefs waiting for the owner, oldest slot first, each with its latest accepted draft. */
export async function listAwaitingApproval(
  db: Db,
  pageId: PageId,
): Promise<{ brief: BriefRow; draft: DraftRow }[]> {
  const briefs = await selectForPage(db, 'briefs', pageId)
    .selectAll()
    .where('status', '=', 'awaiting-approval')
    .orderBy('slot_at')
    .orderBy('id')
    .execute();
  if (briefs.length === 0) return [];

  const drafts = await selectForPage(db, 'drafts', pageId)
    .selectAll()
    .where('status', '=', 'accepted')
    .where(
      'brief_id',
      'in',
      briefs.map((brief) => brief.id),
    )
    .orderBy('version')
    .execute();
  const latest = new Map<string, DraftRow>();
  for (const draft of drafts) latest.set(draft.brief_id, toRow(pageId, draft));

  const pairs: { brief: BriefRow; draft: DraftRow }[] = [];
  for (const brief of briefs) {
    const draft = latest.get(brief.id);
    if (draft) pairs.push({ brief: briefToRow(pageId, brief), draft });
  }
  return pairs;
}
