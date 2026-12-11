---
id: T-076
title: Add the analytics:collect, analytics:report and playbook:show commands, plug the analytics collector into run:daily, and export the analytics API
status: todo
deps: [T-062, T-063, T-072, T-073, T-075]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/analytics-commands.test.ts test/cli/run-daily-command.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-11T10:56:41.970Z
complexity: M
tier: standard
domains: []
touches:
  - src/cli/commands/analytics.ts
  - src/cli/commands/index.ts
  - src/cli/commands/run-daily.ts
  - src/analytics/index.ts
  - test/cli/analytics-commands.test.ts
  - test/cli/run-daily-command.test.ts
  - test/fixtures/analytics/cli/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-076 · Add the analytics:collect, analytics:report and playbook:show commands, plug the analytics collector into run:daily, and export the analytics API

Area: analytics-feedback
Depends on: T-062, T-063, T-072, T-073, T-075
File: `src/cli/commands/analytics.ts`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
The owner can collect metrics by hand, read a page's analytics report and see its playbook from the CLI. `run:daily`
collects metrics and refreshes due playbooks every day, so the feedback loop closes without anyone starting it.

## Orchestration analysis
1. End goal: three registered commands; `run:daily`'s default `analytics` factory returns
   `createAnalyticsCollector(...)` instead of null; `src/analytics/index.ts` exports the public API.
2. Subtasks: (a) `createAnalyticsCommands` with `analytics:collect`, `analytics:report`, `playbook:show`;
   (b) register them in `index.ts`; (c) replace the `analytics` default in `run-daily.ts`; (d) `src/analytics/index.ts`;
   (e) fixtures + tests.
3. Dependencies between subtasks: (a) and (d) first; (b), (c) after; (e) last. Against other tasks: `run-daily.ts`
   (T-062) and the registry (T-063 is the last task before this one in the `index.ts` chain) must be merged; needs
   `collectPages` (T-072), `aggregatePage` / `renderReport` (T-073), `createAnalyticsCollector` / `runAnalyst` (T-075).
4. What can run independently or in parallel: after T-075; T-077 (docs) needs this. It shares `index.ts` and
   `run-daily.ts` with the runner tasks, so it must not run alongside another task that claims them.
5. Expertise and tools: the CLI pattern of T-018 / T-045 / T-055 (`create<X>Commands(deps?)`, injected `openDb`,
   `llm`, `meta`, `now`; captured `io`), `createMetaClient` (T-018), `createLlmGateway` (T-007), vitest with
   `withTestDb()`.
6. Validation (`test/cli/analytics-commands.test.ts`; test DB seeded through the repositories; config from
   `test/fixtures/analytics/cli/config` with `alpha-news` and `beta-tech`; fake meta reader and fake LLM injected):
   - `analytics:collect` -> one line per page (`alpha-news: collected 2 (overdue 1), deleted 0, errors 0, snapshots
     3`) and a summary line; exit 0. `--page alpha-news` touches alpha only; an unknown key -> exit 2.
     `--dry-run` -> no reader call and no row; the first line ends with `(dry-run)`.
     `--analyst` also runs the analyst for due pages (`alpha-news: playbook v1 created`); `--force-analyst` ignores
     the interval. Missing `META_SYSTEM_USER_TOKEN` -> exit 2 naming the variable (never a value).
   - `analytics:report --page alpha-news` prints `renderReport(aggregatePage(...))`; `--json` prints the
     `PageAggregates` JSON only; a page without metrics prints the header with `0` posts and exits 0; `--page` is
     required (exit 2 with usage when missing).
   - `playbook:show --page alpha-news` prints the latest version (version, created at, model, prompt version,
     summary, do more / do less, experiments); `--version 1` prints that version; an unknown version -> exit 1
     `no playbook version 3 for alpha-news`; no playbook -> `no playbook yet - the profile playbook is used` and exit 0.
     `--json` prints the stored row's content plus metadata.
   - **run:daily**: in `test/cli/run-daily-command.test.ts`, the default `analytics` factory now returns a collector.
     With the injected `meta` returning null it reports `meta: skipped`. With `--dry-run` it makes no LLM call. The
     existing T-062 cases still pass unchanged (they inject `analytics` or `runDaily`).
   - `src/analytics/index.ts` exports `collectPages`, `aggregatePage`, `renderReport`, `runAnalyst`,
     `createAnalyticsCollector`, `dbPlaybookProvider`, `PlaybookDocumentSchema` and the types (checked by importing
     them in the test).
   - no captured line contains a token, the full `DATABASE_URL`, caption, article or comment text.
   - `node dist/cli/main.js --help` lists the three commands (or the registry test of `test/cli/main.test.ts` still
     passes with the new names).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/cli/analytics-commands.test.ts test/cli/run-daily-command.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/cli/commands/analytics.ts`:
  - `export function createAnalyticsCommands(deps?: { openDb?: (io: CliIo) => Db | null; llm?: (app: AppConfig, db: Db, io: CliIo) => LlmGateway; reader?: (app: AppConfig, io: CliIo) => AnalyticsReader | null; now?: () => Date }): Record<'analytics:collect' | 'analytics:report' | 'playbook:show', CliCommand>`
  - `analytics:collect [--page <key>]... [--dry-run] [--analyst] [--force-analyst] [--config-dir <path>] [--json]`
  - `analytics:report --page <key> [--config-dir <path>] [--json]`
  - `playbook:show --page <key> [--version <n>] [--config-dir <path>] [--json]`
  - Exit codes like T-062: 0 ok; 1 a page failed or a config error; 2 bad arguments / missing env variable.
  - `export const analyticsCommands = createAnalyticsCommands()`.
- `src/cli/commands/run-daily.ts`: only the default of the `analytics` factory changes, to
  `(app, db, io) => createAnalyticsCollector({ reader: () => <the meta default>?.reader ?? null, llm: () => <the llm default>(app, db, io) })`.
  The factories are called lazily, at most once per run. Nothing else in the file changes.
- `src/cli/commands/index.ts`: add the three entries from `analyticsCommands`. Nothing else changes there.
- `src/analytics/index.ts`: replaces T-001's `export {};` with the re-exports listed in the analysis.
- Assumption (planner): `analytics:collect` runs the analyst only with `--analyst`. Why: a manual collect should not
  spend LLM calls by surprise; the daily run does both. Alternatives: always run the analyst when due.

## Work
- [ ] Write `analytics.ts`, register it, write `src/analytics/index.ts`.
- [ ] Change the `analytics` default in `run-daily.ts` and add the cases to `test/cli/run-daily-command.test.ts`.
- [ ] Write fixtures and `test/cli/analytics-commands.test.ts` (`describe.skipIf(!hasTestDb())` for the DB cases).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/cli/analytics-commands.test.ts test/cli/run-daily-command.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write SQL in `src/cli/**` (query boundary); use the analytics functions and repositories.
- Change `run:daily`'s output format, exit codes or the stage order (T-060 / T-062).
- Edit `src/runner/**` or `src/analytics/*.ts` other than `index.ts`.
- Print caption, article or comment text, a token or `DATABASE_URL`.

## Handoff log
- planner 2026-12-11: split from requirement 05; the feature becomes reachable here (no dev flag exists, see the
  context pack). `test/cli/run-daily-command.test.ts` is T-062's file: this task only adds cases to it. Assumption:
  manual collect runs the analyst only with `--analyst`.
- touches-check: added 0 file(s): none
