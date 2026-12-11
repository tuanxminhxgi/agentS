import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import { selectForPage } from './scope.js';

export interface SourceSpec {
  kind: 'rss' | 'sitemap' | 'html';
  url: string;
  enabled: boolean;
  settings: Record<string, unknown>;
}

export interface SourceRow {
  id: string;
  pageId: PageId;
  kind: SourceSpec['kind'];
  url: string;
  settings: Record<string, unknown>;
  enabled: boolean;
  etag: string | null;
  lastModified: string | null;
  lastFetchedAt: Date | null;
  lastStatus: string | null;
  lastError: string | null;
}

/**
 * Makes the page's sources match `specs`. A source that is no longer listed is disabled, not
 * deleted: articles reference it. `disabled` counts the rows this call switched off.
 */
export async function syncSources(
  db: Db,
  pageId: PageId,
  specs: SourceSpec[],
): Promise<{ added: number; updated: number; disabled: number }> {
  const byUrl = new Map(specs.map((spec) => [spec.url, spec]));

  return db.transaction().execute(async (trx) => {
    const existing = await selectForPage(trx, 'sources', pageId)
      .select(['url', 'enabled'])
      .execute();
    const known = new Set(existing.map((row) => row.url));

    for (const spec of byUrl.values()) {
      const fields = {
        kind: spec.kind,
        enabled: spec.enabled,
        settings: JSON.stringify(spec.settings),
      };
      await trx
        .insertInto('sources')
        .values({ page_id: pageId, url: spec.url, ...fields })
        .onConflict((oc) => oc.columns(['page_id', 'url']).doUpdateSet(fields))
        .execute();
    }

    const dropped = existing.filter((row) => row.enabled && !byUrl.has(row.url));
    if (dropped.length > 0) {
      await trx
        .updateTable('sources')
        .set({ enabled: false })
        .where('page_id', '=', pageId)
        .where(
          'url',
          'in',
          dropped.map((row) => row.url),
        )
        .execute();
    }

    const added = [...byUrl.keys()].filter((url) => !known.has(url)).length;
    return { added, updated: byUrl.size - added, disabled: dropped.length };
  });
}

export async function listSources(
  db: Db,
  pageId: PageId,
  opts: { enabledOnly?: boolean } = {},
): Promise<SourceRow[]> {
  let query = selectForPage(db, 'sources', pageId).selectAll().orderBy('id');
  if (opts.enabledOnly) query = query.where('enabled', '=', true);

  const rows = await query.execute();
  return rows.map((row) => ({
    id: row.id,
    pageId,
    kind: row.kind,
    url: row.url,
    settings: row.settings as Record<string, unknown>,
    enabled: row.enabled,
    etag: row.etag,
    lastModified: row.last_modified,
    lastFetchedAt: row.last_fetched_at,
    lastStatus: row.last_status,
    lastError: row.last_error,
  }));
}

/** The stored etag and last-modified change only on `ok`: other outcomes carry no new content. */
export async function recordFetch(
  db: Db,
  pageId: PageId,
  sourceId: string,
  s: {
    status: string;
    etag?: string | null;
    lastModified?: string | null;
    error?: string | null;
    at: Date;
  },
): Promise<void> {
  const validators =
    s.status === 'ok' ? { etag: s.etag ?? null, last_modified: s.lastModified ?? null } : {};

  await db
    .updateTable('sources')
    .set({
      ...validators,
      last_fetched_at: s.at,
      last_status: s.status,
      last_error: s.error ?? null,
    })
    .where('page_id', '=', pageId)
    .where('id', '=', sourceId)
    .execute();
}
