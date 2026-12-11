---
id: T-028
title: Add per-page ingestion orchestration - sources to deduped, stored and triaged articles for run and backfill modes
status: doing
deps: [T-021, T-022, T-023, T-025, T-026, T-027]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/ingest/run.test.ts test/ingest/triage-pending.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T20:18:42.614Z
complexity: L
tier: heavy
domains: []
touches:
  - "src/ingest/run.ts"
  - "src/ingest/triage-pending.ts"
  - "src/ingest/index.ts"
  - "test/ingest/run.test.ts"
  - "test/ingest/triage-pending.test.ts"
  - "test/fixtures/ingest/site/**"
  - "src/cli/commands/doctor.ts"
  - "src/db/connection.ts"
  - "test/ingest/run.qa.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-028 · Add per-page ingestion orchestration - sources to deduped, stored and triaged articles for run and backfill modes

Area: news-ingestion
Depends on: T-021, T-022, T-023, T-025, T-026, T-027
File: `src/ingest/run.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
One call per page must take that page's sources to stored, deduplicated, triaged articles, safely re-runnable:
a second run inserts nothing and refetches nothing it already handled. The CLI (T-028) and later the daily runner
(requirement 07) call exactly this.

## Orchestration analysis
1. End goal: `ingestPage(deps, profile, mode)` implements steps 1-8 of the context pack's "Pipeline of one page"
   and returns an `IngestReport`; `triagePending` triages a page's pending articles; `src/ingest/index.ts` exports
   the module's public API.
2. Subtasks: (a) `triage-pending.ts`; (b) `run.ts` (page row, source sync, collect, seen filter, fetch, extract,
   backfill date rule, dedupe, insert, mark seen, event); (c) `index.ts`; (d) the fixture site; (e) tests.
3. Dependencies between subtasks: (a) and (b) independent; (c) after both; (d) before (e).
4. What can run independently or in parallel: nothing else of requirement 03 - this integrates T-021..T-026. It is
   the only task that edits `src/ingest/index.ts`.
5. Expertise and tools: every ingestion module, the repositories of T-005/T-021, `withTestDb`, the fixture fetch +
   fake clock of T-022, `FakeLlmGateway`, vitest.
6. Validation (test DB; fixture site served by `createFixtureFetch` from `test/fixtures/ingest/site/`; fake clock;
   `FakeLlmGateway`):
   - run mode, page `alpha-news` with one RSS source whose 6 items are: A, B, A again with `?utm_source=fb`, A' (a
     near-identical copy of A at another path), C (no date anywhere), D (under a robots-disallowed path). First run:
     `inserted 3` (A, B, C; C has `date_unknown = true`), `duplicates 2`, `blocked 1`, D's URL never requested, every
     row `origin = 'run'`, `fingerprint` set, the source's etag stored.
   - second run with the feed answering 304 to the stored ETag: `inserted 0`, no article URL requested. Third run with
     the feed answering 200 (same items): `inserted 0`, still no article URL requested (all seen), and D is still
     skipped by robots without a request.
   - an article URL answering 500: counted as a fetch error, not marked seen; after the fixture is fixed the next run
     inserts it.
   - backfill `2024-12-01..2024-12-07` with a sitemap source listing dated entries inside and outside the range and
     one undated entry whose page has no date: only in-range articles are inserted with `origin = 'backfill'`; the
     undated one is skipped as `date-unknown` and is not in `articles`; the RSS source is reported
     `not-used-in-backfill`.
   - isolation: `beta-tech` with the same RSS source gets its own 3 rows; alpha's `ingest_seen` does not skip beta's
     URLs; `listPendingTriage(beta)` never returns alpha's ids; a near-duplicate of alpha's article A on beta is NOT
     a duplicate for beta.
   - triage: with scripted replies, the pending articles become `done` with `relevance` / `timeliness`; a scripted
     refusal makes that one `failed`; an `LlmApiError` with `retryable: true` leaves it `pending`; with `llm: null` or
     `triage: false` nothing is triaged; at most `triage.maxPerRun` calls.
   - an `ingest.run` event with the report as payload, `page_id` and `run_id` set, stage `ingest`.
   - the query-boundary guard still passes (no query builder calls in `src/ingest/**`).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/ingest/run.test.ts test/ingest/triage-pending.test.ts test/db/query-boundary.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/ingest/triage-pending.ts`:
  `export async function triagePending(deps: { db: Db; llm: LlmGateway; runId: RunId; logger?: Logger }, profile: PageProfile & { key: PageId }, opts: { maxPerRun: number; maxBodyChars: number }): Promise<{ triaged: number; failed: number; deferred: number }>` -
  `listPendingTriage` -> `triageArticle` (T-026) one at a time -> `saveTriage` / `markTriageFailed` (retryable
  `api_error` -> left pending, counted `deferred`; after 3 retryable errors in a row it stops and defers the rest).
- `src/ingest/run.ts`:
  - `export type IngestMode = { mode: 'run' } | { mode: 'backfill'; from: Date; to: Date }`
  - `export interface IngestDeps { db: Db; fetcher: PageFetcher; llm: LlmGateway | null; app: AppConfig; runId: RunId; logger?: Logger; now?: () => Date }`
  - `export interface IngestReport { pageId: PageId; runId: RunId; mode: 'run' | 'backfill'; sources: { url: string; kind: string; status: string; reason?: string; candidates: number }[]; candidates: number; alreadySeen: number; blocked: number; fetchErrors: number; skipped: Record<string, number>; duplicates: { url: number; text: number }; inserted: number; triage: { triaged: number; failed: number; deferred: number } | null }`
  - `export async function ingestPage(deps: IngestDeps, profile: PageProfile & { key: PageId }, mode: IngestMode, opts?: { triage?: boolean }): Promise<IngestReport>` -
    the steps of the context pack. The page row: `getPage`, else `upsertPage({ id: key, fbPageId: profile.facebookPageId, name, niche })`.
    Source specs for `syncSources`: `{ kind, url, enabled, settings: <the rest of the source entry> }`.
    Articles of one page are processed sequentially (the fetcher serialises per host anyway). Logs through
    `withContext(logger, { pageId, runId, stage: 'ingest' })`. Throws only for programming / DB errors.
- `src/ingest/index.ts`: replaces the T-001 placeholder; re-exports `types`, `ingestPage`, `IngestMode`,
  `IngestDeps`, `IngestReport`, `triagePending`, `createPoliteFetcher`, `PoliteFetcher`, `collectCandidates`,
  `extractArticle`, `normalizeUrl`, `urlHash`, `simhash64`, `triageArticle`, `TRIAGE_PROMPT_VERSION`.
- Fixture site: `test/fixtures/ingest/site/` with `robots.txt`, `feed.xml`, `sitemap.xml`, article pages; a route
  table in the test file maps URLs on `https://tin-a.example` (and a second host) to these files. Content is invented.
- Assumption (planner): ingestion does not check `page_state.paused`. Why: the pause flag stops publishing
  (requirement 04/07 check it before scheduling); ingesting for a paused page is harmless and keeps the backlog
  fresh for when it resumes. Alternatives: skip paused pages here too.
- Assumption (planner): an undated article found by backfill is marked seen and never stored. Why: the requirement
  forbids using a `date_unknown` article as old news, and it is not fresh news either. Alternatives: store it with
  `origin = 'run'` and `date_unknown`.

## Work
- [ ] Write `triage-pending.ts` + `test/ingest/triage-pending.test.ts` (test DB).
- [ ] Write the fixture site and `run.ts` + `test/ingest/run.test.ts` (test DB, `describe.skipIf(!hasTestDb())`).
- [ ] Write `src/ingest/index.ts`.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/ingest/run.test.ts test/ingest/triage-pending.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Query the DB directly from `src/ingest/**`; a missing repository function goes in the Handoff log (or a bug file
  against T-021), it is not written here.
- Change behaviour in files owned by T-020..T-026.
- Process pages in parallel inside `ingestPage`, or share any state between two pages except the fetcher.

## Handoff log
- planner 2026-12-10: integrating code task of requirement 03 (sole editor of `src/ingest/index.ts`). Assumptions:
  ingestion ignores `paused`; undated backfill articles are dropped. Complexity L because it wires six modules; it
  cannot be split further without a half-wired pipeline that has no meaningful test of "second run inserts 0".
- 2026-12-10 owner (Q-006 = B, applied as the dependency edits of option A because a session may not move a task back to draft): deps
  rewritten to the new numbering from Q-006; the superseded stubs T-031 (`T-028-ingest-cli-commands.md`) and T-032 were deleted.
- developer 2026-12-12: added `src/ingest/triage-pending.ts`, `run.ts`, `index.ts` (public API), the fixture site `test/fixtures/ingest/site/**`
  and `test/ingest/run.test.ts` + `triage-pending.test.ts` (test DB, every scenario of the Orchestration analysis). Pattern: one sequential pipeline, no fan-out.
- Decisions: an in-run repeat of a candidate hash (A and `A?utm_source=fb`) counts as `duplicates.url` and is not fetched; a DB-seen hash is `alreadySeen`.
  A `parse-error` source is recorded with status `ok` (the collector returns no validators for it, so the next run refetches it) but reported as `parse-error`.
  Marked seen: the candidate hash and the canonical hash on insert/duplicate; only the candidate hash on a skip. Blocked / failed fetches are not marked.
- Verify: typecheck and lint exit 0; `run.test.ts` (15) and `triage-pending.test.ts` (9) pass on the test DB; `agentq task tests affected --run` prints nothing.
  `test/db/query-boundary.test.ts` FAILS, but not because of this task: `src/cli/commands/doctor.ts:97` (T-009) uses `` sql`select 1` `` outside `src/db/`.
  `src/ingest/**` has no violation. Left alone (outside `touches`, other task's code); the fix is a ping helper under `src/db/` that doctor.ts calls, or adding `src/cli/` to the guard's allow-list.
- Left: the query-boundary fix above; the verifier runs no whole-suite line (none listed).
- Denied by the allow-list (not run): `agentq task outcome check --file logs/T-028-final.md`.
- qa 2026-12-12: read the diff against the contract, ran the verify vitest line and `agentq task tests affected --run`; wrote `test/ingest/run.qa.test.ts` (backfill after a run on a sitemap source).
- qa: filed B-T028-1 (backfill overwrites the stored run etag with null, reproduced) and B-T028-2 (query-boundary guard fails on `src/cli/commands/doctor.ts`, which blocks the task verify line). Report `reports/T-028.qa.json`, ok=false.
- qa: left to the verifier: `npm run typecheck`, `npm run lint`. The rest of the contract (run/backfill, seen filter, isolation, triage limits, event) looked correct and is covered by the developer tests.
- qa 2026-12-12 (second pass, after the fixers): reran the verify vitest line plus `test/ingest/run.qa.test.ts` (35 tests pass, none skipped) and `agentq task tests affected --run` (nothing failed). B-T028-1 and B-T028-2 no longer reproduce; `reports/T-028.qa.json` is now ok=true with no open bugs.
- qa: not filed, a design note for the owner: backfill marks out-of-range pages seen, so a later backfill with a wider or different range will not refetch them. The contract and requirement 03 do not say either way, and the developer test asserts the current behaviour.
- qa: left to the verifier again: `npm run typecheck`, `npm run lint`.
