import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import {
  countArticles,
  insertArticle,
  listPendingTriage,
  markTriageFailed,
  type NewArticle,
  recentFingerprints,
  saveTriage,
  type TriageRecord,
} from '../../src/db/repositories/articles.js';
import { markSeen, seenUrlHashes } from '../../src/db/repositories/ingest-seen.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import {
  listSources,
  recordFetch,
  type SourceSpec,
  syncSources,
} from '../../src/db/repositories/sources.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const LONG_AGO = new Date('2020-01-01T00:00:00Z');
const SINCE = new Date('2021-01-01T00:00:00Z');

const feed: SourceSpec = {
  kind: 'rss',
  url: 'https://example.com/feed',
  enabled: true,
  settings: {},
};
const listing: SourceSpec = {
  kind: 'html',
  url: 'https://example.com/list',
  enabled: true,
  settings: { maxItems: 5 },
};

const article = (urlHash: string, extra: Partial<NewArticle> = {}): NewArticle => ({
  sourceId: null,
  url: `https://example.com/${urlHash}`,
  canonicalUrl: `https://example.com/${urlHash}`,
  urlHash,
  title: `Title ${urlHash}`,
  author: null,
  publishedAt: null,
  dateUnknown: true,
  language: 'vi',
  body: `Body ${urlHash}`,
  fingerprint: null,
  origin: 'run',
  ...extra,
});

const triage: TriageRecord = {
  relevance: 7,
  timeliness: 'timely',
  sensitivity: ['politics'],
  summary: 'summary',
  reason: 'reason',
  model: 'model',
  promptVersion: 'v1',
};

describe.skipIf(!hasTestDb())('ingestion repositories', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  const add = async (pageId: PageId, a: NewArticle): Promise<string> => {
    const result = await insertArticle(testDb.db, pageId, a);
    return result.inserted ? result.id : result.existingId;
  };

  const backdate = (id: string, fetchedAt: Date) =>
    // `fetched_at` is insert-only in the types.
    testDb.db
      .updateTable('articles')
      .set({ fetched_at: fetchedAt } as never)
      .where('id', '=', id)
      .execute();

  const stored = (id: string) =>
    testDb.db.selectFrom('articles').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  beforeEach(async () => {
    for (const table of ['ingest_seen', 'articles', 'sources'] as const) {
      await testDb.db.deleteFrom(table).execute();
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('syncs sources, disabling the ones that are no longer listed', async () => {
    expect(await syncSources(testDb.db, alpha, [feed, listing])).toEqual({
      added: 2,
      updated: 0,
      disabled: 0,
    });
    const changed: SourceSpec = { ...listing, settings: { maxItems: 9 } };
    expect(await syncSources(testDb.db, alpha, [changed])).toEqual({
      added: 0,
      updated: 1,
      disabled: 1,
    });

    expect(await listSources(testDb.db, alpha)).toMatchObject([
      { pageId: alpha, url: feed.url, enabled: false },
      { pageId: alpha, url: listing.url, enabled: true, settings: { maxItems: 9 } },
    ]);
    expect(await listSources(testDb.db, alpha, { enabledOnly: true })).toMatchObject([
      { url: listing.url },
    ]);
    expect(await listSources(testDb.db, beta)).toEqual([]);
  });

  it('disables every source of one page only when the list is empty', async () => {
    await syncSources(testDb.db, alpha, [feed]);
    await syncSources(testDb.db, beta, [feed]);

    expect(await syncSources(testDb.db, alpha, [])).toMatchObject({ disabled: 1 });

    expect(await listSources(testDb.db, alpha, { enabledOnly: true })).toEqual([]);
    expect(await listSources(testDb.db, beta, { enabledOnly: true })).toHaveLength(1);
  });

  it('keeps etag and last-modified unless the fetch was ok', async () => {
    await syncSources(testDb.db, alpha, [feed]);
    const [source] = await listSources(testDb.db, alpha);
    const id = source!.id;

    await recordFetch(testDb.db, alpha, id, {
      status: 'ok',
      etag: '"v1"',
      lastModified: 'Mon, 01 Jan 2024 00:00:00 GMT',
      at: LONG_AGO,
    });
    await recordFetch(testDb.db, alpha, id, { status: 'not-modified', at: SINCE });
    // Another page cannot write to this source.
    await recordFetch(testDb.db, beta, id, { status: 'error', error: 'x', at: new Date() });

    expect((await listSources(testDb.db, alpha))[0]).toMatchObject({
      etag: '"v1"',
      lastModified: 'Mon, 01 Jan 2024 00:00:00 GMT',
      lastFetchedAt: SINCE,
      lastStatus: 'not-modified',
      lastError: null,
    });
  });

  it('inserts an article once per page', async () => {
    const first = await insertArticle(testDb.db, alpha, article('h1'));
    expect(first.inserted).toBe(true);
    const id = first.inserted ? first.id : '';

    expect(await insertArticle(testDb.db, alpha, article('h1'))).toEqual({
      inserted: false,
      existingId: id,
    });
    expect(await insertArticle(testDb.db, beta, article('h1'))).toMatchObject({ inserted: true });
    await add(alpha, article('h2', { origin: 'backfill' }));

    expect(await countArticles(testDb.db, alpha)).toBe(2);
    expect(await countArticles(testDb.db, alpha, { origin: 'backfill' })).toBe(1);
    expect(await countArticles(testDb.db, beta)).toBe(1);
  });

  it('returns the recent fingerprints of one page', async () => {
    const recent = await add(alpha, article('h1', { fingerprint: 'f1' }));
    const old = await add(alpha, article('h2', { fingerprint: 'f2' }));
    await add(alpha, article('h3'));
    await add(beta, article('h4', { fingerprint: 'f4' }));
    await backdate(old, LONG_AGO);

    expect(await recentFingerprints(testDb.db, alpha, SINCE)).toEqual([
      { id: recent, fingerprint: 'f1' },
    ]);
  });

  it('lists pending articles oldest first and stores the triage result', async () => {
    const newer = await add(alpha, article('h1'));
    const older = await add(alpha, article('h2'));
    await add(beta, article('h3'));
    await backdate(older, LONG_AGO);

    const pending = await listPendingTriage(testDb.db, alpha, 10);
    expect(pending.map((row) => row.id)).toEqual([older, newer]);
    expect(pending[0]).toEqual({
      id: older,
      url: 'https://example.com/h2',
      title: 'Title h2',
      publishedAt: null,
      dateUnknown: true,
      body: 'Body h2',
    });
    expect(await listPendingTriage(testDb.db, alpha, 1)).toHaveLength(1);

    await saveTriage(testDb.db, alpha, older, triage);
    await markTriageFailed(testDb.db, alpha, newer, 'refused');

    expect(await listPendingTriage(testDb.db, alpha, 10)).toEqual([]);
    const done = await stored(older);
    expect(done).toMatchObject({
      triage_status: 'done',
      relevance: 7,
      timeliness: 'timely',
      triage,
    });
    expect(done.triaged_at).toBeInstanceOf(Date);
    expect(await stored(newer)).toMatchObject({
      triage_status: 'failed',
      triage: { error: 'refused' },
    });
  });

  it('refuses to triage the article of another page', async () => {
    const id = await add(alpha, article('h1'));
    const message = `article ${id} not found for page ${beta}`;

    await expect(saveTriage(testDb.db, beta, id, triage)).rejects.toThrow(message);
    await expect(markTriageFailed(testDb.db, beta, id, 'x')).rejects.toThrow(message);
    expect(await stored(id)).toMatchObject({ triage_status: 'pending', triage: null });
  });

  it('rejects a relevance outside 0..10', async () => {
    const id = await add(alpha, article('h1'));

    await expect(
      saveTriage(testDb.db, alpha, id, { ...triage, relevance: 11 }),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('remembers handled URLs per page, keeping the first record', async () => {
    const entry = { urlHash: 'h1', url: 'https://example.com/h1' };
    await markSeen(testDb.db, alpha, { ...entry, outcome: 'skipped', reason: 'too-short' });
    await markSeen(testDb.db, alpha, { ...entry, outcome: 'duplicate' });

    expect(await seenUrlHashes(testDb.db, alpha, ['h1', 'h2'])).toEqual(new Set(['h1']));
    expect(await seenUrlHashes(testDb.db, beta, ['h1'])).toEqual(new Set());
    expect(await seenUrlHashes(testDb.db, alpha, [])).toEqual(new Set());
    const rows = await testDb.db.selectFrom('ingest_seen').selectAll().execute();
    expect(rows).toMatchObject([{ outcome: 'skipped', reason: 'too-short', article_id: null }]);
  });
});
