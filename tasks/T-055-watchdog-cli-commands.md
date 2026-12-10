---
id: T-055
title: Add the watchdog:run, digest:build, page:pause, page:resume and audit:score CLI commands and the watchdog module exports
status: todo
deps: [T-010, T-018, T-045, T-052, T-053, T-054]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/watchdog-commands.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:58:43.703Z
complexity: M
tier: standard
domains: []
touches:
  - src/cli/commands/watchdog.ts
  - src/cli/commands/index.ts
  - src/watchdog/index.ts
  - test/cli/watchdog-commands.test.ts
  - test/fixtures/watchdog/cli/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-055 · Add the watchdog:run, digest:build, page:pause, page:resume and audit:score CLI commands and the watchdog module exports

Area: watchdog
Depends on: T-010, T-018, T-045, T-052, T-053, T-054
File: `src/cli/commands/watchdog.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
The owner needs to run the watchdog, build the digest, pause or resume a page by hand, and record audit scores from
the command line. Resuming is always a human action, so `page:resume` is the only place in the code that un-pauses.

## Orchestration analysis
1. End goal: the five commands work, are registered, and are tested against the test DB with fakes;
   `src/watchdog/index.ts` exports the module's public API.
2. Subtasks: (a) `src/cli/commands/watchdog.ts` (args, config, DB, LLM gateway, Meta client pieces, output, exit
   codes); (b) registry; (c) `index.ts`; (d) fixtures; (e) tests.
3. Dependencies between subtasks: (a) before (b); (c) independent; (d) before (e). Against other tasks: the CLI
   registry is also edited by T-001, T-009, T-018, T-029 and T-045, so this task comes after T-045 (the last of that
   chain). It is the only task of requirement 06 that touches the registry and `src/watchdog/index.ts`.
4. What can run independently or in parallel: nothing else of requirement 06 (T-056 documents this).
5. Expertise and tools: the CLI pattern of `doctor` / `meta:*` / `pipeline:*` (T-009, T-018, T-045), `loadConfig`,
   `createDb`, `createLlmGateway` (T-010), `createMetaClient` (T-018: `pages.list`, `reader.listComments`,
   `moderator`), `setPaused` / `resumePage` / `appendEvent` (T-005), vitest.
6. Validation (`createWatchdogCommands({ openDb, llm, meta, now })`, config from `test/fixtures/watchdog/cli/config`,
   test DB, captured `io`):
   - `watchdog:run` with a seeded reach drop on alpha prints `alpha-news: PAUSED reach-drop: ...` and one line per
     other page (`ok` or `insufficient-data` per breaker in short form), exit 0; `--page beta-tech` checks only beta;
     `--dry-run` prints `would pause` and pauses nothing; `--no-moderation` makes no comment call; the Meta pieces
     are built lazily and a missing `META_SYSTEM_USER_TOKEN` makes the run continue with probe and moderation skipped
     and a `meta: skipped (META_SYSTEM_USER_TOKEN not set)` line, exit 0.
   - `digest:build --date 2026-12-09 --out-dir <tmp>` writes `<tmp>/2026-12-09.md` and prints the path; without
     `--date` it builds yesterday (from `now`); a bad date exits 2.
   - `page:pause alpha-news spam wave` pauses alpha with reason `owner: spam wave` and appends `page.paused`
     (`by: 'owner'`); already paused -> prints the current reason, changes nothing, exit 0; no reason -> exit 2.
   - `page:resume alpha-news` resumes and appends `page.resumed`; not paused -> `not paused`, exit 0.
     `page:resume --all-global` resumes only pages whose reason starts with `global:`, lists them, and appends one
     `watchdog.global-resume` event; a page paused for `reach-drop` stays paused.
   - `audit:score 12 4 good hook` stores the score and prints `post 12 (alpha-news): 4/5`; score `7` or `x`, an
     unknown post -> exit 2 with a message.
   - exit 2 with a usage message for an unknown page key, a missing `DATABASE_URL` (the message names the variable,
     never a value), unknown options.
   - no captured line contains a token, key, the full `DATABASE_URL` or comment text.
   - `src/watchdog/index.ts` exports `runWatchdog`, `buildDigest`, `renderDigest`, `writeDigest`, `pickAuditSample`,
     `recordAuditScore`, `buildCalibrationReport`, `moderatePage`, `evaluatePageBreakers`, `evaluateGlobalBreakers`,
     and the types (checked by importing them in the test).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/cli/watchdog-commands.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/cli/commands/watchdog.ts`:
  - `export function createWatchdogCommands(deps?: { openDb?: (io: CliIo) => Db | null; llm?: (app: AppConfig, db: Db, io: CliIo) => LlmGateway; meta?: (app: AppConfig, io: CliIo) => Pick<MetaClient, 'pages' | 'reader' | 'moderator'> | null; now?: () => Date }): Record<'watchdog:run' | 'digest:build' | 'page:pause' | 'page:resume' | 'audit:score', CliCommand>`
  - `watchdog:run [--page <key>] [--dry-run] [--no-moderation] [--config-dir <path>] [--json]` - one `newRunId()`.
  - `digest:build [--date <YYYY-MM-DD>] [--out-dir <path>] [--config-dir <path>]` (default out dir
    `<cwd>/<watchdog.digest.outputDir>`).
  - `page:pause <key> <reason...>` (reason stored as `owner: <reason>`), `page:resume (<key> | --all-global)`,
    `audit:score <postId> <1-5> [note...]`.
  - Exit codes: 0 ok (trips are normal results); 1 runtime error (a page error in `watchdog:run`, config error, LLM
    gateway could not be built); 2 bad arguments.
  - `export const watchdogCommands = createWatchdogCommands()`.
- `src/cli/commands/index.ts`: add the five entries from `watchdogCommands`. Nothing else changes there.
- `src/watchdog/index.ts`: replaces the T-001 placeholder with the re-exports listed in the analysis.
- Assumption (planner): `page:resume --all-global` in addition to `page:resume <key>`. Why: the global breaker
  pauses all 50 pages, and resuming them one by one invites mistakes; the flag resumes only global pauses, so a page
  stopped for its own reason stays stopped. It is still a human action. Alternatives: only `page:resume <key>`.
- Assumption (planner): without Meta credentials `watchdog:run` still runs the DB-based breakers. Why: a broken token
  must not also silence the breakers. Alternatives: fail the whole run.

## Work
- [ ] Write `src/cli/commands/watchdog.ts`, register it, write `src/watchdog/index.ts`.
- [ ] Write the CLI fixtures and `test/cli/watchdog-commands.test.ts` (DB cases `describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/cli/watchdog-commands.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour in `src/watchdog/*.ts` files of T-049..T-054, `src/meta/**` or `src/llm/**`; a bug goes in the
  Handoff log.
- Give `watchdog:run` a way to resume pages, or any command that posts.
- Print tokens, keys, the full `DATABASE_URL`, or comment text.

## Handoff log
- planner 2026-12-10: split from requirement 06; the only task of it that edits the CLI registry, after T-045.
  Assumptions: `page:resume --all-global`; the DB breakers run without Meta credentials.
