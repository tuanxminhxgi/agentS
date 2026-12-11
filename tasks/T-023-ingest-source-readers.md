---
id: T-023
title: Add the source readers - RSS/Atom feeds, sitemaps and news sitemaps, HTML listings by CSS selector, archive mode
status: doing
deps: [T-020]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/ingest/dates.test.ts test/ingest/sources.test.ts test/ingest/collect.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T01:22:55.110Z
complexity: M
tier: standard
domains: []
touches:
  - src/ingest/dates.ts
  - src/ingest/sources/feed.ts
  - src/ingest/sources/sitemap.ts
  - src/ingest/sources/html-listing.ts
  - src/ingest/sources/collect.ts
  - test/ingest/dates.test.ts
  - test/ingest/sources.test.ts
  - test/ingest/collect.test.ts
  - test/fixtures/ingest/feeds/**
  - test/fixtures/ingest/sitemaps/**
  - test/fixtures/ingest/listings/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-023 · Add the source readers - RSS/Atom feeds, sitemaps and news sitemaps, HTML listings by CSS selector, archive mode

Area: news-ingestion
Depends on: T-020
File: `src/ingest/sources/collect.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
Each page's profile lists its own sources of three kinds. For both fresh news (run mode) and a date range of old
news (backfill mode), ingestion needs one function that turns a source into a bounded list of candidate article
links with titles and dates where the source gives them.

## Orchestration analysis
1. End goal: pure parsers for the three source kinds, a loose date parser for Vietnamese sites, and
   `collectCandidates` that fetches through a `PageFetcher`, follows sitemap indexes and archive listing pages, and
   applies the mode's date window and item limit.
2. Subtasks: (a) `dates.ts`; (b) `feed.ts` (RSS 2.0 + Atom); (c) `sitemap.ts` (urlset, sitemap index, news
   sitemap); (d) `html-listing.ts` (jsdom + CSS selectors); (e) `collect.ts`; (f) fixtures + tests.
3. Dependencies between subtasks: (a) first (all parsers use it); (b), (c), (d) independent; (e) last.
4. What can run independently or in parallel: in parallel with T-021, T-022, T-026, T-027. T-025 depends on it only
   for `src/ingest/dates.ts`.
5. Expertise and tools: RSS 2.0 / Atom 1.0, sitemaps.org protocol + Google News sitemap extension,
   `fast-xml-parser`, jsdom `querySelectorAll`, `Intl` time-zone offsets, vitest.
6. Validation: pure tests on hand-written fixtures; `collect` with a stub `PageFetcher` that serves fixture text.
   - dates: RFC 822 (`Mon, 09 Dec 2024 14:30:00 +0700`), ISO with and without offset (no offset = `app.timezone`),
     date-only, `09/12/2024 14:30`, `9/12/2024`, `Thứ hai, 9/12/2024, 14:30 (GMT+7)` all parse to the right instant;
     `12/31/2024` (US order), `hôm qua`, empty and garbage return `null`; a date more than 1 day in the future or
     before 1995-01-01 returns `null`.
   - feed: an RSS fixture (CDATA titles, relative link, `pubDate`) and an Atom fixture (`link rel="alternate"`,
     `published` / `updated`) give the expected `CandidateLink[]` with absolute URLs; an item without a link is dropped.
   - sitemap: a urlset with `lastmod`, a news sitemap with `news:publication_date` + `news:title`, and a sitemap
     index are told apart and parsed.
   - listing: an HTML listing with `item` / `link` / `title` / `date` selectors gives absolute links; a missing
     `title`/`date` selector gives `null`; duplicate links are kept once.
   - collect, run mode: items with a known date older than `runLookbackDays` are dropped, undated items kept;
     at most `maxItems` (source override, else config), newest first; the source's `etag` / `lastModified` are
     passed to the fetcher and `not-modified` gives no candidates and `fetch.status = 'not-modified'`; a sitemap
     index is followed one level, only child sitemaps whose `lastmod` (or a `yyyy-mm`/`yyyy/mm` date in their URL)
     can fall in the window.
   - collect, backfill mode: an RSS source returns `{ skipped: 'not-used-in-backfill' }` with no fetch; a sitemap
     source keeps only entries whose date is inside `[from, to]` (undated entries kept, the article date decides
     later); an html source with `archiveUrl: .../{yyyy}/{mm}/{dd}` fetches one listing per day of the range, capped
     at `backfill.maxListingPages`, and `{page}` iterates 1..n until a page yields no new link or the cap.
   - A fetch outcome `blocked` / `error` for the source URL is returned as the source status, never thrown.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/ingest/dates.test.ts test/ingest/sources.test.ts test/ingest/collect.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/ingest/dates.ts`:
  `export function parseLooseDate(text: string | null | undefined, opts: { timeZone: string; now?: Date }): Date | null`.
  Numeric dates are day-first (`dd/mm/yyyy`, Vietnamese convention); a first number > 12 with a second <= 12 is
  still day-first; a second number > 12 returns `null`.
  `export function zonedTimeToUtc(parts: { year: number; month: number; day: number; hour?: number; minute?: number; second?: number }, timeZone: string): Date`.
- `src/ingest/sources/feed.ts`: `export function parseFeed(xml: string, baseUrl: string, opts: { timeZone: string; now?: Date }): CandidateLink[]` (throws `SourceParseError` on non-feed XML).
- `src/ingest/sources/sitemap.ts`:
  `export function parseSitemap(xml: string, baseUrl: string, opts: same): { kind: 'urlset'; entries: CandidateLink[] } | { kind: 'index'; sitemaps: { url: string; lastmod: Date | null }[] }`.
- `src/ingest/sources/html-listing.ts`:
  `export function parseListing(html: string, baseUrl: string, selectors: { item: string; link: string; title?: string; date?: string }, opts: same): CandidateLink[]`
  (date from a `datetime` attribute first, else the text; jsdom without scripts or resources, see the context pack).
- `src/ingest/sources/collect.ts`:
  - `export class SourceParseError extends Error {}`
  - `export type CollectWindow = { mode: 'run'; now: Date } | { mode: 'backfill'; from: Date; to: Date }`
  - `export interface CollectSource { kind: 'rss' | 'sitemap' | 'html'; url: string; maxItems?: number; selectors?: {...}; archiveUrl?: string; etag?: string | null; lastModified?: string | null }`
  - `export type CollectResult = { skipped: 'not-used-in-backfill' } | { fetch: { status: FetchOutcome['status']; reason?: string; etag: string | null; lastModified: string | null }; candidates: CandidateLink[]; parseError?: string }`
  - `export async function collectCandidates(deps: { fetcher: PageFetcher; config: IngestConfig; timeZone: string }, source: CollectSource, window: CollectWindow): Promise<CollectResult>`
    - a `SourceParseError` becomes `parseError` with empty candidates (never thrown).
    - Backfill caps the total candidates of one source at `backfill.maxArticles`.
- Assumption (planner): numeric dates are always day-first. Why: every source is a Vietnamese news site, and a wrong
  month silently turns new news into old news; ambiguous non-day-first input returns `null` (-> date unknown).
  Alternatives: detect the order per source; a `dateFormat` field per source.
- Assumption (planner): in backfill, sitemap entries without a date are kept as candidates. Why: many sitemaps omit
  `lastmod`; the extracted article date (T-025/T-028) decides, and undated articles are never stored as backfill.
  Alternatives: drop undated sitemap entries in backfill.

## Work
- [ ] Write `dates.ts` + `test/ingest/dates.test.ts`.
- [ ] Write the three parsers + fixtures (`feeds/rss.xml`, `feeds/atom.xml`, `sitemaps/urlset.xml`,
      `sitemaps/news.xml`, `sitemaps/index.xml`, `listings/listing.html`, archive day pages) + `test/ingest/sources.test.ts`.
- [ ] Write `collect.ts` + `test/ingest/collect.test.ts` (stub `PageFetcher`, no network).
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/ingest/dates.test.ts test/ingest/sources.test.ts test/ingest/collect.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Fetch anything except through the injected `PageFetcher`; never use `fetch` directly.
- Fetch the article pages themselves (T-028) or extract article text (T-025).
- Edit `src/ingest/types.ts` or `src/ingest/index.ts`; a missing shared type goes in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 03. Owns `src/ingest/dates.ts` (T-025 reuses it). Assumptions: day-first
  numeric dates; undated sitemap entries kept in backfill.
