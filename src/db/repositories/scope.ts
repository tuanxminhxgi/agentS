import type { SelectQueryBuilder } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { Database, PageOwnedTable } from '../schema.js';

/** The base of every read of a page-owned table: the page filter is already applied. */
export function selectForPage<T extends PageOwnedTable>(
  db: Db,
  table: T,
  pageId: PageId,
): SelectQueryBuilder<Database, T, object> {
  // Kysely cannot resolve column names for a generic table, so filter on the union of them.
  const query = db.selectFrom(table) as unknown as SelectQueryBuilder<
    Database,
    PageOwnedTable,
    object
  >;
  return query.where('page_id', '=', pageId);
}
