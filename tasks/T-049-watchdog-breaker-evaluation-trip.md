---
id: T-049
title: Add the circuit breaker rules - per-page and global evaluation over signals, and the pause-only trip action
status: doing
deps: [T-005, T-047]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/watchdog/breakers.test.ts test/watchdog/trip.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T20:05:02.386Z
complexity: M
tier: standard
domains: []
touches:
  - src/watchdog/breakers.ts
  - src/watchdog/trip.ts
  - test/watchdog/breakers.test.ts
  - test/watchdog/trip.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-049 · Add the circuit breaker rules - per-page and global evaluation over signals, and the pause-only trip action

Area: watchdog
Depends on: T-005, T-047
File: `src/watchdog/breakers.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
With no per-post approval, the breakers are what stops a page (or everything) when something goes wrong. Keeping the
rules pure (signals in, verdicts out) makes every threshold testable without a database, and one small trip function
guarantees that a breaker can only pause, never resume, and never overwrites a reason the owner already sees.

## Orchestration analysis
1. End goal: `evaluatePageBreakers(signals, cfg)` and `evaluateGlobalBreakers(signals, cfg)` return one
   `BreakerCheck` per breaker; `tripPage` / `tripAllPages` pause and record the trip.
2. Subtasks: (a) `median`, `rate` helpers; (b) the four page rules; (c) the two global rate rules (the `meta-auth`
   global trip is built by `metaAuthTrip(message)`); (d) `trip.ts`; (e) tests.
3. Dependencies between subtasks: (a) before (b), (c); (d) independent; (e) last.
4. What can run independently or in parallel: parallel with T-048, T-050, T-051, T-053 (no shared file).
5. Expertise and tools: the context pack's config table and rate rule, `setPaused` / `getPageState` / `appendEvent`
   (T-005), vitest (pure tests + `withTestDb()` for `trip.ts`).
6. Validation: a pure breakers test (trip / just-below / insufficient-data per rule) and a DB trip test prove:
   - breakers test (pure, hand-built `PageSignals` / `GlobalSignals`, default config): for **each** rule one case that
     trips (status `tripped`, reason starts with the breaker id and contains the observed and threshold numbers) and
     one just below the threshold (`ok`), plus `insufficient-data` cases:
     reach - baseline median 1000, recent [200, 250, 100] trips (ratio 0.2 < 0.3), recent [400, 350, 300] ok, only 2
     recent posts or 9 baseline posts -> insufficient-data;
     graph - one `restricted` access error trips, a `rate-limit` one does not, `managed: 'missing'` and
     `'cannot-publish'` trip, `'unknown'` with no errors -> ok;
     negative comments - 12/20 negative with baseline 2/100 trips, 9/20 ok, 19 comments -> insufficient-data,
     baseline share 0.3 (factor 3 -> needs 0.9) with 15/20 -> ok;
     scheduling - 3 failures trip, 2 ok;
     global - rejection baseline 4/40, recent 12/30 trips (0.4 >= max(0.2, 0.3)), recent 8/30 ok; baseline 5/10
     (below minSamples) and recent 22/30 trips on `maxRateWithoutBaseline`, recent 20/30 ok; recent 19 total ->
     insufficient-data; the guard-failure rule behaves the same on its own sample.
     The output order is `PAGE_BREAKERS` / the two rate breakers in `GLOBAL_BREAKERS` order.
   - trip test (test DB, pages `alpha-news`, `beta-tech`): `tripPage(alpha, trip)` pauses alpha with the trip reason
     and appends one `watchdog.trip` event (payload `breaker`, `reason`, `observed`, `threshold`, `details`,
     `global: false`) -> `{ newlyPaused: true }`; a second call keeps the first reason, appends nothing ->
     `newlyPaused: false`; on a page paused by the owner the owner's reason stays. `tripAllPages([alpha, beta], trip)`
     pauses both with reason `global:<trip.reason>` and `global: true`. `dryRun: true` writes nothing and reports
     what would happen. `trip.ts` and `breakers.ts` contain no `resumePage` (static check in the test).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/watchdog/breakers.test.ts test/watchdog/trip.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/watchdog/breakers.ts`:
  - `export function median(values: readonly number[]): number | null`
  - `export function evaluatePageBreakers(s: PageSignals, cfg: WatchdogConfig): BreakerCheck[]` (one per `PAGE_BREAKERS`)
  - `export function evaluateGlobalBreakers(s: GlobalSignals, cfg: WatchdogConfig): BreakerCheck[]` (`review-rejection-rate`, `guard-failure-rate`)
  - `export function metaAuthTrip(message: string): Trip` (breaker `meta-auth`, observed 1, threshold 1)
- `src/watchdog/trip.ts`:
  - `export async function tripPage(db: Db, pageId: PageId, trip: Trip, opts: { runId: RunId; dryRun?: boolean; global?: boolean }): Promise<{ newlyPaused: boolean; alreadyPaused: boolean }>`
  - `export async function tripAllPages(db: Db, pageIds: PageId[], trip: Trip, opts: { runId: RunId; dryRun?: boolean }): Promise<PageId[]>` (returns newly paused pages)
- Rules exactly as in the context pack ("watchdog config block" and "Global rate rule"). Scheduling: failures of
  both sources count. Graph: any access error whose `kind` is in `tripKinds`, or `managed` `missing` / `cannot-publish`.
- Assumption (planner): reach compares the **median** of recent posts with the trailing median. Why: one viral or
  one dead post should not trip or hide a drop; the median of 3+ posts is robust. Alternatives: trip on any single
  post below the ratio; compare means.
- Assumption (planner): "negative" = sentiment `negative` or category `abusive`, with a minimum comment count and a
  relative + absolute share. Why: small pages get few comments, and a page that is always argued about should not
  trip every day. Alternatives: absolute count only.

## Work
- [ ] Write `breakers.ts` and `trip.ts`.
- [ ] Write `test/watchdog/breakers.test.ts` and `test/watchdog/trip.test.ts` (`describe.skipIf(!hasTestDb())` for the DB part).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/watchdog/breakers.test.ts test/watchdog/trip.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Query the DB in `breakers.ts` (signals come from T-050).
- Call `resumePage` or change `page_state` other than through `setPaused`.
- Change `src/watchdog/types.ts` or the config schema (T-047); a missing field goes in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 06; pure rules + the only pausing function. Assumptions: median-based
  reach rule; negative = negative sentiment or abusive, with minimum count and relative + absolute share.
- developer 2026-12-12: added `src/watchdog/breakers.ts` (median, evaluatePageBreakers, evaluateGlobalBreakers, metaAuthTrip), `src/watchdog/trip.ts` (tripPage, tripAllPages) and the two tests. typecheck, lint, both task tests (40, DB part ran) and `agentq task tests affected --run` pass; no whole-suite line was run.
- Decisions: reach `observed` = recent/baseline median ratio and `threshold` = dropRatio (a zero baseline median is `ok`); graph `observed` = matching errors (+1 for a lost page), threshold 1; rate comparisons use a 1e-9 epsilon so `0.1 + 0.2` does not hide a trip at exactly the threshold; the event payload `reason` is the stored (prefixed) reason. Breakers trust that signals are already limited to the window (no re-filter on `at`).
- Not run (needed approval): `agentq task outcome check --file /tmp/T-049-outcome.txt`.
- Dry-run `newlyPaused: true` means "would pause". `rate` stays private (not in the Contract). Nothing left; T-050/T-052 consume these functions.
- qa 2026-12-12: read the diff against the Contract and Do not list, then wrote `test/watchdog/breakers-trip.edge.test.ts` (boundaries: minSamples 19/20, exact-threshold trips, custom config, empty/dry-run/unknown-page trip cases). Ran the 3 watchdog test files (60 passed, DB part ran), typecheck, lint and `agentq task tests affected --run`: all pass, no bug filed.
- Observations, not bugs: a global baseline rate above about 0.5 (factor 2) puts the threshold above 1, so that breaker cannot trip then (follows the rule as written); `tripAllPages` stops at the first page that throws (unknown page), leaving later pages unpaused; `tripPage` reads then writes without a transaction, so two concurrent trips on one page could both write (not exercised).
- Left to the verifier: the verify lines (typecheck, lint, vitest, `agentq task tests affected --run`) as the final gate; no whole suite was run by qa.
