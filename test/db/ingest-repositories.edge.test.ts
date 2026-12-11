import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asPageId } from '../../src/core/ids.js';
import { createDb, type Db } from '../../src/db/connection.js';
import { MIGRATIONS_DIR } from '../../src/db/migrate.js';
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
const AT = new Date('2024-03-01T10:00:00Z');

const feed: SourceSpec = {
  kind: 'rss',
  url: 'https://example.com/feed',
  enabled: true,
  settings: {},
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
  language: null,
  body: `Body ${urlHash}`,
  fingerprint: null,
  origin: 'run',
  ...extra,
});

const triage: TriageRecord = {
  relevance: 5,
  timeliness: 'evergreen',
  sensitivity: [],
  summary: 'Tóm tắt "có dấu"',
  reason: 'reason',
  model: 'model',
  promptVersion: 'v1',
};

describe('ingestion repositories without a database', () => {
  it('answers an empty hash list without a query', async () => {
    // Any use of this object would throw.
    expect(await seenUrlHashes({} as Db, alpha, [])).toEqual(new Set());
  });
});

describe.skipIf(!hasTestDb())('ingestion repositories, edge cases', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  const add = async (a: NewArticle): Promise<string> => {
    const result = await insertArticle(testDb.db, alpha, a);
    return result.inserted ? result.id : result.existingId;
  };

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

  it('re-enables a source listed again, keeping its id and fetch state', async () => {
    await syncSources(testDb.db, alpha, [feed]);
    const [before] = await listSources(testDb.db, alpha);
    await recordFetch(testDb.db, alpha, before!.id, {
      status: 'ok',
      etag: '"v1"',
      lastModified: 'yesterday',
      at: AT,
    });

    expect(await syncSources(testDb.db, alpha, [])).toEqual({ added: 0, updated: 0, disabled: 1 });
    expect(await syncSources(testDb.db, alpha, [])).toEqual({ added: 0, updated: 0, disabled: 0 });
    await syncSources(testDb.db, alpha, [feed]);

    expect(await listSources(testDb.db, alpha, { enabledOnly: true })).toMatchObject([
      { id: before!.id, etag: '"v1"', lastModified: 'yesterday', lastFetchedAt: AT },
    ]);
  });

  it('applies nothing when one spec of a sync is rejected', async () => {
    await syncSources(testDb.db, alpha, [feed]);
    const good: SourceSpec = { ...feed, url: 'https://example.com/new' };
    const bad = { ...feed, url: 'https://example.com/bad', kind: 'ftp' as SourceSpec['kind'] };

    await expect(syncSources(testDb.db, alpha, [good, bad])).rejects.toMatchObject({
      code: '23514',
    });

    expect(await listSources(testDb.db, alpha)).toMatchObject([{ url: feed.url, enabled: true }]);
  });

  it('records a failed fetch and clears the error on the next ok one', async () => {
    await syncSources(testDb.db, alpha, [feed]);
    const [source] = await listSources(testDb.db, alpha);
    const id = source!.id;
    await recordFetch(testDb.db, alpha, id, { status: 'ok', etag: '"v1"', at: AT });

    await recordFetch(testDb.db, alpha, id, {
      status: 'error',
      etag: '"ignored"',
      lastModified: 'ignored',
      error: 'http 500',
      at: AT,
    });
    expect((await listSources(testDb.db, alpha))[0]).toMatchObject({
      etag: '"v1"',
      lastModified: null,
      lastStatus: 'error',
      lastError: 'http 500',
    });

    await recordFetch(testDb.db, alpha, id, { status: 'ok', at: AT });
    expect((await listSources(testDb.db, alpha))[0]).toMatchObject({
      etag: null,
      lastStatus: 'ok',
      lastError: null,
    });
  });

  it('stores every field of an article and leaves it untouched on a repeat', async () => {
    await syncSources(testDb.db, alpha, [feed]);
    const [source] = await listSources(testDb.db, alpha);
    const id = await add(
      article('h1', {
        sourceId: source!.id,
        canonicalUrl: 'https://example.com/canonical',
        author: 'An',
        publishedAt: AT,
        dateUnknown: false,
        language: 'vi',
        fingerprint: '00ff',
        origin: 'backfill',
      }),
    );
    expect(await add(article('h1', { title: 'Other', body: 'Other' }))).toBe(id);

    expect(await stored(id)).toMatchObject({
      page_id: alpha,
      source_id: source!.id,
      url: 'https://example.com/h1',
      canonical_url: 'https://example.com/canonical',
      url_hash: 'h1',
      title: 'Title h1',
      author: 'An',
      published_at: AT,
      date_unknown: false,
      language: 'vi',
      body: 'Body h1',
      fingerprint: '00ff',
      origin: 'backfill',
      triage_status: 'pending',
      triaged_at: null,
      relevance: null,
      timeliness: null,
    });
    expect((await listPendingTriage(testDb.db, alpha, 10))[0]).toMatchObject({
      publishedAt: AT,
      dateUnknown: false,
    });
  });

  it('inserts once when the same article is written concurrently', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => insertArticle(testDb.db, alpha, article('h1'))),
    );

    expect(results.filter((result) => result.inserted)).toHaveLength(1);
    expect(
      new Set(results.map((result) => (result.inserted ? result.id : result.existingId))).size,
    ).toBe(1);
    expect(await countArticles(testDb.db, alpha)).toBe(1);
  });

  it('counts zero articles and includes a fingerprint fetched exactly at `since`', async () => {
    expect(await countArticles(testDb.db, alpha)).toBe(0);
    const id = await add(article('h1', { fingerprint: 'f1' }));
    await testDb.db
      .updateTable('articles')
      .set({ fetched_at: AT } as never)
      .where('id', '=', id)
      .execute();

    expect(await recentFingerprints(testDb.db, alpha, AT)).toHaveLength(1);
    expect(await recentFingerprints(testDb.db, alpha, new Date(AT.getTime() + 1))).toEqual([]);
  });

  it('accepts the relevance bounds and stores non-ASCII triage text', async () => {
    const low = await add(article('h1'));
    const high = await add(article('h2'));

    await saveTriage(testDb.db, alpha, low, { ...triage, relevance: 0 });
    await saveTriage(testDb.db, alpha, high, { ...triage, relevance: 10 });

    expect(await stored(low)).toMatchObject({ relevance: 0, triage: { summary: triage.summary } });
    expect(await stored(high)).toMatchObject({ relevance: 10, triage: { sensitivity: [] } });
    await expect(
      saveTriage(testDb.db, alpha, low, { ...triage, relevance: -1 }),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('throws for an article id that does not exist', async () => {
    const message = `article 999999 not found for page ${alpha}`;

    await expect(saveTriage(testDb.db, alpha, '999999', triage)).rejects.toThrow(message);
    await expect(markTriageFailed(testDb.db, alpha, '999999', 'x')).rejects.toThrow(message);
  });

  it('keeps the article id of a seen URL and lets each page record the same hash', async () => {
    const id = await add(article('h1'));
    const entry = { urlHash: 'h1', url: 'https://example.com/h1' };
    await markSeen(testDb.db, alpha, { ...entry, outcome: 'inserted', articleId: id });
    await markSeen(testDb.db, beta, { ...entry, outcome: 'skipped', reason: null });

    const rows = await testDb.db
      .selectFrom('ingest_seen')
      .select(['page_id', 'outcome', 'article_id', 'reason'])
      .orderBy('page_id')
      .execute();
    expect(rows).toEqual([
      { page_id: alpha, outcome: 'inserted', article_id: id, reason: null },
      { page_id: beta, outcome: 'skipped', article_id: null, reason: null },
    ]);
  });
});

describe.skipIf(!hasTestDb())('0002_ingest on a database that already holds rows', () => {
  const schema = `t_${randomBytes(4).toString('hex')}`;
  let db: Db;

  const run = async (name: string) =>
    sql.raw(await readFile(join(MIGRATIONS_DIR, `${name}.sql`), 'utf8')).execute(db);

  beforeAll(async () => {
    db = createDb(process.env.TEST_DATABASE_URL!, { searchPath: schema, max: 1 });
    await db.schema.createSchema(schema).execute();
  });

  afterAll(async () => {
    await db.schema.dropSchema(schema).ifExists().cascade().execute();
    await db.destroy();
  });

  it('gives the existing rows the defaults', async () => {
    await run('0001_init');
    await sql`insert into pages (id, name, niche) values ('alpha-news', 'a', 'news')`.execute(db);
    await sql`insert into sources (page_id, kind, url) values ('alpha-news', 'rss', 'u')`.execute(
      db,
    );
    await sql`insert into articles (page_id, url, canonical_url, url_hash, title, body)
      values ('alpha-news', 'u', 'u', 'h', 't', 'b')`.execute(db);

    await run('0002_ingest');

    const articles = await db.selectFrom('articles').selectAll().execute();
    expect(articles).toMatchObject([
      { origin: 'run', triage_status: 'pending', relevance: null, timeliness: null },
    ]);
    const sources = await db.selectFrom('sources').selectAll().execute();
    expect(sources).toMatchObject([{ etag: null, last_fetched_at: null, last_status: null }]);
  });
});
