---
id: T-052
title: Add the watchdog run - managed-pages probe, per-page breakers, moderation and the global breaker, with seeded end-to-end tests
status: todo
deps: [T-014, T-049, T-050, T-051]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/watchdog/run.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:58:43.685Z
complexity: M
tier: standard
domains: []
touches:
  - src/watchdog/run.ts
  - test/watchdog/run.test.ts
  - test/fixtures/watchdog/run/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-052 · Add the watchdog run - managed-pages probe, per-page breakers, moderation and the global breaker, with seeded end-to-end tests

Area: watchdog
Depends on: T-014, T-049, T-050, T-051
File: `src/watchdog/run.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
One call checks every page: is the page still ours to post on, is anything going wrong, are there scam comments to
hide, and is the whole system drifting. It is what `watchdog:run` (T-055) and the daily runner (requirement 07) call,
and it carries the requirement's "seeded data for each breaker" acceptance tests end to end.

## Orchestration analysis
1. End goal: `runWatchdog(deps, opts)` returns a `WatchdogReport`; tripped pages are paused with a reason, others are
   untouched, one `watchdog.run` event summarises the run.
2. Subtasks: (a) probe (`listManagedPages` -> `ManagedStatus` per profile; a `MetaAuthError` -> global `meta-auth`
   trip); (b) per-page loop: signals -> set `managed` -> evaluate -> trip -> moderation; (c) global: signals ->
   evaluate -> `tripAllPages`; (d) summary event; (e) fixtures + tests.
3. Dependencies between subtasks: (a) before (b); (c) after (b); (d) last; (e) after all.
4. What can run independently or in parallel: T-053, T-054 run in parallel with it.
5. Expertise and tools: T-049..T-051 functions, `ManagedPage` (T-014), `MetaAuthError` (T-012), `FakeLlmGateway`,
   vitest with `withTestDb()`, `recordSlotOutcome` (T-044) to seed slot events.
6. Validation (test DB; config fixture with pages `alpha-news`, `beta-tech`, `gamma-life`; seeded data; injected
   `now`; fakes for `managedPages`, `listComments`, `hideComment`):
   - **each breaker, end to end**: seeded reach drop on alpha -> alpha paused, reason starts `reach-drop:`, beta and
     gamma not paused; the same data with recent reach above the ratio -> nothing paused. Same pair of cases for a
     `restricted` publish-error (`graph-access`), a managed page missing from the probe (`graph-access`), a negative
     comment spike (`negative-comments`) and 3 scheduling failures (`scheduling-failures`).
   - **global**: seeded reviews with a rejection spike across pages -> every page paused with a `global:` reason and
     `report.global.pausedPages` lists them; below the rule -> none. The probe throwing `MetaAuthError` -> global
     `meta-auth` trip, all pages paused.
   - an owner-paused page keeps its reason; a page tripped twice reports `alreadyPaused`.
   - **never resumes**: a page paused by a breaker whose data is healthy again stays paused after the run.
   - moderation runs for every page, paused ones too; `moderation: false` skips it (summary `null`).
   - `managedPages` not given -> `managed: 'unknown'`, no graph trip from the probe.
   - `collectPageSignals` throwing for beta (injected) -> beta report has `error`, alpha and gamma still checked,
     the run returns normally.
   - `dryRun: true` -> the report shows the trips, nothing is paused, no hide call, no `watchdog.trip` event.
   - `pageKeys: ['alpha-news']` checks and moderates only alpha, and with the global rejection spike seeded no page
     is paused by the global breaker (it is not evaluated on a partial run).
   - one `watchdog.run` global event with counts per breaker status and the paused pages, no comment text.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/watchdog/run.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/watchdog/run.ts`:
  - `export interface WatchdogDeps { db: Db; app: AppConfig; profiles: LoadedConfig['pages']; llm: LlmGateway; runId: RunId; now: () => Date; managedPages?: () => Promise<ManagedPage[]>; listComments?: ModerationDeps['listComments']; moderator?: Pick<MetaModerator, 'hideComment'>; logger?: Logger; signals?: { page: typeof collectPageSignals; global: typeof collectGlobalSignals } }`
  - `export async function runWatchdog(deps: WatchdogDeps, opts?: { pageKeys?: PageId[]; dryRun?: boolean; moderation?: boolean }): Promise<WatchdogReport>`
- Pages are the configured profiles in key order, sequential; a profile without a `pages` row is reported with
  `error: 'page not synced'` and skipped. Moderation needs `listComments` and `moderator`; without them it is skipped.
- With `pageKeys`, only those pages are checked and moderated; the global breaker is evaluated only when `pageKeys`
  is not given (a partial run never pauses every page).
- `ManagedStatus`: profile's `facebookPageId` not in the probe result -> `missing`; present with `canPublish: false`
  -> `cannot-publish`; else `ok`. Any probe error other than `MetaAuthError` -> `unknown` for all pages, logged.
- Assumption (planner): moderation also runs on paused pages. Why: spam keeps arriving while a page is paused.
  Alternatives: skip paused pages entirely.
- Assumption (planner): a partial run (`--page`) skips the global breaker. Why: one page's data cannot judge the
  whole system, and a partial run should not pause 49 other pages. Alternatives: always evaluate the global breaker.

## Work
- [ ] Write `run.ts`.
- [ ] Write the config fixture and seed helpers under `test/fixtures/watchdog/run/` and `test/watchdog/run.test.ts`
      (`describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/watchdog/run.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Call `resumePage`, a publisher, or `unhideComment`.
- Change behaviour in T-049..T-051 files; a bug there goes in the Handoff log or a bug file.
- Edit `src/watchdog/index.ts` or the CLI registry (T-055).

## Handoff log
- planner 2026-12-10: the integrating library task of the breakers; carries the per-breaker and global acceptance
  tests on seeded data. Assumptions: moderation runs on paused pages; partial runs skip the global breaker.
