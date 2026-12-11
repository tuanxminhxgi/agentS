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
- developer 2026-12-11: stopped before writing code (no url.ts, extract.ts, fixtures or tests) because a command was denied. Exact command:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-025 && git check-ignore -v node_modules; ls -d node_modules/@mozilla/readability node_modules/jsdom node_modules/@types/jsdom; grep -n '"version"' node_modules/@mozilla/readability/package.json node_modules/jsdom/package.json; head -30 test/ingest/zz-measure.test.ts; head -30 test/ingest/check-no-scratch-test.mjs`
  It was exploratory only; Read/Glob can give the same information, so a rerun does not need it. Left: the whole task; no verify command was run.
  Also denied, so the final outcome block is unchecked: `agentq task outcome check --file /home/martin/Desktop/project/agentS/.claude/worktrees/T-025/logs/T-025-outcome.md`
- developer 2026-12-11: implemented url.ts, extract.ts, tests and fixtures; all four verify commands exit 0. To avoid wrong dates: JSON-LD only from Article/Posting/Report then WebPage objects; header/nav/aside/footer/comment/related dates and date labels over 100 chars are ignored.
  The Contract gives `extractArticle` no fetch argument, so the "no request" test stubs the global `fetch` (weak evidence for jsdom's own loader; it relies on `resources` being unset). Outcome check not rerun (denied above).
- qa 2026-12-11: task tests (20), typecheck, lint and `tests affected` pass; added `test/ingest/extract.qa.test.ts` (9 pass). Filed B-T025-1 (repro `extract.bug-date-area.test.ts`, 3 fail): dates in the sole `<article>` under `<main>`, or in the article's own `<footer>`, are dropped.
  Decided: judged against the Contract's "inside the article area"; report is `ok: false`. Left: fix B-T025-1. No whole suite run; `tests affected` was run before the QA files existed.
- developer 2026-12-11: fixed B-T025-1 in `extract.ts` (the story's own nested `<article>` and `<footer>` now count); 32 tests incl. QA + repro, typecheck, lint, `tests affected` exit 0. The 11:10 red verify predates the implementation.
  Left: with the visible-text fallback, a dated teaser outside the article area can still be picked up. `logs/T-025-outcome.md` is my stale scratch file (staged, outside `touches`): drop it before commit.
- qa 2026-12-12: B-T025-1 is fixed (32 tests, typecheck, lint, `tests affected` exit 0). New probe found B-T025-2 (low): with no `article`/`main` around the h1, a `<time datetime>` is ignored and a date label in the `header` holding the h1 is skipped, so `dateUnknown` is true (repro `test/ingest/extract.qa-probe.test.ts`, 2 fail). The Contract does not say a header with the h1 is foreign.
  Decided: filed it because the safe result (date_unknown) still loses a stated date on plain `div` layouts; severity low. Report is `ok: false`; the `rerun` list holds only the passing QA tests. Left: fix B-T025-2 without un-ignoring the site-header decoys. The verifier runs the whole verify lines; no whole suite run by me.
  Note: `rm` of my scratch file was denied, so the probe file was reused as the B-T025-2 repro (name kept). `logs/T-025-outcome.md` is still in the diff, outside `touches`.
- qa 2026-12-12: B-T025-2 is fixed (5 test files, 34 pass; typecheck, lint, `tests affected` exit 0). New probe `test/ingest/extract.qa-probe2.test.ts` found B-T025-3 (medium): on a plain layout where the h1 is a child of the page wrapper, the wrapper counts as the article area, so the site header's date label or `<time>` becomes `publishedAt` (a wrong date, not `date_unknown`; 2 fail).
  Decided: filed because a wrong date breaks the "real date" goal and is worse than unknown; `ok: false`. Left: fix B-T025-3 without breaking the B-T025-2 cases; `rerun` holds only the passing QA tests. `touches:` front-matter does not list `extract.qa-probe2.test.ts` (I left front-matter alone). The verifier runs the whole verify lines; no whole suite run by me.
- qa 2026-12-12: B-T025-3 is fixed (7 test files, 41 pass; typecheck, lint, `tests affected` exit 0). New probe `test/ingest/extract.qa-probe3.test.ts` (5 pass): the story's own date after the h1 still wins over a site header's; string author, "false" paywall flag, protocol-relative and `data:` canonical, port-80 URL are fine. No new bug.
  Decided: `ok: true`, `bugs: []`. A topbar `div` (not a `header`) with a date class before the h1 still counts as a date label; the Contract allows that, so I did not file it. Left: the verifier runs the full verify lines; I ran no whole suite.
  Note: `touches:` does not list `extract.qa-probe3.test.ts` (front-matter left alone); `logs/T-025-outcome.md` and `logs/B-T025-*-fixer-outcome.md` are in the diff outside `touches`.
