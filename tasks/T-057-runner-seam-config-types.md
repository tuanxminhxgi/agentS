---
id: T-057
title: Add the daily-runner seam - the runner config block and the shared runner types
status: doing
deps: [T-002, T-003, T-004]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config-runner.test.ts test/runner/types.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T01:25:25.662Z
complexity: S
tier: standard
domains: []
touches:
  - src/core/config/app-schema.ts
  - config/app.yaml
  - src/runner/types.ts
  - test/core/config-runner.test.ts
  - test/runner/types.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-057 · Add the daily-runner seam - the runner config block and the shared runner types

Area: daily-runner
Depends on: T-002, T-003, T-004
File: `src/runner/types.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
Every later task of requirement 07 needs the same config keys and types. Putting them in one small task first means
`app-schema.ts` / `config/app.yaml` (already shared by six open tasks) are edited once for this requirement, and the
other runner tasks can run in parallel without touching them.

## Orchestration analysis
1. End goal: `app.runner` parses with the defaults and bounds of the context pack; `src/runner/types.ts` exports the
   types and constants of the context pack exactly.
2. Subtasks: (a) `runner` block in `app-schema.ts`; (b) the commented block in `config/app.yaml`; (c) `types.ts`;
   (d) tests.
3. Dependencies between subtasks: (a) before (b) and (d); (c) independent. Against other tasks: this is the seam -
   T-058..T-063 depend on it and do not list `app-schema.ts` or `config/app.yaml`.
4. What can run independently or in parallel: (a)/(b) and (c). T-058 does not need this task.
5. Expertise and tools: zod v4 (`.prefault({})` for nested defaults, strict objects), the existing schema style of
   the `pipeline` / `watchdog` blocks, vitest.
6. Validation: two unit tests, no DB -
   - `test/core/config-runner.test.ts`: an `app.yaml` without `runner` gives `{ concurrency: 4, lockFile: null,
     schedule: { times: ['05:30'], unitName: 'agents-daily' } }`; `concurrency: 0` and `17` fail with a message that
     names `runner.concurrency`; `times: ['5:30']`, `['24:00']`, `[]` and 7 entries fail; `unitName: 'Agents Daily'`
     fails; an unknown key `runner.foo` fails (strict); the repo's own `config/app.yaml` still loads.
   - `test/runner/types.test.ts`: `RUN_STAGES` order is `watchdog, ingest, pipeline, analytics, digest`;
     `PAGE_STAGES` is `ingest, pipeline`; `RUNNER_EVENTS` values; `LOCK_HELD_EXIT_CODE === 75`; a type-level check
     (`expectTypeOf`) that `RunnerStages` has the five methods.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config-runner.test.ts test/runner/types.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/core/config/app-schema.ts`: a strict `runner` object (table "runner config block" in the context pack), added
  to the app schema with `.prefault({})`; `AppConfig['runner']` is inferred. Nothing else in the file changes.
- `config/app.yaml`: a commented `runner:` block showing every key with its default.
- `src/runner/types.ts`: exactly the block "Shared runner types" of the context pack (imports `PageId`, `RunId` from
  `src/core/ids.ts`, `Logger` from `src/core/logger.ts`, `Db` from `src/db`, `AppConfig` / `LoadedConfig` from the
  config module - type-only imports).
- Assumption (planner): default run time `05:30` in `app.timezone`, one run per day. Why: before the usual morning
  posting windows, so the day's slots are still in the future; Facebook's scheduled posts do the publishing, so one
  run is enough. Alternatives: several runs per day (the key already accepts up to 6 times).
- Assumption (planner): default concurrency 4. Why: LLM calls dominate the run and the polite fetcher serialises per
  host anyway; 4 keeps a laptop responsive. Alternatives: 1 (fully sequential), 8.

## Work
- [ ] Add the `runner` block to `app-schema.ts` and `config/app.yaml`.
- [ ] Write `src/runner/types.ts`.
- [ ] Write both tests; run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/core/config-runner.test.ts test/runner/types.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change any other config block or any existing default.
- Add runtime code to `types.ts` beyond the constants listed.

## Handoff log
- planner 2026-12-11: seam task of requirement 07 (the only one that edits `app-schema.ts` / `config/app.yaml`).
  Assumptions: default run time 05:30 local; concurrency 4.
- developer 2026-12-11: added the strict `runner` block (`app-schema.ts`, `config/app.yaml`), `src/runner/types.ts` and the two
  tests. `typecheck`, `lint` and the 16 new tests pass; `agentq task tests affected --run` exited without output. `Db` is
  imported from `src/db/connection.js` (no `src/db` index exists). Nothing left; T-058..T-063 import these types.
  Denied (needs approval), so the outcome block was not checked:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-057 && agentq task outcome check --file /tmp/T-057-outcome.md; git status --short`
- qa 2026-12-11: read the diff against the contract and context pack (static only); no defect seen. `reports/T-057.qa.json` is `ok: false` because nothing was run.
  Denied (needs approval for the `echo` part), so I stopped without retrying or writing tests:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-057 && npx vitest run test/core/config-runner.test.ts test/runner/types.test.ts 2>&1; npm run typecheck 2>&1; npm run lint 2>&1; agentq task tests affected --run 2>&1; echo "exit $?"`
  Left: all four `verify:` lines and the extra edge-case tests (`unitName` 40/41 characters, empty `lockFile`, unknown key under `runner.schedule`).
