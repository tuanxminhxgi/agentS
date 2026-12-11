import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { IngestConfigSchema, type IngestConfig } from '../../src/core/config/app-schema.js';
import {
  collectCandidates,
  type CollectSource,
  type CollectWindow,
} from '../../src/ingest/sources/collect.js';
import type { FetchOutcome, PageFetcher } from '../../src/ingest/types.js';

const HOST = 'https://news.example.test';
const config = IngestConfigSchema.parse(undefined);
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/ingest/${name}`, import.meta.url), 'utf8');

const ok = (url: string, text: string): FetchOutcome => ({
  status: 'ok',
  url,
  finalUrl: url,
  httpStatus: 200,
  contentType: null,
  text,
  etag: '"new"',
  lastModified: 'Mon, 09 Dec 2024 00:00:00 GMT',
});

const notFound = (url: string): FetchOutcome => ({
  status: 'error',
  url,
  reason: 'http',
  httpStatus: 404,
});

/** Serves a string as a 200 body, an outcome as it is, and anything unknown as a 404. */
function stub(pages: Record<string, string | FetchOutcome>) {
  const calls: { url: string; opts: Parameters<PageFetcher['fetchText']>[1] }[] = [];
  const fetcher: PageFetcher = {
    fetchText: (url, opts) => {
      calls.push({ url, opts });
      const page = pages[url];
      if (page === undefined) return Promise.resolve(notFound(url));
      return Promise.resolve(typeof page === 'string' ? ok(url, page) : page);
    },
  };
  return { fetcher, calls, urls: () => calls.map((call) => call.url) };
}

async function collect(
  fetcher: PageFetcher,
  source: CollectSource,
  window: CollectWindow,
  overrides: Partial<IngestConfig> = {},
) {
  const result = await collectCandidates(
    { fetcher, config: { ...config, ...overrides }, timeZone: 'Asia/Ho_Chi_Minh' },
    source,
    window,
  );
  if ('skipped' in result) throw new Error('unexpected skip');
  return result;
}

const run: CollectWindow = { mode: 'run', now: new Date('2024-12-10T00:00:00Z') };
const backfill = (from: string, to: string): CollectWindow => ({
  mode: 'backfill',
  from: new Date(`${from}T00:00:00+07:00`),
  to: new Date(`${to}T23:59:59+07:00`),
});
const paths = (candidates: { url: string }[]) =>
  candidates.map((link) => link.url.replace(HOST, ''));

const rssItem = (path: string, date?: string) =>
  `<item><link>${path}</link>${date ? `<pubDate>${date}</pubDate>` : ''}</item>`;
const rss = (...items: string[]) => `<rss><channel>${items.join('')}</channel></rss>`;
const urlset = (...entries: [path: string, lastmod?: string][]) =>
  `<urlset>${entries
    .map(
      ([path, lastmod]) =>
        `<url><loc>${HOST}${path}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`,
    )
    .join('')}</urlset>`;

describe('collectCandidates in run mode', () => {
  const source: CollectSource = { kind: 'rss', url: `${HOST}/rss` };
  const feed = rss(
    rssItem('/undated'),
    rssItem('/yesterday', '2024-12-09T08:00:00+07:00'),
    rssItem('/old', '2024-12-01T08:00:00+07:00'),
    rssItem('/today', '2024-12-10T06:00:00+07:00'),
  );

  it('drops old items, keeps undated ones, newest first', async () => {
    const result = await collect(stub({ [source.url]: feed }).fetcher, source, run);
    expect(paths(result.candidates)).toEqual(['/today', '/yesterday', '/undated']);
    expect(result.fetch).toEqual({
      status: 'ok',
      etag: '"new"',
      lastModified: 'Mon, 09 Dec 2024 00:00:00 GMT',
    });
  });

  it('limits to the configured count, or the source override', async () => {
    const { fetcher } = stub({ [source.url]: feed });
    const byConfig = await collect(fetcher, source, run, { maxItemsPerSource: 2 });
    expect(paths(byConfig.candidates)).toEqual(['/today', '/yesterday']);
    const bySource = await collect(fetcher, { ...source, maxItems: 1 }, run);
    expect(paths(bySource.candidates)).toEqual(['/today']);
  });

  it('sends the validators and keeps them when the source is not modified', async () => {
    const server = stub({ [source.url]: { status: 'not-modified', url: source.url } });
    const result = await collect(
      server.fetcher,
      { ...source, etag: '"a"', lastModified: 'then' },
      run,
    );
    expect(server.calls[0]?.opts).toEqual({ etag: '"a"', lastModified: 'then', accept: 'xml' });
    expect(result).toEqual({
      fetch: { status: 'not-modified', etag: '"a"', lastModified: 'then' },
      candidates: [],
    });
  });

  it.each<FetchOutcome>([
    { status: 'blocked', url: source.url, reason: 'robots' },
    { status: 'error', url: source.url, reason: 'timeout', httpStatus: null },
  ])('returns a $status source as its status', async (outcome) => {
    const result = await collect(stub({ [source.url]: outcome }).fetcher, source, run);
    expect(result.fetch).toMatchObject({ status: outcome.status });
    expect(result.fetch.reason).toBeDefined();
    expect(result.candidates).toEqual([]);
  });

  it('reports an unreadable source without keeping its validators', async () => {
    const result = await collect(stub({ [source.url]: '<html></html>' }).fetcher, source, run);
    expect(result.parseError).toBe('not an RSS or Atom feed');
    expect(result.fetch).toEqual({ status: 'ok', etag: null, lastModified: null });
    expect(result.candidates).toEqual([]);
  });

  it('reads an html listing', async () => {
    const server = stub({ [`${HOST}/xa-hoi`]: fixture('listings/listing.html') });
    const result = await collect(
      server.fetcher,
      { kind: 'html', url: `${HOST}/xa-hoi`, selectors: { item: 'li.story', link: 'a.link' } },
      run,
    );
    expect(result.candidates).toHaveLength(2);
    expect(server.calls[0]?.opts).toMatchObject({ accept: 'html' });
  });

  it('follows a sitemap index into the children that can hold recent entries', async () => {
    const server = stub({
      [`${HOST}/sitemap.xml`]: fixture('sitemaps/index.xml'),
      [`${HOST}/sitemap-2024-12.xml`]: fixture('sitemaps/urlset.xml'),
    });
    const result = await collect(
      server.fetcher,
      { kind: 'sitemap', url: `${HOST}/sitemap.xml` },
      run,
    );
    expect(server.urls()).toEqual([`${HOST}/sitemap.xml`, `${HOST}/sitemap-2024-12.xml`]);
    expect(paths(result.candidates)).toEqual(['/a/moi-nhat.html', '/a/khong-ngay.html']);
    expect(result.fetch).toEqual({ status: 'ok', etag: null, lastModified: null });
  });

  it('does not follow an index inside an index', async () => {
    const index = (url: string) => `<sitemapindex><sitemap><loc>${url}</loc></sitemap></sitemapindex>`;
    const server = stub({
      [`${HOST}/sitemap.xml`]: index(`${HOST}/inner.xml`),
      [`${HOST}/inner.xml`]: index(`${HOST}/deeper.xml`),
    });
    await collect(server.fetcher, { kind: 'sitemap', url: `${HOST}/sitemap.xml` }, run);
    expect(server.urls()).toEqual([`${HOST}/sitemap.xml`, `${HOST}/inner.xml`]);
  });

  it('reports the failure when no child sitemap can be read', async () => {
    const server = stub({ [`${HOST}/sitemap.xml`]: fixture('sitemaps/index.xml') });
    const result = await collect(
      server.fetcher,
      { kind: 'sitemap', url: `${HOST}/sitemap.xml` },
      run,
    );
    expect(result.fetch).toMatchObject({ status: 'error', reason: 'http' });
  });
});

describe('collectCandidates in backfill mode', () => {
  it.each<CollectSource>([
    { kind: 'rss', url: `${HOST}/rss` },
    { kind: 'html', url: `${HOST}/list`, selectors: { item: 'li', link: 'a' } },
  ])('skips a $kind source without fetching', async (source) => {
    const server = stub({});
    const result = await collectCandidates(
      { fetcher: server.fetcher, config, timeZone: 'Asia/Ho_Chi_Minh' },
      source,
      backfill('2024-12-01', '2024-12-02'),
    );
    expect(result).toEqual({ skipped: 'not-used-in-backfill' });
    expect(server.calls).toEqual([]);
  });

  const sitemap: CollectSource = {
    kind: 'sitemap',
    url: `${HOST}/sitemap.xml`,
    etag: '"a"',
    maxItems: 1,
  };
  const entries = urlset(
    ['/before', '2024-02-28'],
    ['/inside', '2024-03-10'],
    ['/undated'],
    ['/after', '2024-04-02'],
  );

  it('keeps sitemap entries of the range and undated ones, without validators', async () => {
    const server = stub({ [sitemap.url]: entries });
    const result = await collect(server.fetcher, sitemap, backfill('2024-03-01', '2024-03-31'));
    expect(paths(result.candidates)).toEqual(['/inside', '/undated']);
    expect(server.calls[0]?.opts).toEqual({ accept: 'xml' });
    expect(result.fetch).toEqual({ status: 'ok', etag: '"a"', lastModified: null });
  });

  it('caps the candidates at backfill.maxArticles', async () => {
    const result = await collect(
      stub({ [sitemap.url]: entries }).fetcher,
      sitemap,
      backfill('2024-03-01', '2024-03-31'),
      { backfill: { ...config.backfill, maxArticles: 1 } },
    );
    expect(paths(result.candidates)).toEqual(['/inside']);
  });

  it('follows only the child sitemaps of the range', async () => {
    const server = stub({
      [sitemap.url]: fixture('sitemaps/index.xml'),
      [`${HOST}/sitemap-2024-03.xml`]: entries,
    });
    const result = await collect(server.fetcher, sitemap, backfill('2024-03-01', '2024-03-31'));
    expect(server.urls()).toEqual([sitemap.url, `${HOST}/sitemap-2024-03.xml`]);
    expect(paths(result.candidates)).toEqual(['/inside', '/undated']);
  });

  const selectors = { item: 'li.story', link: 'a.link', date: '.date' };
  const html = (archiveUrl: string): CollectSource => ({
    kind: 'html',
    url: `${HOST}/list`,
    selectors,
    archiveUrl,
  });

  it('fetches one listing per day of the range', async () => {
    const server = stub({
      [`${HOST}/2024/12/01`]: fixture('listings/archive-day-1.html'),
      [`${HOST}/2024/12/02`]: fixture('listings/archive-day-2.html'),
    });
    const result = await collect(
      server.fetcher,
      html(`${HOST}/{yyyy}/{mm}/{dd}`),
      backfill('2024-12-01', '2024-12-02'),
    );
    expect(server.urls()).toEqual([`${HOST}/2024/12/01`, `${HOST}/2024/12/02`]);
    expect(paths(result.candidates)).toEqual([
      '/luu-tru/bai-ba.html',
      '/luu-tru/bai-mot.html',
      '/luu-tru/bai-hai.html',
    ]);
    expect(result.fetch.status).toBe('ok');
  });

  it('caps the listing pages', async () => {
    const server = stub({});
    const result = await collect(
      server.fetcher,
      html(`${HOST}/{yyyy}/{mm}/{dd}`),
      backfill('2024-01-01', '2024-12-01'),
      { backfill: { ...config.backfill, maxListingPages: 3 } },
    );
    expect(server.urls()).toHaveLength(3);
    expect(result.fetch).toMatchObject({ status: 'error', reason: 'http' });
  });

  it('iterates {page} until a page has no new link', async () => {
    const server = stub({
      [`${HOST}/list?page=1`]: fixture('listings/archive-day-1.html'),
      [`${HOST}/list?page=2`]: fixture('listings/archive-day-2.html'),
      [`${HOST}/list?page=3`]: fixture('listings/archive-day-2.html'),
      [`${HOST}/list?page=4`]: fixture('listings/archive-day-1.html'),
    });
    const result = await collect(
      server.fetcher,
      html(`${HOST}/list?page={page}`),
      backfill('2024-12-01', '2024-12-02'),
    );
    expect(server.calls).toHaveLength(3);
    expect(result.candidates).toHaveLength(3);
  });

  it('stops {page} at the page cap', async () => {
    const server = stub({
      [`${HOST}/list?page=1`]: fixture('listings/archive-day-1.html'),
      [`${HOST}/list?page=2`]: fixture('listings/archive-day-2.html'),
    });
    await collect(
      server.fetcher,
      html(`${HOST}/list?page={page}`),
      backfill('2024-12-01', '2024-12-02'),
      { backfill: { ...config.backfill, maxListingPages: 1 } },
    );
    expect(server.calls).toHaveLength(1);
  });
});
