---
id: T-062
title: Add the run:daily CLI command and the runner module exports
status: todo
deps: [T-055, T-059, T-060]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/run-daily-command.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-11T01:28:27.865Z
complexity: M
tier: standard
domains: []
touches:
  - src/cli/commands/run-daily.ts
  - src/cli/commands/index.ts
  - src/runner/index.ts
  - test/cli/run-daily-command.test.ts
  - test/fixtures/runner/cli/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-062 · Add the run:daily CLI command and the runner module exports

Area: daily-runner
Depends on: T-055, T-059, T-060
File: `src/cli/commands/run-daily.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
The owner (and the systemd timer of T-063) runs the whole day with one command:
`npm run cli -- run:daily [--page <key>] [--dry-run]`. It prints a short summary a person can read in the journal,
and a second run while one is going exits at once with a clear message.

## Orchestration analysis
1. End goal: `run:daily` builds the real deps, runs `runDaily`, prints the summary, exits with the right code, and
   always releases the lock (also on Ctrl-C / SIGTERM); it is registered; `src/runner/index.ts` exports the runner API.
2. Subtasks: (a) argument parsing; (b) deps factories (config, DB, LLM, batch, fetcher, lazy Meta, lock path,
   analytics port = none); (c) signal handling; (d) output lines and `--json`; (e) exit codes; (f) registry;
   (g) `index.ts`; (h) fixtures + tests.
3. Dependencies between subtasks: (a)-(e) in order; (f), (g) independent; (h) last. Against other tasks: the CLI
   registry is edited by T-001, T-009, T-018, T-029, T-045, T-055 before this one and by T-063 after it - this task
   comes after T-055 (registry chain in the context pack).
4. What can run independently or in parallel: parallel with T-061.
5. Expertise and tools: the CLI pattern of T-045/T-055 (`create<Area>Commands(deps?)`), `loadConfig`, `createDb`,
   `createLlmGateway`, `createLlmBatchGateway`, `createPoliteFetcher`, `createMetaClient`, `acquireRunLock` /
   `defaultLockPath` (T-058), `createDefaultStages` (T-059), `runDaily` / `summarizeRun` (T-060), vitest.
6. Validation (`test/cli/run-daily-command.test.ts`; `createRunDailyCommands({ openDb, llm, batch, fetcher, meta,
   now, runDaily, lock })` with an injected `runDaily` returning canned reports unless a case needs the DB; config
   from `test/fixtures/runner/cli/config`; captured `io`):
   - a canned ok report prints `run <id> date <D>` first, one line per global stage (`watchdog: ok - ...`), one line
     per page (`alpha-news: ingest ok (inserted 3) | pipeline ok (scheduled 2, dropped 0, ...)`), then
     `summary: 3 pages, 3 ok, 0 failed`; exit 0.
   - a report with beta's pipeline `failed` prints `beta-tech: ... pipeline FAILED <error>` and exits 1.
   - `previousUnfinished` set -> a line `previous run <id> did not finish (last stage: pipeline) - continuing`.
   - `--dry-run` -> `runDaily` receives `dryRun: true`; the first line ends with `(dry-run)`.
   - `--page alpha-news --page beta-tech` -> `pageKeys` = both; an unknown key -> exit 2, no lock taken.
   - lock held (`lock` rejects with `RunLockHeldError`) -> `err` line `another run:daily is running (pid ..., started
     ...); exiting`, exit `LOCK_HELD_EXIT_CODE` (75), the DB is not opened.
   - `--json` prints one JSON object = `summarizeRun(report)` plus `pages` details, nothing else on `out`.
   - the lock is released when `runDaily` throws (exit 1) and when the injected signal hook fires (exit 130 for
     SIGINT, 143 for SIGTERM); signal listeners are removed at the end (no listener leak across test runs).
   - default lock path: `app.runner.lockFile` (relative -> resolved against `io.cwd`), else
     `defaultLockPath(io.cwd, io.env)`.
   - missing `DATABASE_URL` -> exit 2 naming the variable, never a value; unknown option -> exit 2 with usage.
   - no captured line contains a token, key, the full `DATABASE_URL`, caption or article text.
   - `src/runner/index.ts` exports `runDaily`, `summarizeRun`, `createDefaultStages`, `acquireRunLock`,
     `defaultLockPath`, `RunLockHeldError`, `runBounded` and the types (checked by importing them in the test).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/cli/run-daily-command.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/cli/commands/run-daily.ts`:
  - `export function createRunDailyCommands(deps?: { openDb?: (io: CliIo) => Db | null; llm?: (app: AppConfig, db: Db, io: CliIo) => LlmGateway; batch?: (app: AppConfig, db: Db, io: CliIo) => LlmBatchGateway; fetcher?: (app: AppConfig, io: CliIo) => PageFetcher; meta?: (app: AppConfig, io: CliIo) => MetaClient | null; analytics?: (app: AppConfig, db: Db, io: CliIo) => AnalyticsCollector | null; lock?: (path: string) => Promise<RunLock>; now?: () => Date; runDaily?: typeof runDaily; onSignal?: (handler: (signal: 'SIGINT' | 'SIGTERM') => void) => () => void }): Record<'run:daily', CliCommand>`
    (defaults: `meta` returns null when `META_SYSTEM_USER_TOKEN` is unset, else `createMetaClient({ config: app.meta,
    env: io.env })`, called lazily by the stages; `analytics` returns null - requirement 05 replaces this default).
  - `run:daily [--page <key>]... [--dry-run] [--config-dir <path>] [--json]`; one `newRunId()` per invocation.
  - Order: parse args -> load config -> validate page keys -> take the lock -> open the DB -> build deps -> `runDaily`
    -> print -> destroy DB -> release lock (in `finally`).
  - Exit codes: 0 ok; 1 any stage `failed`, config error, or a deps factory threw; 2 bad arguments / missing
    `DATABASE_URL`; 75 lock held; 130 / 143 interrupted.
  - `export const runDailyCommands = createRunDailyCommands()`.
- `src/cli/commands/index.ts`: add the `run:daily` entry from `runDailyCommands`. Nothing else changes there.
- `src/runner/index.ts` (new): the re-exports listed in the analysis.
- Assumption (planner): a held lock exits 75 (EX_TEMPFAIL) instead of 1. Why: a timer firing while the owner runs
  the command by hand is not a failure; T-063's unit lists 75 in `SuccessExitStatus`, so the journal does not show
  a failed unit, while a script can still tell it apart from success. Alternatives: exit 1; exit 0.
- Assumption (planner): the lock is taken before the DB is opened. Why: a second run must exit without touching the
  DB or the LLM. Alternatives: take it after config + DB checks.

## Work
- [ ] Write `src/cli/commands/run-daily.ts`, register it, write `src/runner/index.ts`.
- [ ] Write the CLI fixtures and `test/cli/run-daily-command.test.ts` (DB cases `describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/cli/run-daily-command.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour in `src/runner/{daily,stages,lock,pool}.ts`, `src/ingest/**`, `src/pipeline/**`,
  `src/watchdog/**`, `src/meta/**` or `src/llm/**`; a bug goes in the Handoff log.
- Print tokens, keys, the full `DATABASE_URL`, captions, article or comment text.
- Add the `schedule:*` commands (T-063).

## Handoff log
- planner 2026-12-11: the entry point of requirement 07; registry chain after T-055, before T-063. Assumptions:
  lock held -> exit 75; lock before DB.
