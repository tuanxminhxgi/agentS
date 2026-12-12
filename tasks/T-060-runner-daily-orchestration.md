---
id: T-060
title: Add the runDaily orchestration - lock, stage order, bounded page pool, pause handling, stage events and run summary
status: doing
deps: [T-005, T-035, T-043, T-057, T-058]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/runner/daily.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-12T06:18:26.754Z
complexity: M
tier: standard
domains: []
touches:
  - src/runner/daily.ts
  - test/runner/daily.test.ts
  - test/fixtures/runner/daily/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-060 · Add the runDaily orchestration - lock, stage order, bounded page pool, pause handling, stage events and run summary

Area: daily-runner
Depends on: T-005, T-035, T-043, T-057, T-058
File: `src/runner/daily.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
One function runs the whole day in the right order, for all pages, with a bounded number in flight, and leaves a
record in `events` of every stage and of the run - so the owner (and the next run) can see where a run stopped.

## Orchestration analysis
1. End goal: `runDaily(deps, opts)` follows the run order of the context pack, never lets one page or stage stop
   the others, skips the pipeline under a global or page pause, and writes `run.daily.start`, `run.stage` and
   `run.daily.end` events; it holds the lock for the whole run and always releases it.
2. Subtasks: (a) argument checks + lock; (b) run date + previous-unfinished detection + start event; (c) stage
   wrapper (timing, throw -> `failed`, scrubbed error, `run.stage` event); (d) watchdog; (e) page pool (ingest ->
   pause checks -> pipeline); (f) analytics + digest; (g) summary + end event + release; (h) fixtures + tests.
3. Dependencies between subtasks: (a) -> (b) -> (c) -> (d) -> (e) -> (f) -> (g); (h) last. Against other tasks:
   uses only the `RunnerStages` interface (T-057), so it is tested with fake stages and does not wait for T-059.
4. What can run independently or in parallel: parallel with T-059.
5. Expertise and tools: `runBounded`, `RunLock` (T-058), `isGloballyPaused` (T-043), `localDate` (T-035),
   `getPageState`, `appendEvent`, `listGlobalEvents` (T-005), `secretValues` (T-002), vitest with `withTestDb()` and
   recording fake stages built from deferred promises.
6. Validation (`test/runner/daily.test.ts`, test DB with pages `alpha-news`, `beta-tech`, `gamma-sport` seeded,
   config fixture `test/fixtures/runner/daily/config`, fake stages that record calls, injected `now`):
   - order: the recorded calls are `watchdog(null)`, then per page `ingest` before `pipeline`, then `analytics(null)`,
     then `digest`; pages start in key order.
   - concurrency: 6 pages, `runner.concurrency: 2` -> never more than 2 pages in flight.
   - isolation: the fake `pipeline` throws for beta -> alpha and gamma still run their pipeline, analytics and digest
     still run; report `ok: false`, beta's pipeline outcome `failed` with the error's first line; `ingest` throwing
     for alpha -> alpha's pipeline still runs; `watchdog` throwing -> pages still run, global outcome `failed`.
   - global pause (`AGENTS_PAUSE=1` in `env`): no `pipeline` call at all, each page's pipeline outcome `skipped` with
     note `global pause: AGENTS_PAUSE`; watchdog, ingest, analytics and digest still run; `report.globalPause.paused`.
   - page pause: beta paused in `page_state` (set by the fake watchdog during the run, to prove it is read after
     the watchdog) -> beta's pipeline `skipped` with note `page paused: <reason>`; alpha's runs.
   - `pageKeys: [alpha]` -> watchdog and analytics get `[alpha]`, only alpha's page stages run; an unknown key
     throws before the lock is taken.
   - lock: `deps.lock` rejects with `RunLockHeldError` -> `runDaily` rejects with it, no stage ran, no event written;
     a stage that throws -> the lock's `release` is still called once; release is called once on success.
   - events: one `run.daily.start`, one `run.stage` per stage outcome (page stages carry `page_id`), one
     `run.daily.end` whose payload matches the report summary; an error message containing a secret value from
     `env` is stored as `[REDACTED]`; no payload is longer than 4 KB per outcome.
   - unfinished previous run: seed a `run.daily.start` with no `run.daily.end` for its run id plus a `run.stage`
     (`pipeline`) of it -> `report.previousUnfinished = { runId, lastStage: 'pipeline', startedAt }`; a finished
     previous run -> `null`.
   - `runDate` = `localDate(now, app.timezone)` taken once at the start (an injected `now` that crosses midnight
     during the run does not change it); every stage gets the same `ctx.runId` / `ctx.runDate` / `ctx.dryRun`.
   - `test/db/query-boundary.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/runner/daily.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/runner/daily.ts`:
  - `export interface DailyRunDeps { db: Db; app: AppConfig; profiles: LoadedConfig['pages']; stages: RunnerStages; env: NodeJS.ProcessEnv; now: () => Date; lock: () => Promise<RunLock>; runId?: RunId; logger?: Logger; pageState?: typeof getPageState }`
  - `export async function runDaily(deps: DailyRunDeps, opts?: { pageKeys?: PageId[]; dryRun?: boolean }): Promise<DailyRunReport>`
    - throws `Error('unknown page: <key>')` before locking; rethrows `RunLockHeldError` from `deps.lock()` untouched.
    - page order = profile keys sorted; pool size `app.runner.concurrency`.
    - pipeline is skipped (`skipped`, not `failed`) when `isGloballyPaused(app, env).paused` (checked once, after the
      watchdog stage, before the pool) or when `getPageState(db, page).paused` (checked right before that page's
      pipeline stage).
    - `report.ok` = no outcome is `failed`.
  - `export function summarizeRun(report: DailyRunReport): Record<string, unknown>` - the `run.daily.end` payload
    (shape in the context pack); exported for the CLI's `--json`.
- Assumption (planner): a global pause skips only the pipeline stage; watchdog, ingest, analytics and digest still
  run. Why: the requirement asks the pause to stop the run "before any scheduling"; the other stages make no Meta
  write, and the digest is how the owner sees the paused state. Alternatives: end the whole run right after the
  watchdog.
- Assumption (planner): a failed watchdog stage does not stop the pages' pipeline. Why: pages paused earlier stay
  paused (the pause lives in the DB) and `scheduleSlot` re-checks both pauses before every Meta call; blocking all
  50 pages on a watchdog bug would stop the project silently. The failure shows in the summary, the exit code and
  the digest. Alternatives: skip every pipeline stage when the watchdog failed.
- Assumption (planner): re-running a stage that already finished today is how the run resumes; there is no stage
  ledger that skips finished stages. Why: every stage is idempotent (context pack table), so re-running is cheap
  and also picks up news and comments that arrived since; a ledger would add a second source of truth.
  Alternatives: skip stages whose `run.stage` event for today is `ok`.

## Work
- [ ] Write `daily.ts`.
- [ ] Write the fixture config, the fake-stage helpers and `test/runner/daily.test.ts` (`describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/runner/daily.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Import the stage modules (`src/ingest`, `src/pipeline/run`, `src/watchdog`) here - only `RunnerStages`,
  `isGloballyPaused` and `localDate`.
- Resume or unpause a page, or change `page_state` in any way.
- Write caption, article or comment text, or an unscrubbed error message, into an event.

## Handoff log
- planner 2026-12-11: the orchestration of requirement 07, tested with fake stages. Assumptions: global pause skips
  only the pipeline; a failed watchdog does not block pages; re-running idempotent stages is the resume mechanism.
- developer 2026-12-12: added `src/runner/daily.ts`, its test and the fixture config; all four verify commands exit 0.
  Decided: a failed `run.stage` insert (e.g. a configured page missing from `pages`) is only logged, so the run goes on;
  an unreadable page pause fails that pipeline stage; stage notes/errors are one scrubbed line of max 300 chars, and
  `counts` is emptied if a payload would pass 4 KB. T-062: without `deps.logger`, a lost stage event is silent. Nothing left.
  Denied (needs approval), so the outcome block is unchecked: `agentq task outcome check --file logs/T-060-developer-outcome.md`
- qa 2026-12-12: added 12 edge-case tests in `test/runner/daily.qa.test.ts`; 42 tests, typecheck and lint pass, no bug filed
  (`reports/T-060.qa.json`). `agentq task tests affected --run` ended without error or output. The QA tests need
  `TEST_DATABASE_URL`, else they skip. Nothing left for qa. Denied (needs approval): `agentq task tests affected`;
  also rejected, then replaced by the plain npm commands: a typecheck+lint one-liner that printed `${pipestatus[1]}`.
