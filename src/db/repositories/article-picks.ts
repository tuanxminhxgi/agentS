// Articles the pipeline may still offer to a page.
import { sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import { selectForPage } from './scope.js';

export interface PlannableArticleRow {
  id: string;
  title: string;
  canonicalUrl: string;
  publishedAt: Date;
  fetchedAt: Date;
  relevance: number;
  timeliness: 'timely' | 'evergreen';
  sensitivity: string[];
  summary: string;
  body: string;
}

function readTriage(triage: unknown): { sensitivity: string[]; summary: string } {
  const t = typeof triage === 'object' && triage !== null ? (triage as Record<string, unknown>) : {};
  const sensitivity = Array.isArray(t.sensitivity)
    ? t.sensitivity.filter((flag): flag is string => typeof flag === 'string')
    : [];
  return { sensitivity, summary: typeof t.summary === 'string' ? t.summary : '' };
}

/**
 * Triaged articles of the page with a known date and enough relevance, best first (relevance,
 * then newest). A `timely` article older than `timelySince` is left out; `evergreen` ones
 * keep their age. An article is used up once any brief of the same page names it.
 */
export async function listPlannableArticles(
  db: Db,
  pageId: PageId,
  opts: { minRelevance: number; timelySince: Date; limit: number },
): Promise<PlannableArticleRow[]> {
  const rows = await selectForPage(db, 'articles', pageId)
    .selectAll()
    .where('triage_status', '=', 'done')
    .where('relevance', '>=', opts.minRelevance)
    .where('date_unknown', '=', false)
    .where('published_at', 'is not', null)
    .where('timeliness', 'is not', null)
    .where((eb) =>
      eb.or([eb('timeliness', '=', 'evergreen'), eb('published_at', '>=', opts.timelySince)]),
    )
    .where(
      sql<boolean>`not exists (
        select 1 from briefs
        where briefs.page_id = ${pageId} and articles.id = any(briefs.article_ids)
      )`,
    )
    .orderBy('relevance', 'desc')
    .orderBy('published_at', 'desc')
    .orderBy('id')
    .limit(opts.limit)
    .execute();

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    canonicalUrl: row.canonical_url,
    publishedAt: row.published_at as Date,
    fetchedAt: row.fetched_at,
    relevance: row.relevance as number,
    timeliness: row.timeliness as 'timely' | 'evergreen',
    ...readTriage(row.triage),
    body: row.body,
  }));
}
