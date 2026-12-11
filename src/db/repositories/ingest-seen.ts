import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import { selectForPage } from './scope.js';

export async function seenUrlHashes(
  db: Db,
  pageId: PageId,
  hashes: string[],
): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();

  const rows = await selectForPage(db, 'ingest_seen', pageId)
    .select('url_hash')
    .where('url_hash', 'in', hashes)
    .execute();
  return new Set(rows.map((row) => row.url_hash));
}

/** The first record of a URL wins. */
export async function markSeen(
  db: Db,
  pageId: PageId,
  e: {
    urlHash: string;
    url: string;
    outcome: 'inserted' | 'duplicate' | 'skipped';
    reason?: string | null;
    articleId?: string | null;
  },
): Promise<void> {
  await db
    .insertInto('ingest_seen')
    .values({
      page_id: pageId,
      url_hash: e.urlHash,
      url: e.url,
      outcome: e.outcome,
      reason: e.reason ?? null,
      article_id: e.articleId ?? null,
    })
    .onConflict((oc) => oc.columns(['page_id', 'url_hash']).doNothing())
    .execute();
}
