// One row per page and local day. Dates go in and out as `YYYY-MM-DD`, never through a JS Date.
import { sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import { selectForPage } from './scope.js';

const toDate = (date: string) => sql<Date>`${date}::date`;
const dateText = () => sql<string>`to_char(snapshot_date, 'YYYY-MM-DD')`.as('date');

/** Stores a day's snapshot; a stored day is never changed. */
export async function insertPageSnapshot(
  db: Db,
  pageId: PageId,
  s: { date: string; metrics: Record<string, unknown>; unsupported: string[] },
): Promise<{ created: boolean }> {
  const inserted = await db
    .insertInto('page_snapshots')
    .values({
      page_id: pageId,
      snapshot_date: s.date,
      metrics: JSON.stringify(s.metrics),
      unsupported: s.unsupported,
    })
    .onConflict((oc) => oc.columns(['page_id', 'snapshot_date']).doNothing())
    .returning('id')
    .executeTakeFirst();
  return { created: inserted !== undefined };
}

/** The snapshots from `since` to `until` inclusive, oldest day first. */
export async function listPageSnapshots(
  db: Db,
  pageId: PageId,
  range: { since: string; until: string },
): Promise<
  { date: string; metrics: Record<string, unknown>; unsupported: string[]; collectedAt: Date }[]
> {
  const rows = await selectForPage(db, 'page_snapshots', pageId)
    .select([dateText(), 'metrics', 'unsupported', 'collected_at'])
    .where('snapshot_date', '>=', toDate(range.since))
    .where('snapshot_date', '<=', toDate(range.until))
    .orderBy('snapshot_date')
    .execute();
  return rows.map((row) => ({
    date: row.date,
    metrics: row.metrics as Record<string, unknown>,
    unsupported: row.unsupported,
    collectedAt: row.collected_at,
  }));
}

/** The days from `since` on that have a snapshot, oldest first. */
export async function snapshotDates(db: Db, pageId: PageId, since: string): Promise<string[]> {
  const rows = await selectForPage(db, 'page_snapshots', pageId)
    .select(dateText())
    .where('snapshot_date', '>=', toDate(since))
    .orderBy('snapshot_date')
    .execute();
  return rows.map((row) => row.date);
}
