---
id: T-045
title: Add the pipeline:run, review:list, review:show and review:approve CLI commands
status: todo
deps: [T-029, T-044]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/pipeline-commands.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:41:34.852Z
complexity: M
tier: standard
domains: []
touches:
  - src/cli/commands/pipeline.ts
  - src/cli/commands/index.ts
  - test/cli/pipeline-commands.test.ts
  - test/fixtures/pipeline/cli/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-045 · Add the pipeline:run, review:list, review:show and review:approve CLI commands

Area: content-pipeline
Depends on: T-029, T-044
File: `src/cli/commands/pipeline.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
The owner needs one command to run the pipeline for one page or all pages, and a small review queue for pages in
shadow mode (`autoPublish: false`): list the drafts waiting, read one, approve it so it is scheduled.

## Orchestration analysis
1. End goal: `npm run cli -- pipeline:run --page <key> | --all`, `review:list`, `review:show`, `review:approve`
   work, are registered, and are tested against the test DB with a fake LLM and a recording publisher.
2. Subtasks: (a) `src/cli/commands/pipeline.ts` (args, config, DB, gateways, Meta publisher, page loop, output,
   exit codes); (b) registration in `src/cli/commands/index.ts`; (c) CLI fixtures; (d) tests.
3. Dependencies between subtasks: (a) before (b); (c) before (d). Against other tasks: it edits the CLI registry,
   which T-009, T-018 and T-029 also edit, so it comes after T-029 (the last of that chain). It uses
   `runPipelineForPage`, `approveSlot`, `recordSlotOutcome` from T-044 and the repositories from T-034. It is the
   only task of requirement 04 that touches the registry.
4. What can run independently or in parallel: T-041; nothing else of requirement 04 (T-046 documents this).
5. Expertise and tools: the CLI pattern of `doctor` / `meta:*` / `ingest:*` (T-009, T-018, T-029), `loadConfig`,
   `createDb`, `createLlmGateway`, `createLlmBatchGateway`, `createMetaClient(...).publisher(dbPostStore(db))`,
   `createStockProvider`, `createAiProvider`, `FakeLlmGateway`, `SequentialBatchGateway`, vitest.
6. Validation (`createPipelineCommands({ openDb, llm, batch, publisher, now, sleep, runPage })`, config from
   `test/fixtures/pipeline/cli/config`, test DB, captured `io`):
   - **acceptance**: `pipeline:run --page alpha-news` prints `alpha-news: scheduled 2, dropped 1, ...`, exit 0; the
     same command again prints `scheduled 0 new` (counts from the report) and makes no publisher call.
   - `pipeline:run --all` runs both fixture pages in key order; an injected `runPage` that throws for `beta-tech`
     -> alpha still runs, `beta-tech: FAIL <message>`, exit 1.
   - `--dry-run`: every page treated as shadow for this run, the Meta client is never built (no token needed),
     0 publisher calls; drafts are stored as `awaiting-approval`.
   - `AGENTS_PAUSE=1` -> prints `paused (AGENTS_PAUSE)`, 0 LLM and 0 publisher calls, exit 0.
   - `review:list --page beta-tech` (shadow page) lists `<page>/<draftId>  <slot time>  <score>  <first 60 chars of the hook>`;
     without `--page` it loops over the configured pages one by one (no cross-page query).
   - `review:show beta-tech/<draftId>` prints the caption, hashtags, image path, guard report, latest review
     (score + issues) and the source URL; an id of another page -> exit 2 `not found` (page isolation).
   - `review:approve beta-tech/<draftId>` schedules it (1 publisher call at the slot time, or at `--at`), prints the
     fbPostId; approving again -> exit 1 `not awaiting approval`, no publisher call; `--at` without offset -> exit 2.
   - exit 2 with a usage message and no LLM call for: neither `--page` nor `--all`; both; unknown page key; bad
     `--date`; missing `DATABASE_URL` (the message names the variable, never a value).
   - no captured line contains a token, key or the full `DATABASE_URL`; `pipeline:run` prints no caption text
     (only `review:show` does).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/cli/pipeline-commands.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/cli/commands/pipeline.ts`:
  - `export function createPipelineCommands(deps?: { openDb?: (io: CliIo) => Db | null; llm?: (app: AppConfig, db: Db, io: CliIo) => LlmGateway; batch?: (app: AppConfig, db: Db, io: CliIo) => LlmBatchGateway; publisher?: (app: AppConfig, db: Db, io: CliIo) => MetaPublisher; now?: () => Date; sleep?: (ms: number) => Promise<void>; runPage?: typeof runPipelineForPage }): Record<'pipeline:run' | 'review:list' | 'review:show' | 'review:approve', CliCommand>`
    (defaults: `createDb(DATABASE_URL)` when set; `createLlmGateway` / `createLlmBatchGateway(app, { db, env: io.env, logger })`;
    `createMetaClient({ config: app.meta, env: io.env }).publisher(dbPostStore(db))`, built lazily on the first
    publish; the DB is destroyed at the end).
  - `pipeline:run (--page <key> | --all) [--date <YYYY-MM-DD>] [--dry-run] [--config-dir <path>] [--json]`:
    one `newRunId()` per invocation; pages sequential in key order; one page's error is printed and the others go on.
    Output per page: `<key>: scheduled <n>, awaiting-approval <n>, dropped <n>, no-article <n>, paused <n>, waiting-batch <n>`
    plus `  <slot time> <outcome> <reason>` for each non-scheduled slot.
  - `review:list [--page <key>] [--json]`, `review:show <page>/<draftId> [--json]`,
    `review:approve <page>/<draftId> [--at <iso-with-offset>] [--json]`.
  - Exit codes: 0 ok (dropped slots are normal); 1 a page threw, a config error, a gateway could not be built, or
    approve refused; 2 bad arguments.
  - `export const pipelineCommands = createPipelineCommands()`.
- `src/cli/commands/index.ts`: add the four entries from `pipelineCommands`. Nothing else changes there.
- Fixtures: `test/fixtures/pipeline/cli/config/app.yaml`, `.../pages/alpha-news.yaml` (`autoPublish: true`),
  `.../pages/beta-tech.yaml` (`autoPublish: false`), and seed articles + scripted LLM replies.
- Assumption (planner): `--dry-run` = treat every page as shadow for this run (drafts stored, nothing sent to Meta).
  Why: it reuses the shadow path that is already tested and needs no Meta token; the stored drafts can still be
  approved. Alternatives: a run that writes nothing to the DB (would need a second code path).
- Assumption (planner): draft references are `<page>/<draftId>`. Why: the page comes from the reference, so every
  lookup is a page-scoped repository call. Alternatives: a bare draft id + `--page`.

## Work
- [ ] Write `src/cli/commands/pipeline.ts` and register it.
- [ ] Write the CLI fixtures and `test/cli/pipeline-commands.test.ts` (DB cases `describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/cli/pipeline-commands.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour in `src/pipeline/**`, `src/meta/**` or `src/llm/**`; a bug there goes in the Handoff log.
- Print tokens, keys, the full `DATABASE_URL`, or caption/article text outside `review:show`.
- Add a cross-page query; `review:list` without `--page` loops over pages.

## Handoff log
- planner 2026-12-10: split from requirement 04; the only pipeline task that edits the CLI registry, so it comes
  after T-029 (registry chain T-009 -> T-018 -> T-029). Assumptions: `--dry-run` = shadow for one run; draft
  references `<page>/<draftId>`.
