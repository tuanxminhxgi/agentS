import type { Selectable } from 'kysely';

import type { PageId, RunId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { EventsTable } from '../schema.js';

export type EventRow = Selectable<EventsTable>;

export interface NewEvent {
  pageId: PageId | null;
  runId: RunId | null;
  type: string;
  stage: string | null;
  payload: Record<string, unknown>;
}

interface ListEventsOptions {
  type?: string;
  /** Inclusive. */
  since?: Date;
  limit?: number;
}

const DEFAULT_LIMIT = 100;

export async function appendEvent(db: Db, e: NewEvent): Promise<{ id: string }> {
  return db
    .insertInto('events')
    .values({
      page_id: e.pageId,
      run_id: e.runId,
      type: e.type,
      stage: e.stage,
      payload: JSON.stringify(e.payload),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

// Newest first. The caller decides whose events these are.
function selectEvents(db: Db, { type, since, limit = DEFAULT_LIMIT }: ListEventsOptions) {
  let query = db
    .selectFrom('events')
    .selectAll()
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(limit);
  if (type !== undefined) query = query.where('type', '=', type);
  if (since !== undefined) query = query.where('created_at', '>=', since);
  return query;
}

export async function listEvents(
  db: Db,
  pageId: PageId,
  opts: ListEventsOptions = {},
): Promise<EventRow[]> {
  return selectEvents(db, opts).where('page_id', '=', pageId).execute();
}

/** Run-level events that belong to no page. */
export async function listGlobalEvents(db: Db, opts: ListEventsOptions = {}): Promise<EventRow[]> {
  return selectEvents(db, opts).where('page_id', 'is', null).execute();
}
