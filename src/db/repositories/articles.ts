import { sql, type UpdateObject } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { Database } from '../schema.js';
import { selectForPage } from './scope.js';

export interface NewArticle {
  sourceId: string | null;
  url: string;
  canonicalUrl: string;
  urlHash: string;
  title: string;
  author: string | null;
  publishedAt: Date | null;
  dateUnknown: boolean;
  language: string | null;
  body: string;
  fingerprint: string | null;
  origin: 'run' | 'backfill';
}

export interface PendingArticle {
  id: string;
  url: string;
  title: string;
  publishedAt: Date | null;
  dateUnknown: boolean;
  body: string;
}

export interface TriageRecord {
  relevance: number;
  timeliness: 'timely' | 'evergreen';
  sensitivity: string[];
  summary: string;
  reason: string;
  model: string;
  promptVersion: string;
}

export async function insertArticle(
  db: Db,
  pageId: PageId,
  a: NewArticle,
): Promise<{ inserted: true; id: string } | { inserted: false; existingId: string }> {
  const inserted = await db
    .insertInto('articles')
    .values({
      page_id: pageId,
      source_id: a.sourceId,
      url: a.url,
      canonical_url: a.canonicalUrl,
      url_hash: a.urlHash,
      title: a.title,
      author: a.author,
      published_at: a.publishedAt,
      date_unknown: a.dateUnknown,
      language: a.language,
      body: a.body,
      fingerprint: a.fingerprint,
      origin: a.origin,
    })
    .onConflict((oc) => oc.columns(['page_id', 'url_hash']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted) return { inserted: true, id: inserted.id };

  const existing = await selectForPage(db, 'articles', pageId)
    .select('id')
    .where('url_hash', '=', a.urlHash)
    .executeTakeFirstOrThrow();
  return { inserted: false, existingId: existing.id };
}

export async function recentFingerprints(
  db: Db,
  pageId: PageId,
  since: Date,
): Promise<{ id: string; fingerprint: string }[]> {
  return selectForPage(db, 'articles', pageId)
    .select(['id', 'fingerprint'])
    .where('fingerprint', 'is not', null)
    .where('fetched_at', '>=', since)
    .orderBy('id')
    .$narrowType<{ fingerprint: string }>()
    .execute();
}

export async function listPendingTriage(
  db: Db,
  pageId: PageId,
  limit: number,
): Promise<PendingArticle[]> {
  const rows = await selectForPage(db, 'articles', pageId)
    .select(['id', 'url', 'title', 'published_at', 'date_unknown', 'body'])
    .where('triage_status', '=', 'pending')
    .orderBy('fetched_at')
    .orderBy('id')
    .limit(limit)
    .execute();

  return rows.map((row) => ({
    id: row.id,
    url: row.url,
    title: row.title,
    publishedAt: row.published_at,
    dateUnknown: row.date_unknown,
    body: row.body,
  }));
}

async function writeTriage(
  db: Db,
  pageId: PageId,
  articleId: string,
  values: UpdateObject<Database, 'articles'>,
): Promise<void> {
  const result = await db
    .updateTable('articles')
    .set(values)
    .where('page_id', '=', pageId)
    .where('id', '=', articleId)
    .executeTakeFirst();
  if (result.numUpdatedRows === 0n) {
    throw new Error(`article ${articleId} not found for page ${pageId}`);
  }
}

export async function saveTriage(
  db: Db,
  pageId: PageId,
  articleId: string,
  t: TriageRecord,
): Promise<void> {
  await writeTriage(db, pageId, articleId, {
    triage_status: 'done',
    relevance: t.relevance,
    timeliness: t.timeliness,
    triaged_at: sql<Date>`now()`,
    triage: JSON.stringify(t),
  });
}

export async function markTriageFailed(
  db: Db,
  pageId: PageId,
  articleId: string,
  reason: string,
): Promise<void> {
  await writeTriage(db, pageId, articleId, {
    triage_status: 'failed',
    triage: JSON.stringify({ error: reason }),
  });
}

export async function countArticles(
  db: Db,
  pageId: PageId,
  opts: { origin?: 'run' | 'backfill' } = {},
): Promise<number> {
  let query = selectForPage(db, 'articles', pageId).select((eb) =>
    eb.fn.countAll<string>().as('count'),
  );
  if (opts.origin) query = query.where('origin', '=', opts.origin);

  const row = await query.executeTakeFirstOrThrow();
  return Number(row.count);
}
