---
id: T-059
title: Add the runner stage adapters over watchdog, ingest, pipeline, analytics port and digest, with dry-run safety
status: todo
deps: [T-010, T-018, T-028, T-044, T-052, T-054, T-057]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/runner/stages.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T17:02:44.769Z
complexity: M
tier: standard
domains: []
touches:
  - src/runner/stages.ts
  - test/runner/stages.test.ts
  - test/fixtures/runner/stages/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-059 · Add the runner stage adapters over watchdog, ingest, pipeline, analytics port and digest, with dry-run safety

Area: daily-runner
Depends on: T-010, T-018, T-028, T-044, T-052, T-054, T-057
File: `src/runner/stages.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
The orchestrator (T-060) only knows the five-method `RunnerStages` interface. This task maps each method onto the
real module and is the single place where `--dry-run` is made safe: no Meta write and no paid batch submission can
happen in a dry run, whatever a stage does.

## Orchestration analysis
1. End goal: `createDefaultStages(deps)` returns a `RunnerStages` whose methods call the real functions with the
   right deps and turn their reports into `StageResult`s; in dry-run the publisher refuses, the batch gateway is
   sequential, every page is shadow, and the watchdog neither pauses nor moderates.
2. Subtasks: (a) lazy publisher + refusing publisher; (b) watchdog adapter; (c) ingest adapter; (d) pipeline
   adapter (+ shadow profiles in dry-run); (e) analytics adapter over the port; (f) digest adapter; (g) fixtures and
   tests.
3. Dependencies between subtasks: (a) before (d); (b)-(f) independent; (g) last. Against other tasks: needs the
   finished modules of T-028, T-044, T-052, T-054 and the factories of T-010/T-018; T-060 does not need this task.
4. What can run independently or in parallel: parallel with T-058 and T-060.
5. Expertise and tools: the stage functions of the context pack, `SequentialBatchGateway`, `createMetaClient` +
   `dbPostStore`, vitest (most cases with `impl` overrides capturing the deps they receive; no DB needed except the
   digest and lazy-publisher cases, which use `withTestDb()`).
6. Validation (`test/runner/stages.test.ts`, config fixture `test/fixtures/runner/stages/config` with pages
   `alpha-news` (`autoPublish: true`) and `beta-tech`; `impl` overrides record their arguments):
   - watchdog: `pageKeys: null` -> `runWatchdog` called without `pageKeys`; `[alpha]` -> with `pageKeys: [alpha]`;
     counts `{ checked, newlyPaused, tripped, errors }` from the report; Meta pieces passed only when `meta()` returns
     a client; `meta()` returning null -> no Meta pieces and note contains `meta: skipped`.
   - **dry-run watchdog**: `dryRun: true`, `moderation: false`, no `moderator` passed.
   - ingest: `ingestPage` gets the shared fetcher, `mode: { mode: 'run' }`, the page's profile; counts
     `{ candidates, inserted, fetchErrors, triaged }`.
   - pipeline: `runPipelineForPage` gets `{ date: ctx.runDate }`, the full profiles map, `env`; counts = report
     counts; `waiting-batch > 0` -> note contains `waiting-batch`.
   - **dry-run pipeline**: the profiles map handed over has `autoPublish: false` for every page while the caller's
     map is unchanged; `batch` is a `SequentialBatchGateway` (the real batch gateway's `submitBatch` spy is never
     called); `publisher.publishPhotoPost` throws `DryRunWriteError` and `meta()` is never called.
   - lazy publisher: not dry-run, `meta()` is called only on the first `publishPhotoPost`, then reused; `meta()`
     null -> that call throws an error naming `META_SYSTEM_USER_TOKEN` (no value).
   - analytics: `analytics: null` -> `{ status: 'skipped', note: 'analytics collector not wired (requirement 05)' }`;
     a fake collector gets `now = ctx.now()`, `pageKeys`, `dryRun`; counts `{ collected, overdue, skipped }`.
   - digest: with the test DB, writes `<tmp>/<yesterday>.md` (via `cwd` = tmp and the default `outputDir`), note is
     the path relative to `cwd`, `counts.written === 1`; running it twice gives the same file.
   - `test/db/query-boundary.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/runner/stages.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/runner/stages.ts`:
  - `export interface DefaultStageDeps { db: Db; app: AppConfig; profiles: LoadedConfig['pages']; env: NodeJS.ProcessEnv; cwd: string; llm: LlmGateway; batch: LlmBatchGateway; fetcher: PageFetcher; meta: () => MetaClient | null; analytics?: AnalyticsCollector | null; logger?: Logger; impl?: Partial<{ runWatchdog: typeof runWatchdog; ingestPage: typeof ingestPage; runPipelineForPage: typeof runPipelineForPage; buildDigest: typeof buildDigest; renderDigest: typeof renderDigest; writeDigest: typeof writeDigest }> }`
  - `export function createDefaultStages(deps: DefaultStageDeps): RunnerStages` - dry-run is read from `ctx.dryRun`
    on every call; `meta()` is called at most once per stages object.
  - `export class DryRunWriteError extends Error {}`; `export function refusingPublisher(): MetaPublisher`.
  - `export const ANALYTICS_NOT_WIRED_NOTE = 'analytics collector not wired (requirement 05)'`.
- A stage adapter throws whatever the module throws (T-060 turns it into `failed`); it never catches and hides an
  error. It returns `skipped` only for the analytics port being absent.
- Assumption (planner): the analytics stage is a port (`AnalyticsCollector`, T-057) with no default collector.
  Why: requirement 05 is not planned yet (priority low); the runner must not invent its tables or Meta calls.
  Requirement 05's planner plugs its collector in here and in T-062's CLI factory. Alternatives: wait with all of
  requirement 07 until 05 is built; raise requirement 05's priority.
- Assumption (planner): in dry-run the watchdog runs with `dryRun: true` and `moderation: false`. Why: hiding a
  comment is a Meta write and pausing a page changes tomorrow's behaviour; a dry run should only show what would
  happen. Alternatives: classify comments without hiding (still spends LLM calls for nothing visible).

## Work
- [ ] Write `stages.ts`.
- [ ] Write the config fixture and `test/runner/stages.test.ts` (DB cases `describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/runner/stages.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour in `src/ingest/**`, `src/pipeline/**`, `src/watchdog/**`, `src/meta/**` or `src/llm/**`; a bug
  there goes in the Handoff log.
- Build anything of requirement 05 (collector, tables, playbook).
- Put caption, article or comment text into a `StageResult` note.

## Handoff log
- planner 2026-12-11: the only runner task that imports the stage modules. Assumptions: analytics is a port until
  requirement 05; dry-run watchdog = `dryRun` + no moderation.
