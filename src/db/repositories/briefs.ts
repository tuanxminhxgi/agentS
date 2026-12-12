// One brief per (page, slot): the unique slot key is what keeps a slot from being planned twice.
import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { BriefsTable } from '../schema.js';
import { selectForPage } from './scope.js';

export type BriefStatus =
  | 'briefed'
  | 'accepted'
  | 'awaiting-approval'
  | 'scheduled'
  | 'dropped'
  | 'no-article';

export interface BriefRow {
  id: string;
  pageId: PageId;
  slotKey: string;
  slotAt: Date;
  articleIds: string[];
  content: Record<string, unknown>;
  attributes: Record<string, unknown>;
  status: BriefStatus;
  droppedReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewBrief {
  slotKey: string;
  slotAt: Date;
  articleIds: string[];
  content: Record<string, unknown>;
  attributes: Record<string, unknown>;
  status: BriefStatus;
  droppedReason?: string | null;
}

/** Maps a row read under `pageId`; `drafts.ts` uses it for the briefs it reads. */
export function briefToRow(pageId: PageId, row: Selectable<BriefsTable>): BriefRow {
  return {
    id: row.id,
    pageId,
    // The columns are nullable for rows written before 0003; every row of this repository has both.
    slotKey: row.slot_key as string,
    slotAt: row.slot_at as Date,
    articleIds: row.article_ids,
    content: row.content as Record<string, unknown>,
    attributes: row.attributes as Record<string, unknown>,
    status: row.status as BriefStatus,
    droppedReason: row.dropped_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Takes the slot with a new row, or returns the row that already has it. The unique
 * `(page_id, slot_key)` decides, so of two concurrent callers only one gets `created: true`.
 */
export async function insertBrief(
  db: Db,
  pageId: PageId,
  b: NewBrief,
): Promise<{ row: BriefRow; created: boolean }> {
  const inserted = await db
    .insertInto('briefs')
    .values({
      page_id: pageId,
      slot_key: b.slotKey,
      slot_at: b.slotAt,
      article_ids: b.articleIds,
      content: JSON.stringify(b.content),
      attributes: JSON.stringify(b.attributes),
      status: b.status,
      dropped_reason: b.droppedReason ?? null,
    })
    .onConflict((oc) => oc.columns(['page_id', 'slot_key']).doNothing())
    .returningAll()
    .executeTakeFirst();
  if (inserted) return { row: briefToRow(pageId, inserted), created: true };

  const existing = await selectForPage(db, 'briefs', pageId)
    .selectAll()
    .where('slot_key', '=', b.slotKey)
    .executeTakeFirstOrThrow();
  return { row: briefToRow(pageId, existing), created: false };
}

export async function getBrief(db: Db, pageId: PageId, id: string): Promise<BriefRow | undefined> {
  const row = await selectForPage(db, 'briefs', pageId)
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  return row && briefToRow(pageId, row);
}

export async function listBriefsBySlotKeys(
  db: Db,
  pageId: PageId,
  keys: string[],
): Promise<BriefRow[]> {
  if (keys.length === 0) return [];
  const rows = await selectForPage(db, 'briefs', pageId)
    .selectAll()
    .where('slot_key', 'in', keys)
    .orderBy('slot_at')
    .orderBy('id')
    .execute();
  return rows.map((row) => briefToRow(pageId, row));
}

export async function setBriefStatus(
  db: Db,
  pageId: PageId,
  id: string,
  status: BriefStatus,
  opts?: { droppedReason?: string; slotAt?: Date },
): Promise<void> {
  const result = await db
    .updateTable('briefs')
    .set({
      status,
      ...(opts?.droppedReason === undefined ? {} : { dropped_reason: opts.droppedReason }),
      ...(opts?.slotAt === undefined ? {} : { slot_at: opts.slotAt }),
      updated_at: sql<Date>`now()`,
    })
    .where('page_id', '=', pageId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw new Error(`brief ${id} not found for page ${pageId}`);
}
