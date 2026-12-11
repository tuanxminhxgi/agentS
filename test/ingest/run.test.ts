import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { countArticles, listPendingTriage } from '../../src/db/repositories/articles.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { seenUrlHashes } from '../../src/db/repositories/ingest-seen.js';
import { listSources } from '../../src/db/repositories/sources.js';
import { createPoliteFetcher } from '../../src/ingest/fetch/polite-fetcher.js';
import { ingestPage, type IngestMode, type IngestReport } from '../../src/ingest/run.js';
import { urlHash } from '../../src/ingest/url.js';
import { LlmApiError } from '../../src/llm/errors.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import type { LlmGateway } from '../../src/llm/types.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import {
  createFakeClock,
  createFixtureFetch,
  type FixtureRoute,
} from '../helpers/fixture-fetch.js';

const SITE = fileURLToPath(new URL('../fixtures/ingest/site/', import.meta.url));
const HOST = 'https://tin-a.example';
const NOW = new Date('2024-12-10T05:00:00Z');
const app = AppConfigSchema.parse({});

const A = `${HOST}/doi-song/pho-di-bo-1.html`;
const A_SHARED = `${A}?utm_source=fb`;
const A_COPY = `${HOST}/tin-khac/pho-di-bo-sao-chep-3.html`;
const B = `${HOST}/giao-duc/gio-vao-lop-2.html`;
const C = `${HOST}/suc-khoe/giu-am-4.html`;
const D = `${HOST}/private/noi-bo-5.html`;
const FEED = `${HOST}/feed.xml`;
const SITEMAP = `${HOST}/sitemap.xml`;

const rssSource = { kind: 'rss', url: FEED } as const;
const sitemapSource = { kind: 'sitemap', url: SITEMAP } as const;

const page = (file: string, extra: FixtureRoute = {}): FixtureRoute => ({
  file,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  ...extra,
});
const xml = (file: string, extra: FixtureRoute = {}): FixtureRoute => ({
  file,
  headers: { 'content-type': 'application/xml' },
  ...extra,
});

const FEED_OK = xml('feed.xml', {
  headers: { 'content-type': 'application/xml', etag: '"feed-v1"' },
});

/** The fake site: every URL maps to one fixture file. Unknown URLs answer 404. */
function siteRoutes(): Record<string, FixtureRoute> {
  return {
    [`${HOST}/robots.txt`]: {
      file: 'robots.txt',
      headers: { 'content-type': 'text/plain' },
    },
    [FEED]: FEED_OK,
    [SITEMAP]: xml('sitemap.xml'),
    [`${HOST}/solo-feed.xml`]: xml('solo-feed.xml'),
    [A]: page('pho-di-bo-1.html'),
    [A_SHARED]: page('pho-di-bo-1.html'),
    [A_COPY]: page('pho-di-bo-sao-chep-3.html'),
    [B]: page('gio-vao-lop-2.html'),
    [C]: page('giu-am-4.html'),
    [D]: page('noi-bo-5.html'),
    [`${HOST}/lich-su/cau-cu-1.html`]: page('cau-cu-1.html'),
    [`${HOST}/lich-su/cho-dem-2.html`]: page('cho-dem-2.html'),
    [`${HOST}/lich-su/doi-ngay-3.html`]: page('doi-ngay-3.html'),
    [`${HOST}/lich-su/khong-ngay-5.html`]: page('khong-ngay-5.html'),
  };
}

// `pages.fb_page_id` is unique, so every profile gets a number of its own.
let nextFbId = 1000;

function profileOf(key: string, sources: object[] = [rssSource]) {
  return {
    ...PageProfileSchema.parse({
      facebookPageId: String((nextFbId += 1)),
      name: key,
      niche: 'Tin địa phương',
      persona: 'Người dẫn chuyện thân thiện',
      voiceRules: ['Ngắn gọn'],
      sources,
      postingWindows: [{ start: '08:00', end: '09:00' }],
      postsPerDay: 1,
      imageTemplates: ['mau-1'],
    }),
    key: asPageId(key),
  };
}

const triageReply = (relevance: number) => ({
  input: {
    relevance,
    timeliness: 'timely',
    sensitivity: [],
    summary: 'Tóm tắt ngắn.',
    reason: 'Sát chủ đề.',
  },
});

describe.skipIf(!hasTestDb())('ingestPage', () => {
  let db: Db;
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  const routes = siteRoutes();
  const clock = createFakeClock();
  const fetch = createFixtureFetch(routes, { root: SITE, clock });

  beforeAll(async () => {
    testDb = await withTestDb();
    db = testDb.db;
  });
  afterAll(async () => {
    await testDb.drop();
  });

  /** Runs one ingestion with a fresh fetcher; the fake clock is driven until it finishes. */
  async function ingest(
    profile: ReturnType<typeof profileOf>,
    mode: IngestMode = { mode: 'run' },
    extra: { llm?: LlmGateway | null; triage?: boolean; app?: typeof app } = {},
  ): Promise<{
    report: IngestReport;
    requested: string[];
    runId: ReturnType<typeof newRunId>;
  }> {
    const config = extra.app ?? app;
    const fetcher = createPoliteFetcher({
      config: config.ingest,
      fetch,
      sleep: clock.sleep,
      now: clock.now,
    });
    const runId = newRunId(NOW);
    const before = fetch.calls.length;
    let finished = false;
    const pending = ingestPage(
      {
        db,
        fetcher,
        llm: extra.llm ?? null,
        app: config,
        runId,
        now: () => NOW,
      },
      profile,
      mode,
      extra.triage === undefined ? {} : { triage: extra.triage },
    ).finally(() => {
      finished = true;
    });
    while (!finished) {
      await clock.advance(5_000);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const report = await pending;
    return {
      report,
      requested: fetch.calls.slice(before).map((call) => call.url),
      runId,
    };
  }

  const articlesOf = (pageId: PageId) =>
    db
      .selectFrom('articles')
      .select(['id', 'url', 'title', 'origin', 'fingerprint', 'date_unknown', 'published_at'])
      .where('page_id', '=', pageId)
      .orderBy('id')
      .execute();

  describe('run mode on one page', () => {
    const alpha = profileOf('alpha-news');

    it('stores new articles once and counts the rest', async () => {
      const { report, requested } = await ingest(alpha);

      expect(report).toMatchObject({
        pageId: 'alpha-news',
        mode: 'run',
        candidates: 6,
        alreadySeen: 0,
        blocked: 1,
        fetchErrors: 0,
        inserted: 3,
        duplicates: { url: 1, text: 1 },
        skipped: {},
        triage: null,
      });
      expect(report.sources).toEqual([{ url: FEED, kind: 'rss', status: 'ok', candidates: 6 }]);

      expect(requested).not.toContain(D);
      expect(requested).toContain(A);
      expect(requested).not.toContain(A_SHARED);

      const rows = await articlesOf(alpha.key);
      expect(rows).toHaveLength(3);
      expect(rows.map((row) => row.url).sort()).toEqual([A, B, C].sort());
      for (const row of rows) {
        expect(row.origin).toBe('run');
        expect(row.fingerprint).toMatch(/^[0-9a-f]{16}$/);
      }
      expect(rows.find((row) => row.url === C)).toMatchObject({
        date_unknown: true,
        published_at: null,
      });
      expect(rows.find((row) => row.url === A)).toMatchObject({
        date_unknown: false,
      });
      expect(rows.every((row) => row.url !== A_COPY)).toBe(true);

      const [source] = await listSources(db, alpha.key);
      expect(source).toMatchObject({
        etag: '"feed-v1"',
        lastStatus: 'ok',
        lastError: null,
      });
      expect(source?.lastFetchedAt).toEqual(NOW);
    });

    it('marks every handled url seen, so the blocked one stays open', async () => {
      const seen = await seenUrlHashes(db, alpha.key, [A, A_SHARED, A_COPY, B, C, D].map(urlHash));

      expect(seen).toEqual(new Set([A, A_COPY, B, C].map(urlHash)));
    });

    it('sends the stored etag and inserts nothing when the feed is not modified', async () => {
      routes[FEED] = { status: 304 };

      const { report, requested } = await ingest(alpha);

      const feedCall = fetch.calls.filter((call) => call.url === FEED).at(-1);
      expect(feedCall?.headers['if-none-match']).toBe('"feed-v1"');
      expect(report.inserted).toBe(0);
      expect(report.sources).toEqual([
        { url: FEED, kind: 'rss', status: 'not-modified', candidates: 0 },
      ]);
      expect(requested.filter((url) => url !== `${HOST}/robots.txt` && url !== FEED)).toEqual([]);
      const [source] = await listSources(db, alpha.key);
      expect(source?.etag).toBe('"feed-v1"');
    });

    it('requests no article again when the feed answers in full', async () => {
      routes[FEED] = FEED_OK;

      const { report, requested } = await ingest(alpha);

      expect(report).toMatchObject({
        inserted: 0,
        alreadySeen: 5,
        blocked: 1,
        candidates: 6,
      });
      expect(requested.filter((url) => url !== `${HOST}/robots.txt` && url !== FEED)).toEqual([]);
      expect(requested).not.toContain(D);
      expect(await countArticles(db, alpha.key)).toBe(3);
    });

    it('writes an ingest.run event holding the report', async () => {
      const { report, runId } = await ingest(alpha);

      const [event] = await listEvents(db, alpha.key, {
        type: 'ingest.run',
        limit: 1,
      });
      expect(event).toMatchObject({
        page_id: 'alpha-news',
        run_id: runId,
        stage: 'ingest',
      });
      expect(event?.payload).toEqual(JSON.parse(JSON.stringify(report)));
    });
  });

  describe('a failing article page', () => {
    it('is counted, not marked seen, and inserted once it works', async () => {
      const gamma = profileOf('gamma-news');
      routes[B] = { status: 500 };

      const first = await ingest(gamma);

      expect(first.report).toMatchObject({
        inserted: 2,
        fetchErrors: 1,
        blocked: 1,
      });
      expect((await seenUrlHashes(db, gamma.key, [urlHash(B)])).size).toBe(0);

      routes[B] = page('gio-vao-lop-2.html');
      const second = await ingest(gamma);

      expect(second.report).toMatchObject({ inserted: 1, fetchErrors: 0 });
      expect(second.requested.filter((url) => url === B)).toHaveLength(1);
      expect(second.requested).not.toContain(A);
      expect(second.requested).not.toContain(C);
      expect((await articlesOf(gamma.key)).map((row) => row.url)).toContain(B);
    });
  });

  describe('backfill', () => {
    const mode: IngestMode = {
      mode: 'backfill',
      from: new Date('2024-12-01T00:00:00+07:00'),
      to: new Date('2024-12-07T23:59:59+07:00'),
    };

    it('stores only articles dated inside the range and skips the others', async () => {
      const delta = profileOf('delta-news', [rssSource, sitemapSource]);

      const { report, requested } = await ingest(delta, mode);

      expect(report.mode).toBe('backfill');
      expect(report.sources).toEqual([
        {
          url: FEED,
          kind: 'rss',
          status: 'not-used-in-backfill',
          candidates: 0,
        },
        { url: SITEMAP, kind: 'sitemap', status: 'ok', candidates: 4 },
      ]);
      expect(report).toMatchObject({
        candidates: 4,
        inserted: 2,
        skipped: { 'out-of-range': 1, 'date-unknown': 1 },
      });
      expect(requested).not.toContain(FEED);
      expect(requested).not.toContain(`${HOST}/lich-su/bai-cu-4.html`);

      const rows = await articlesOf(delta.key);
      expect(rows.map((row) => row.url).sort()).toEqual([
        `${HOST}/lich-su/cau-cu-1.html`,
        `${HOST}/lich-su/cho-dem-2.html`,
      ]);
      for (const row of rows) {
        expect(row.origin).toBe('backfill');
        expect(row.date_unknown).toBe(false);
      }

      const undated = `${HOST}/lich-su/khong-ngay-5.html`;
      const movedDay = `${HOST}/lich-su/doi-ngay-3.html`;
      expect(await seenUrlHashes(db, delta.key, [undated, movedDay].map(urlHash))).toEqual(
        new Set([undated, movedDay].map(urlHash)),
      );

      const [event] = await listEvents(db, delta.key, {
        type: 'ingest.backfill',
        limit: 1,
      });
      expect(event?.stage).toBe('ingest');
    });

    it('does not fetch the skipped pages again', async () => {
      const delta = profileOf('delta-news', [rssSource, sitemapSource]);

      const { report, requested } = await ingest(delta, mode);

      expect(report).toMatchObject({
        inserted: 0,
        alreadySeen: 4,
        skipped: {},
      });
      expect(requested.filter((url) => url.includes('/lich-su/'))).toEqual([]);
    });

    it('leaves the validators of the run mode untouched', async () => {
      const [rss, sitemap] = await listSources(db, asPageId('delta-news'));

      expect(rss?.etag).toBeNull();
      expect(sitemap?.etag).toBeNull();
      expect(sitemap?.lastStatus).toBe('ok');
    });
  });

  describe('page isolation', () => {
    it('gives a second page with the same source its own rows', async () => {
      const alpha = asPageId('alpha-news');
      const beta = profileOf('beta-tech');

      const { report } = await ingest(beta);

      expect(report).toMatchObject({
        inserted: 3,
        alreadySeen: 0,
        duplicates: { url: 1, text: 1 },
      });
      const alphaIds = new Set((await articlesOf(alpha)).map((row) => row.id));
      const betaIds = (await articlesOf(beta.key)).map((row) => row.id);
      expect(betaIds).toHaveLength(3);
      expect(betaIds.some((id) => alphaIds.has(id))).toBe(false);

      const pending = await listPendingTriage(db, beta.key, 50);
      expect(pending.map((article) => article.id).sort()).toEqual([...betaIds].sort());
      expect(pending.some((article) => alphaIds.has(article.id))).toBe(false);
    });

    it("does not treat another page's article as a duplicate", async () => {
      const solo = profileOf('solo-news', [{ kind: 'rss', url: `${HOST}/solo-feed.xml` }]);

      const { report } = await ingest(solo);

      expect(report).toMatchObject({
        inserted: 1,
        duplicates: { url: 0, text: 0 },
      });
      expect(await countArticles(db, solo.key)).toBe(1);
    });
  });

  describe('triage', () => {
    it('triages the new articles with the scripted replies', async () => {
      const eta = profileOf('eta-news');
      const llm = new FakeLlmGateway();
      llm.reply('article_triage', triageReply(8));
      llm.reply('article_triage', { refusal: true });
      llm.reply('article_triage', triageReply(4));

      const { report } = await ingest(eta, { mode: 'run' }, { llm });

      expect(report.inserted).toBe(3);
      expect(report.triage).toEqual({ triaged: 2, failed: 1, deferred: 0 });
      expect(llm.requests.every((request) => request.context.pageId === 'eta-news')).toBe(true);
      expect(await listPendingTriage(db, eta.key, 10)).toEqual([]);
      const rows = await db
        .selectFrom('articles')
        .select(['triage_status', 'relevance'])
        .where('page_id', '=', eta.key)
        .orderBy('id')
        .execute();
      expect(rows.map((row) => row.triage_status)).toEqual(['done', 'failed', 'done']);
      expect(rows.map((row) => row.relevance)).toEqual([8, null, 4]);
    });

    it('leaves an article pending after a retryable api error', async () => {
      const theta = profileOf('theta-news');
      const llm = new FakeLlmGateway();
      llm.reply('article_triage', () => {
        throw new LlmApiError('overloaded', { retryable: true });
      });
      llm.reply('article_triage', triageReply(5));
      llm.reply('article_triage', triageReply(6));

      const { report } = await ingest(theta, { mode: 'run' }, { llm });

      expect(report.triage).toEqual({ triaged: 2, failed: 0, deferred: 1 });
      expect(await listPendingTriage(db, theta.key, 10)).toHaveLength(1);
    });

    it('triages nothing when asked not to, without a model, or when disabled', async () => {
      const llm = new FakeLlmGateway();

      const off = await ingest(profileOf('iota-news'), { mode: 'run' }, { llm, triage: false });
      const none = await ingest(profileOf('kappa-news'), { mode: 'run' }, { llm: null });

      expect(off.report.triage).toBeNull();
      expect(none.report.triage).toBeNull();
      expect(llm.requests).toEqual([]);
      expect(await listPendingTriage(db, asPageId('iota-news'), 10)).toHaveLength(3);

      const disabled = await ingest(
        profileOf('lambda-news'),
        { mode: 'run' },
        {
          llm,
          app: AppConfigSchema.parse({
            ingest: { triage: { enabled: false } },
          }),
        },
      );

      expect(disabled.report.triage).toBeNull();
      expect(llm.requests).toEqual([]);
    });

    it('makes at most triage.maxPerRun calls', async () => {
      const llm = new FakeLlmGateway();
      llm.reply('article_triage', triageReply(7));
      const profile = profileOf('mu-news');

      const { report } = await ingest(
        profile,
        { mode: 'run' },
        {
          llm,
          app: AppConfigSchema.parse({ ingest: { triage: { maxPerRun: 1 } } }),
        },
      );

      expect(report.triage).toEqual({ triaged: 1, failed: 0, deferred: 0 });
      expect(llm.requests).toHaveLength(1);
      expect(await listPendingTriage(db, profile.key, 10)).toHaveLength(2);
    });
  });
});
