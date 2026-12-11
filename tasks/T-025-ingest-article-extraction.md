---
id: T-025
title: Add article extraction with Readability and jsdom - title, canonical URL, date or date_unknown, author, language, text
status: doing
deps: [T-020, T-023]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/ingest/url.test.ts test/ingest/extract.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T20:07:15.194Z
complexity: M
tier: standard
domains: []
touches:
  - "src/ingest/url.ts"
  - "src/ingest/extract.ts"
  - "test/ingest/url.test.ts"
  - "test/ingest/extract.test.ts"
  - "test/fixtures/ingest/articles/**"
  - "test/ingest/extract.bug-date-area.test.ts"
  - "test/ingest/extract.qa.test.ts"
  - "test/ingest/extract.qa-probe.test.ts"
  - "test/ingest/extract.qa-probe2.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-025 · Add article extraction with Readability and jsdom - title, canonical URL, date or date_unknown, author, language, text

Area: news-ingestion
Depends on: T-020, T-023
File: `src/ingest/extract.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
The writer and reviewer (requirement 04) ground every claim in the source text, and "old news" must always carry
its real date. Extraction turns a fetched HTML page into clean text plus reliable metadata, and says explicitly
when the date is unknown. URL canonicalisation gives the stable key that the first dedupe layer uses.

## Orchestration analysis
1. End goal: `extractArticle(html, ...)` returns an `ExtractResult` (types in `src/ingest/types.ts`), and
   `normalizeUrl` / `urlHash` give one hash for the same article reached through tracking or fragment variants.
2. Subtasks: (a) `url.ts`; (b) `extract.ts` (jsdom, metadata, Readability, date cascade, paywall and length
   checks); (c) fixtures; (d) tests.
3. Dependencies between subtasks: (a) independent; (b) uses `parseLooseDate` from T-023's `src/ingest/dates.ts`;
   (d) last.
4. What can run independently or in parallel: in parallel with T-021, T-022, T-026, T-027 once T-023 has merged.
5. Expertise and tools: `@mozilla/readability`, jsdom (safe options), Open Graph / `article:*` meta tags,
   schema.org `NewsArticle` JSON-LD (including `@graph` arrays), WHATWG `URL`, Node `crypto` sha256, vitest.
6. Validation: hand-written fixtures, no network.
   - url: `HTTPS://Example.VN:443/a/b/?utm_source=x&b=2&a=1#top` -> `https://example.vn/a/b?a=1&b=2`; `fbclid`,
     `gclid`, `zarsrc`, `utm_*` removed; the root path keeps `/`; `urlHash` is 64 hex chars and equal for both variants.
   - extract `jsonld-article.html` (JSON-LD `NewsArticle` with `datePublished`, author, canonical link): every
     field as expected, text without nav/footer/comment boilerplate, no image URLs in `text`.
   - `meta-article.html` (only `article:published_time` + `og:url`): date and canonical from the meta tags.
   - `vn-date-article.html` (only a visible `<span class="date">Thứ hai, 9/12/2024, 14:30 (GMT+7)</span>`): the
     right instant.
   - `no-date-article.html`: `publishedAt: null`, `dateUnknown: true`; with a `hint.publishedAt` from the feed the
     hint is used and `dateUnknown: false`.
   - `paywall-article.html` (JSON-LD `isAccessibleForFree: false`) -> `{ ok: false, reason: 'paywalled' }`.
   - `short-page.html` (text below `minTextChars`) -> `too-short`; a page where Readability returns `null` ->
     `not-article`.
   - `script-article.html` with an inline `<script>` that would change the DOM: the script does not run (its text
     change is absent), and no sub-resource is requested (the test passes a fetch spy that must not be called).
   - a canonical link to `javascript:` or a relative canonical: invalid -> fetched URL; relative -> resolved.
   - `lang="vi-VN"` -> `vi`; no lang -> `null`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/ingest/url.test.ts test/ingest/extract.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/ingest/url.ts`:
  `export function normalizeUrl(url: string, base?: string): string` (throws `TypeError` on non-http(s) URLs):
  lower-case scheme and host, drop default ports, drop the fragment, remove tracking params (`utm_*`, `fbclid`,
  `gclid`, `zarsrc`, `zalo_source`, `_ga`), sort remaining params, strip a trailing `/` except for the root.
  `export function urlHash(url: string): string` = sha256 hex of `normalizeUrl(url)`.
- `src/ingest/extract.ts`:
  `export function extractArticle(html: string, opts: { url: string; minTextChars: number; timeZone: string; hint?: { title?: string | null; publishedAt?: Date | null }; now?: Date }): ExtractResult`.
  - DOM: `new JSDOM(html, { url: opts.url, virtualConsole: <silent> })` - no `runScripts`, no `resources`.
  - Paywall: JSON-LD `isAccessibleForFree` false (boolean or `"False"`) anywhere -> `paywalled`.
  - Canonical: `<link rel="canonical">`, else `og:url`, else `opts.url`; must resolve to http(s), else `opts.url`.
    Result passed through `normalizeUrl`.
  - Date cascade (first hit wins): JSON-LD `datePublished` -> `article:published_time` -> `meta[itemprop=datePublished]`
    / `meta[name=pubdate|publishdate|date|dc.date]` -> `<time datetime>` inside the article area -> visible text of
    elements whose class or id contains `date`, `time` or `publish` (via `parseLooseDate`) -> `hint.publishedAt`.
    Every value goes through `parseLooseDate` (future / pre-1995 -> rejected). None -> `dateUnknown: true`.
  - Author: JSON-LD `author.name` (first), else `meta[name=author]`, else Readability `byline`; trimmed, <= 200 chars.
  - Title: JSON-LD `headline`, else `og:title`, else Readability `title`, else `hint.title`; empty -> `not-article`.
  - Text: Readability `textContent` of a cloned document, paragraphs joined with a blank line, whitespace collapsed,
    NFC-normalised. Length below `minTextChars` -> `too-short`.
- Assumption (planner): a visible-text date is read only from elements whose class or id names a date. Why: a
  date-like number in body text (a court case, a match score) must not become the publication date.
  Alternatives: scan the first N text nodes for any date; no visible-text fallback (more `date_unknown`).

## Work
- [ ] Write `url.ts` + `test/ingest/url.test.ts`.
- [ ] Write the article fixtures (invented content) and `extract.ts` + `test/ingest/extract.test.ts`.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/ingest/url.test.ts test/ingest/extract.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Run page scripts, load sub-resources, download images, or keep image URLs.
- Try to read paywalled or login-gated content in any other way.
- Edit `src/ingest/dates.ts` (T-023), `src/ingest/types.ts` or `src/ingest/index.ts`; a bug there goes in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 03. Depends on T-023 only for `parseLooseDate`. Assumption: visible-text
  dates only from date-named elements.
