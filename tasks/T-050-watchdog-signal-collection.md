---
id: T-050
title: Add watchdog signal collection - per-page and global signals read from metrics, posts, comments, reviews and events
status: todo
deps: [T-044, T-047, T-048]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/watchdog/signals.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:58:43.673Z
complexity: M
tier: standard
domains: []
touches:
  - src/watchdog/signals.ts
  - test/watchdog/signals.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-050 · Add watchdog signal collection - per-page and global signals read from metrics, posts, comments, reviews and events

Area: watchdog
Depends on: T-044, T-047, T-048
File: `src/watchdog/signals.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
The breaker rules (T-049) are pure; this task feeds them. It turns what the pipeline, the Meta client and the
moderation already store into the numbers each breaker needs, with the right time windows, and makes sure a page the
owner just resumed is judged only on what happened after the resume.

## Orchestration analysis
1. End goal: `collectPageSignals(db, pageId, now, cfg)` and `collectGlobalSignals(db, now, cfg)` return
   `PageSignals` / `GlobalSignals` exactly as the T-049 rules expect.
2. Subtasks: (a) `recentSince` (page: last resume; global: last `watchdog.global-resume`); (b) reach values from
   `post_metrics` joined to `posts`; (c) access errors and scheduling failures from `pipeline.slot` events + `posts`
   with status `failed`; (d) comment samples from `comment_moderation`; (e) global review / guard samples; (f) test.
3. Dependencies between subtasks: (a) before (b)-(e); (b)-(e) independent; (f) last. Against other tasks: needs
   T-044's `pipeline.slot` payload (read `src/pipeline/provenance.ts` for the outcome and error-kind fields), T-048's
   table, T-047's types and config.
4. What can run independently or in parallel: parallel with T-049, T-051, T-053.
5. Expertise and tools: Kysely (joins, `jsonb` access with `sql`, aggregates), the context pack's table notes,
   `slotProvenance` / `recordSlotOutcome` (T-044) to seed events in the test, vitest with `withTestDb()`.
6. Validation: a signals test on the test DB (pages `alpha-news`, `beta-tech`; injected `now`; default config) proves:
   - reach: alpha posts published inside `recentHours` and in the baseline window with `post_metrics` rows
     (`window '24h'`, `metrics.post_media_view` numbers) -> `reach.recent` / `reach.baseline` hold exactly those values;
     a row with another window, a post without metrics, a `deleted` post, a non-numeric metric and every beta row are
     ignored; the metric name and window come from config (a test with `metric: 'post_clicks'`).
   - access errors and scheduling: `pipeline.slot` events seeded through T-044's `recordSlotOutcome` - a
     publish-error with kind `permission` inside the window -> one `accessErrors` entry and one scheduling failure
     (`source: 'publish-error'`, kind kept); one older than `graph.windowHours` is ignored; an alpha post with status
     `failed` and `updated_at` inside `scheduling.windowHours` -> `source: 'post-failed'`; `scheduled` outcomes count
     nothing; beta's events never appear. `graph.managed` is always `'unknown'` (T-052 fills it).
   - comments: alpha rows in the window, 3 negative + 1 abusive-neutral + 6 normal-neutral -> `recent { failed: 4, total: 10 }`;
     rows in the baseline window land in `baseline`.
   - resume floor: alpha `page_state` not paused with `updated_at` 2 h ago -> `recentSince` = that time, and a failure
     3 h ago is not counted; a paused page uses `now - window`.
   - global: reviews in the window across both pages, `passed` false / total -> `reviews.recent`; drafts with status
     `guard-failed` / all drafts created in the window -> `guards.recent`; the same for the baseline window; a
     `watchdog.global-resume` event 1 h ago moves the global `recentSince`.
   - `test/db/query-boundary.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/watchdog/signals.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/watchdog/signals.ts`:
  - `export async function collectPageSignals(db: Db, pageId: PageId, now: Date, cfg: WatchdogConfig): Promise<PageSignals>`
  - `export async function collectGlobalSignals(db: Db, now: Date, cfg: WatchdogConfig): Promise<GlobalSignals>`
- Windows: "recent" = `[max(now - <window>, recentSince floor), now]`; "baseline" = the `baselineDays` before the
  recent window start (`now - window`), not shifted by the floor. Reach recent/baseline use the posts' `scheduled_at`.
  `PageSignals.recentSince` reports the floor-adjusted start of the widest page window.
- A page's queries filter by `page_id`; only `collectGlobalSignals` reads across pages (allowed in `src/watchdog`).
- Assumption (planner): `post_metrics.metrics` holds T-016's `PostInsights.metrics` and the +24h row has `window
  '24h'` (both configurable). Why: requirement 05, which writes the table, is not planned yet; T-016's shape is the
  only one defined. Alternatives: wait for requirement 05 (would block the whole watchdog).
- Assumption (planner): "repeated scheduling failures" = `pipeline.slot` publish-errors plus posts that Meta did not
  publish (`posts.status = 'failed'`). Why: both mean a planned post did not go out. Alternatives: publish-errors only.
- Assumption (planner): after the owner resumes, recent windows start at the resume. Why: otherwise the same data
  re-pauses the page on the next run and `page:resume` is useless for up to a day. Alternatives: a cool-down setting.

## Work
- [ ] Read `src/pipeline/provenance.ts` (T-044) for the `pipeline.slot` payload fields.
- [ ] Write `signals.ts`.
- [ ] Write `test/watchdog/signals.test.ts` (`describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/watchdog/signals.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Evaluate thresholds here (T-049) or pause anything.
- Call Meta (the managed-pages probe is T-052's).
- Change `src/pipeline/**`; if the slot payload lacks the error kind, count the event as a scheduling failure with
  `kind: null` and write it in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 06. Assumptions: `post_metrics` shape from T-016 with window `24h`;
  scheduling failures = publish-errors + Meta-failed posts; recent windows start at the last resume.
