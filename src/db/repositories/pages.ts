import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { PagesTable } from '../schema.js';

export type PageRow = Selectable<PagesTable>;

/** Creates or updates a page. An existing pause flag is never touched. */
export async function upsertPage(
  db: Db,
  page: { id: PageId; fbPageId: string | null; name: string; niche: string },
): Promise<void> {
  const fields = { fb_page_id: page.fbPageId, name: page.name, niche: page.niche };

  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('pages')
      .values({ id: page.id, ...fields })
      .onConflict((oc) => oc.column('id').doUpdateSet({ ...fields, updated_at: sql<Date>`now()` }))
      .execute();
    await trx
      .insertInto('page_state')
      .values({ page_id: page.id, paused: false, reason: null })
      .onConflict((oc) => oc.column('page_id').doNothing())
      .execute();
  });
}

export async function getPage(db: Db, pageId: PageId): Promise<PageRow | undefined> {
  return db.selectFrom('pages').selectAll().where('id', '=', pageId).executeTakeFirst();
}

/** The root registry of pages: the only read across pages here. */
export async function listPages(db: Db): Promise<PageRow[]> {
  return db.selectFrom('pages').selectAll().orderBy('id').execute();
}
