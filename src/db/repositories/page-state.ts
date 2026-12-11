import { sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import { selectForPage } from './scope.js';

export async function getPageState(
  db: Db,
  pageId: PageId,
): Promise<{ paused: boolean; reason: string | null; updatedAt: Date }> {
  const row = await selectForPage(db, 'page_state', pageId)
    .select(['paused', 'reason', 'updated_at'])
    .executeTakeFirst();
  if (!row) throw new Error(`unknown page: ${pageId}`);
  return { paused: row.paused, reason: row.reason, updatedAt: row.updated_at };
}

// Throws on an unknown page: a pause that silently changes nothing would leave the page publishing.
async function writePageState(
  db: Db,
  pageId: PageId,
  state: { paused: boolean; reason: string | null },
): Promise<void> {
  const result = await db
    .updateTable('page_state')
    .set({ ...state, updated_at: sql<Date>`now()` })
    .where('page_id', '=', pageId)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw new Error(`unknown page: ${pageId}`);
}

export async function setPaused(db: Db, pageId: PageId, reason: string): Promise<void> {
  if (reason.trim() === '') throw new Error('a pause needs a reason');
  await writePageState(db, pageId, { paused: true, reason });
}

export async function resumePage(db: Db, pageId: PageId): Promise<void> {
  await writePageState(db, pageId, { paused: false, reason: null });
}
