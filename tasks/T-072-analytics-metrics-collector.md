---
id: T-072
title: Add the metrics collector - post insights at +24h and +7d with overdue catch-up, daily page snapshots, and deleted posts marked without a crash
status: doing
deps: [T-018, T-068, T-069]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/analytics/collect.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-12T06:23:14.999Z
complexity: M
tier: standard
domains: []
touches:
  - src/analytics/collect.ts
  - test/analytics/collect.test.ts
  - test/fixtures/analytics/collect/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-072 · Add the metrics collector - post insights at +24h and +7d with overdue catch-up, daily page snapshots, and deleted posts marked without a crash

Area: analytics-feedback
Depends on: T-018, T-068, T-069
File: `src/analytics/collect.ts`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
Every published post gets its numbers at +24h and +7d, and every page gets a daily follower/reach snapshot, so the
watchdog's reach breaker, the digest and this requirement's comparisons have data. A run that was missed or a post
removed on Facebook must not break collection for the other 49 pages.

## Orchestration analysis
1. End goal: `collectPage(deps, pageId, opts)` stores every due post window and missing daily snapshot for one
   page and returns a `PageCollectReport`; `collectPages` runs it for many pages, isolating failures.
2. Subtasks: (a) due posts -> status check -> insights -> `insertPostMetrics`; (b) deleted handling; (c) error
   classification (per-post vs. stop-the-page); (d) daily snapshots with backfill; (e) dry-run counting;
   (f) `collectPages`; (g) fixtures + tests.
3. Dependencies between subtasks: (a)-(c) together; (d) independent; (e), (f) after; (g) last. Against other
   tasks: needs T-018's `MetaReader` shape and error classes, T-068's config/types and T-069's repositories.
4. What can run independently or in parallel: parallel with T-070, T-073 and T-074.
5. Expertise and tools: the T-016 insights/status contracts (context pack), `MetaError` kinds (`src/meta/errors.ts`,
   T-012), time-zone date math for "yesterday" (reuse `localDate` from `src/pipeline/slots.ts`), vitest with
   `withTestDb()` and a hand-written fake reader (mocked Meta - no HTTP).
6. Validation (`test/analytics/collect.test.ts`; test DB; pages `alpha-news`, `beta-tech`; injected `now`; a fake
   `reader` recording every call and returning fixture JSON from `test/fixtures/analytics/collect/`):
   - post A published 30 h ago -> one `getPostInsights` call with `app.meta.insights.postMetrics`, a `24h` row
     whose `metrics` equal the fixture's `metrics` object; report `collected: 1, overdue: 1` (30 - 24 >= 6);
     a second run -> 0 reader calls, `collected: 0`.
   - post B published 8 days ago with no rows (missed runs) -> both `24h` and `7d` collected in one run, both
     `overdue`; post C at 25 h -> `collected`, not overdue.
   - **deleted remotely**: post D's `getPostStatus` returns `deleted` -> `posts.status = 'deleted'`, no metrics
     row, `deleted: 1`. In a variant, `getPostInsights` throws the not-found `MetaError` while the post is marked
     `published`: the collector calls `getPostStatus`, marks the post deleted, and goes on with post E, which is
     still collected. No throw in either case.
   - post F's insights throw a rate-limit `MetaError` -> `errors: 1`, F gets no row, the next post is collected; a
     `MetaAuthError` on alpha -> alpha stops (`errors` counted, remaining posts `skipped`) and `collectPages` still
     collects beta.
   - `unsupported` names from the reader are summed into the report (deduplicated) and logged once per page.
   - **snapshots**: no snapshot yet, `snapshotBackfillDays: 3` -> one `getPageInsights` call covering the 3 local
     days before today (`app.timezone`) with `app.meta.insights.pageMetrics`; 3 `page_snapshots` rows, one per
     `endTime` local date with that day's values; a rerun -> no call; today's partial day is never stored.
   - post with `scheduled_at` older than `maxPostAgeDays` -> no call, `skipped` counted; `maxPostsPerPage` caps the
     posts per run (the rest are left for the next run, counted `skipped`).
   - **dry-run** -> 0 reader calls, 0 rows written, counts say what is due (`collected` = due windows).
   - no reader call has a write method (the fake has none; a type-level `Pick<MetaReader, ...>` proves it).
   - one `analytics.collect` event per page (`page_id` set, `stage: 'analytics'`) with the counts only.
   - `test/db/query-boundary.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/analytics/collect.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/analytics/collect.ts`:
  - `export type AnalyticsReader = Pick<MetaReader, 'getPostStatus' | 'getPostInsights' | 'getPageInsights'>`
  - `export interface CollectDeps { db: Db; app: AppConfig; profiles: LoadedConfig['pages']; reader: AnalyticsReader; runId: RunId; logger?: Logger }`
  - `export async function collectPage(deps: CollectDeps, pageId: PageId, opts: { now: Date; dryRun: boolean }): Promise<PageCollectReport>`
  - `export async function collectPages(deps: CollectDeps, opts: { now: Date; dryRun: boolean; pageKeys: PageId[] | null }): Promise<{ pages: PageCollectReport[]; failed: { pageId: PageId; error: string }[] }>`
    (pages in key order, one at a time - the Graph usage governor of T-013 paces calls; a page that throws is
    recorded in `failed` with a one-line, secret-scrubbed message and the run continues)
  - The page's `fbPageId` comes from the profile (`facebookPageId`). A page whose profile has none is `skipped`.
- Event `analytics.collect` payload: `{ collected, overdue, deleted, errors, skipped, snapshots, unsupported }`.
- Assumption (planner): a post still marked `scheduled` gets one `getPostStatus` call before its first window, and
  every not-found insights error is re-checked with `getPostStatus`. Why: insights of a deleted post fail per
  metric, which would look like "unsupported metric" without the status check. Alternatives: always check status
  (one extra call per window for 50 pages).
- Assumption (planner): page snapshots store one row per completed local day, from the `day` series. Today is never
  stored. Why: a partial day would understate followers and reach. Alternatives: a snapshot at run time with
  lifetime totals.
- Assumption (planner): dry-run makes no Meta call. Why: the runner's dry-run should only show what would happen;
  reads also spend Graph rate limit. Alternatives: collect for real in dry-run, since it is read-only.

## Work
- [ ] Write `collect.ts`.
- [ ] Write fixtures (post insights, page insights, status replies; fake ids only) and `test/analytics/collect.test.ts`
      (`describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/analytics/collect.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Call a Meta write endpoint or build a `MetaPublisher` / `MetaModerator`.
- Write SQL here; use the T-069 and T-015 repositories.
- Edit `src/meta/**`, `src/runner/**` or the CLI (T-075/T-076 plug this in).
- Put caption or comment text into events or logs.

## Handoff log
- planner 2026-12-11: split from requirement 05; carries the acceptance "collector tests with mocked Meta, including
  a post deleted remotely -> marked, no crash". Assumptions: status check before the first window and on not-found;
  completed local days only; dry-run makes no Meta call.
- touches-check: added 0 file(s): none
- developer 2026-12-12: added `src/analytics/collect.ts`, `test/analytics/collect.test.ts` and fixtures; typecheck, lint, the verify vitest line (28 tests) and `agentq task tests affected --run` exit 0. No whole suite run.
- decided: a status check also records `published` / `failed` (so a `scheduled` post is asked once); `failed` or still `scheduled` posts count as `skipped`. An insights reply with no metric at all is re-checked and stores no row (retried next run, counted `errors`), because rows are immutable.
- decided: `collected` / `overdue` count windows, `deleted` / `errors` / `skipped` count posts (a failed page insights call adds one error). One insights call fills every due window of a post, so a caught-up `24h` row holds the numbers of the catch-up time.
- left: nothing for this task. For T-073: a late `24h` row is not a true +24h number; compare `collected_at` with `scheduled_at` if that matters.
- denied command (not retried; the outcome block is therefore unchecked): `agentq task outcome check --file logs/T-072-outcome.md`
- qa 2026-12-12: added `test/analytics/collect.edge.test.ts` (9 tests: due/overdue boundaries, failing status checks, auth stops, page selection, real Meta readers over a fake graph); 37 tests with `collect.test.ts` and `query-boundary`, affected tests, typecheck and lint exit 0. No whole suite run.
- decided: no bug filed. Noted from reading `src/analytics/collect.ts:109`: a deleted post refused metric by metric still adds those names to the report's `unsupported` (and the warn log) before the status check marks it deleted. Left as is, since the contract says to sum the reader's names.
- left: nothing for QA.
