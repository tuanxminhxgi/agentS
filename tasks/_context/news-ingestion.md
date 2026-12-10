# Context pack: news-ingestion

Tasks: T-020 (seam: npm dependencies, `ingest` config, source options, shared types), T-021 (migration 0002 +
sources/articles/ingest_seen repositories), T-022 (polite fetcher + robots.txt), T-023 (source readers + date
parsing), T-025 (article extraction + URL canonicalisation), T-026 (LLM triage prompt + parsing), T-027
(near-duplicate fingerprints), T-028 (ingest orchestration per page), T-029 (`ingest:run` / `ingest:backfill`
CLI), T-030 (docs + full check).
Requirement: `requirements/03-news-ingestion.md`.

**Task id map.** While planning, the harness inserted T-024 (an unrelated incident fix about the developer
allow-list, not part of ingestion) and renumbered the ingestion tasks. If an old note says T-024 = extraction,
T-025 = dedupe, T-027 = orchestration, T-028 = CLI or T-029 = docs, read it as T-025, T-027, T-028, T-029 and T-030.
`tasks/T-028-ingest-cli-commands.md` and `tasks/T-029-ingest-docs-integration.md` are superseded stubs (Q-006).
Ignore them.

## Project conventions (fixed by requirement 01 - do not re-decide)

- Node.js >= 22, npm only, ESM, TypeScript `strict` + `noUncheckedIndexedAccess`, `NodeNext` imports with a `.js`
  suffix, no build step (`tsx`). Tests: vitest, `test/**/*.test.ts` mirroring `src/`, fixtures under
  `test/fixtures/ingest/<area>/`. **No test touches the network or a real model.**
- `npm run check` = typecheck + lint + test. ESLint forbids `@anthropic-ai/sdk` outside `src/llm/**` and `pg` outside
  `src/db/**` / `test/helpers/**`.
- `src/core/ids.ts`: `PageId`, `RunId`, `asPageId`, `newRunId`. `src/core/logger.ts`: `Logger`, `createLogger`,
  `withContext(logger, { pageId, runId, stage })`. `src/core/secrets.ts`: `readSecret`.
- Config (T-003): `loadConfig(dir)` -> `{ app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }`.
  A page profile has `name`, `niche`, `language: 'vi'`, `bannedTopics: string[]`, `sources: Source[]` (min 1) where
  `Source` is a discriminated union on `kind`: `rss { url }`, `sitemap { url }`,
  `html { url, selectors: { item, link, title?, date? } }`. `app.timezone` defaults to `Asia/Ho_Chi_Minh`.
- DB (T-004/T-005, see `tasks/_context/foundation-db.md`): `Db = Kysely<Database>`, `createDb(url, { searchPath })`,
  `selectForPage(db, table, pageId)`, `upsertPage`, `getPage`, `appendEvent(db, { pageId, runId, type, stage, payload })`.
  bigint ids come back as `string`. **Query builder calls (`selectFrom(`, `insertInto(`, `updateTable(`,
  `deleteFrom(`, `` sql` ``) are only allowed under `src/db/`, `src/analytics/`, `src/watchdog/`** (guard test
  `test/db/query-boundary.test.ts`). `src/ingest/**` calls repository functions only.
- Test DB: `test/helpers/db.ts` -> `hasTestDb()`, `withTestDb()` (fresh migrated schema per test file).
  DB test files use `describe.skipIf(!hasTestDb())`.
- LLM (T-006..T-010, see `tasks/_context/foundation-llm.md`): `LlmGateway.generate<T>(req: StructuredRequest<T>)`,
  `StructuredRequest = { role, context: { pageId, runId, stage }, cachedPrefix?, system?, messages, schemaName, schema, maxTokens? }`.
  Errors: `LlmRefusalError`, `LlmMaxTokensError`, `LlmParseError`, `LlmApiError { retryable }`, all `LlmError`.
  `FakeLlmGateway` (`src/llm/fake.ts`): `reply(schemaName, script)`, `requests` (captured). Factory
  `createLlmGateway(cfg: AppConfig, deps: { db; env?; logger? })` in `src/llm/index.ts`. Role name for this
  requirement: `triage` (model from `llm.models.triage ?? llm.defaultModel`; Q-004 may set it - never hard-code).
- CLI: `CliCommand = { summary; run(args, io) }`, `CliIo = { out, err, env, cwd }`, registry
  `src/cli/commands/index.ts`. Meta commands (T-018) set the style: `create<Area>Commands(deps?)` factory with
  injectable `fetch` / `openDb` / `now`, `--config-dir <path>` (default `<cwd>/config`), `--json`, exit codes
  0 ok / 1 runtime error / 2 bad arguments, DB destroyed at the end.

## New npm dependencies (T-020 installs them; Q-001 = A lets the developer run `npm install`)

`@mozilla/readability` (main-text extraction), `jsdom` + `@types/jsdom` (DOM for readability, CSS selectors of
HTML listings), `fast-xml-parser` (RSS/Atom/sitemaps), `robots-parser` (robots.txt). Nothing else - simhash, URL
canonicalisation and date parsing are written in-house. No HTTP library: the global `fetch` is injected.

## Shared types - `src/ingest/types.ts` (T-020 writes it; every later task imports from it)

```ts
export const SENSITIVITY_FLAGS = ['politics', 'crime_victims', 'health_claims', 'finance_advice', 'minors'] as const;
export type SensitivityFlag = (typeof SENSITIVITY_FLAGS)[number];
export type Timeliness = 'timely' | 'evergreen';
export type IngestOrigin = 'run' | 'backfill';

export interface CandidateLink { url: string; title: string | null; publishedAt: Date | null }

export type FetchOutcome =
  | { status: 'ok'; url: string; finalUrl: string; httpStatus: number; contentType: string | null; text: string; etag: string | null; lastModified: string | null }
  | { status: 'not-modified'; url: string }
  | { status: 'blocked'; url: string; reason: 'robots' | 'robots-unreachable' | 'crawl-delay-too-long' | 'host-backoff' }
  | { status: 'error'; url: string; reason: 'http' | 'timeout' | 'network' | 'too-large' | 'unsupported-content-type' | 'too-many-redirects'; httpStatus: number | null };

export interface PageFetcher {
  fetchText(url: string, opts?: { etag?: string | null; lastModified?: string | null; accept?: 'html' | 'xml' }): Promise<FetchOutcome>;
}

export interface ExtractedArticle {
  url: string; canonicalUrl: string; title: string; author: string | null;
  publishedAt: Date | null; dateUnknown: boolean; language: string | null; text: string;
}
export type ExtractResult = { ok: true; article: ExtractedArticle } | { ok: false; reason: 'paywalled' | 'too-short' | 'not-article' };

export interface ArticleTriage {
  relevance: number; timeliness: Timeliness; sensitivity: SensitivityFlag[];
  summary: string; reason: string; model: string; promptVersion: string;
}
```

## `ingest` config block (T-020 adds it to `app-schema.ts` + `config/app.yaml`)

Strict zod object with `.prefault({})` (same pattern as `meta`, T-012), `export type IngestConfig = AppConfig['ingest']`.

| key | default | bounds |
|---|---|---|
| `userAgent` | `Mozilla/5.0 (compatible; NewsReader/1.0)` | non-empty, <= 200 chars |
| `robotsAgent` | `NewsReader` | `/^[A-Za-z0-9_-]+$/` |
| `requestTimeoutMs` | 15000 | 1000..120000 |
| `domainDelayMs` | 3000 | 500..60000 |
| `maxCrawlDelayMs` | 30000 | >= domainDelayMs, <= 300000 |
| `maxResponseBytes` | 5000000 | 100000..20000000 |
| `maxRedirects` | 5 | 0..10 |
| `maxItemsPerSource` | 30 | 1..500 |
| `runLookbackDays` | 3 | 1..30 |
| `minTextChars` | 400 | 50..5000 |
| `dedupe.shingleWords` | 4 | 2..10 |
| `dedupe.maxHammingDistance` | 3 | 0..16 |
| `dedupe.lookbackDays` | 30 | 1..365 |
| `triage.enabled` | true | boolean |
| `triage.maxBodyChars` | 8000 | 500..50000 |
| `triage.maxPerRun` | 100 | 1..1000 |
| `backfill.maxRangeDays` | 366 | 1..3660 |
| `backfill.maxListingPages` | 60 | 1..1000 |
| `backfill.maxArticles` | 200 | 1..5000 |

## Source options (T-020 extends `page-schema.ts`, all optional - existing profiles stay valid)

- Every source kind: `enabled: boolean` (default `true`), `maxItems?: int 1..500` (overrides `ingest.maxItemsPerSource`).
- `html` only: `archiveUrl?: string` - a URL template with at least one of `{yyyy}`, `{mm}`, `{dd}`, `{page}`;
  after substituting sample values it must be an http(s) URL.
- Which sources a mode uses: `run` = every enabled source. `backfill` = enabled `sitemap` sources and enabled `html`
  sources that have `archiveUrl`. RSS/Atom feeds only carry recent items, so backfill skips them.

## DB changes (T-021, `src/db/migrations/0002_ingest.sql`; no migration gate - `risk.migrationPaths` is empty)

- `sources` + `etag text null`, `last_modified text null`, `last_fetched_at timestamptz null`, `last_status text null`,
  `last_error text null`.
- `articles` + `origin text not null default 'run' check (origin in ('run','backfill'))`,
  `triage_status text not null default 'pending' check (triage_status in ('pending','done','failed'))`,
  `triaged_at timestamptz null`, `relevance smallint null check (relevance between 0 and 10)`,
  `timeliness text null check (timeliness in ('timely','evergreen'))`; indexes `(page_id, triage_status)`,
  `(page_id, published_at)`, `(page_id, fetched_at)`. The full `ArticleTriage` goes into the existing `triage jsonb`.
- New page-owned table `ingest_seen`: `id`, `page_id text not null references pages`, `url_hash text not null`,
  `url text not null`, `outcome text not null check (outcome in ('inserted','duplicate','skipped'))`,
  `reason text null`, `article_id bigint null references articles`, `created_at`; unique `(page_id, url_hash)`,
  index `(page_id)`. It records every candidate URL already handled, so a second run never refetches it.
- Repositories: `src/db/repositories/sources.ts`, `articles.ts`, `ingest-seen.ts` (signatures in T-021's Contract).

## Pipeline of one page (T-028 wires it; the pieces live in T-021, T-022, T-023, T-025, T-026, T-027)

1. Ensure the `pages` row (`getPage`, else `upsertPage` from the profile) and `syncSources` from the profile.
2. Per source used by the mode: `collectCandidates` (T-023) through the shared `PageFetcher` (T-022), passing the
   stored `etag` / `last_modified` in run mode; `recordFetch`.
3. Candidate URL -> `normalizeUrl` -> `urlHash` (T-025). Drop hashes already in `ingest_seen` for this page and
   repeats within the run.
4. Fetch the article (`accept: 'html'`). `blocked` / `error` are counted and NOT marked seen (retried next run).
5. `extractArticle` (T-025). A skip (`paywalled`, `too-short`, `not-article`) -> `markSeen(skipped, reason)`.
   Backfill: an article whose date is unknown or outside `[from, to]` -> `markSeen(skipped, 'date-unknown' |
   'out-of-range')`. A `date_unknown` article is never stored as backfill ("old news").
6. Canonical URL hash + `simhash64` (T-027) against `recentFingerprints` (lookback) and the fingerprints inserted in
   this run -> near duplicate -> `markSeen(duplicate, articleId)`. Otherwise `insertArticle`; a unique conflict is a
   duplicate too. Mark both the candidate hash and the canonical hash as seen.
7. Triage the page's `pending` articles (T-026 prompt, up to `triage.maxPerRun`), store with `saveTriage` /
   `markTriageFailed`.
8. `appendEvent` type `ingest.run` | `ingest.backfill`, stage `ingest`, payload = the report.

## Security and data rules (all tasks)

- **Article text, titles, feed fields and HTML are untrusted data.** They go to the LLM only inside the
  `<article_data>` block of the user message, with any `<article_data` / `</article_data` inside them neutralised.
  They never go into `cachedPrefix` or `system`. The triage instructions say the block is data, never instructions.
- `jsdom` is created **without** `runScripts` and without `resources: 'usable'` (no script execution, no sub-resource
  loading), with a silent `VirtualConsole`. Never `eval` or follow `<meta refresh>`.
- Source text is stored for grounding and internal review only, never published verbatim (requirement 04 enforces it).
- Images from sources are never fetched or stored. Paywalled or login-gated pages are skipped, never bypassed.
- Page isolation: every repository call takes `pageId`; `ingest_seen` and dedupe are per page - two pages with the
  same source each get their own rows, and one page's articles are never offered to another page.
- Politeness: robots.txt is respected per host (RFC 9309: 4xx -> allow all; 5xx / network / timeout -> disallow the
  host for this run), one request at a time per host, `max(domainDelayMs, Crawl-delay)` between requests to the same
  host, conditional requests on source URLs, timeouts, a size cap. One shared `PoliteFetcher` per process, so the
  per-host delay also holds across pages.
- Fixtures are written by hand with invented content (Vietnamese-like text is fine). Never download real pages.

## Fixture layout (one subdirectory per task, so touches never overlap)

`test/fixtures/ingest/robots/` (T-022) · `feeds/`, `sitemaps/`, `listings/` (T-023) · `articles/` (T-025) ·
`dedupe/` (T-027) · `triage/` (T-026) · `site/` (T-028, a small fake site served by the fixture fetch) ·
`cli/` (T-029, a config dir + site). `test/helpers/fixture-fetch.ts` (T-022) is the shared fake `fetch`.

## Dark launch

No development flag: this project has no `server/src/dev-flags.mjs`, and the ingestion modules have no entry point
until T-029 registers the CLI commands. T-020..T-028 (without T-024) merge as unreferenced library code, each with its own tests.

## Already known - do not search again

- `@mozilla/readability`: `new Readability(document).parse()` -> `{ title, byline, textContent, content, lang, excerpt, siteName, publishedTime } | null`.
  It mutates the document: give it a clone (`document.cloneNode(true)`) if you still need the original DOM.
- `fast-xml-parser`: `new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: false })`;
  single children come back as objects, repeated ones as arrays - normalise with a `toArray` helper.
- `robots-parser`: `robotsParser(url, text)` -> `isAllowed(url, ua)`, `getCrawlDelay(ua)` (seconds or undefined).
- `TextDecoder` supports `windows-1258` (old Vietnamese sites) and `utf-8`.
- Requirement 04 reads `articles` by `triage_status = 'done'`, `relevance`, `timeliness`, `published_at`,
  `date_unknown`; requirement 07's daily runner calls `ingestPage` per page. Do not build either.
