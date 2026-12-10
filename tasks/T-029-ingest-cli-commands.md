---
id: T-029
title: Add the ingest:run and ingest:backfill CLI commands
status: todo
deps: [T-010, T-018, T-028]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/ingest-commands.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:22:40.918Z
complexity: M
tier: standard
domains: []
touches:
  - src/cli/commands/ingest.ts
  - src/cli/commands/index.ts
  - test/cli/ingest-commands.test.ts
  - test/fixtures/ingest/cli/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-029 · Add the ingest:run and ingest:backfill CLI commands

Area: news-ingestion
Depends on: T-010, T-018, T-028
File: `src/cli/commands/ingest.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
The owner (and later the daily runner) needs one command to ingest fresh news for one page or all pages, and one
to backfill old news for a page over a date range, with a clear per-page summary and safe exit codes.

## Orchestration analysis
1. End goal: `npm run cli -- ingest:run --page <key> | --all` and
   `npm run cli -- ingest:backfill --page <key> --from <date> --to <date>` work, are registered, and are tested
   end to end against a fixture-backed source.
2. Subtasks: (a) `src/cli/commands/ingest.ts` (arg parsing, config, DB, fetcher, LLM gateway, loop over pages,
   output, exit codes); (b) registration in `src/cli/commands/index.ts`; (c) CLI fixtures; (d) tests.
3. Dependencies between subtasks: (a) before (b); (c) before (d). Against other tasks: it edits the CLI registry,
   which T-009 and T-018 also edit, so it comes after T-018 (which comes after T-009). It uses `createLlmGateway`
   in the shape T-010 leaves it, and `ingestPage` from T-028. It is the only task of requirement 03 that touches
   the registry, so no seam is needed for it.
4. What can run independently or in parallel: anything outside the CLI registry, e.g. the docs of other
   requirements. Not T-030 (it documents this).
5. Expertise and tools: the CLI pattern of `doctor` / `meta:*` (T-009, T-018), `loadConfig`, `createDb`,
   `createLlmGateway`, `ingestPage`, `createPoliteFetcher`, the fixture fetch, `FakeLlmGateway`, vitest.
6. Validation (`createIngestCommands({ fetch: fixtureFetch, openDb, llm: () => fake, now, sleep })`, config from
   `test/fixtures/ingest/cli/config`, test DB, captured `io`):
   - **acceptance**: `ingest:run --page alpha-news` inserts N articles (prints `alpha-news: inserted N ...`, exit 0);
     the same command again prints `inserted 0`.
   - `ingest:run --all` processes both fixture pages in key order; with an injected `ingestPage` that throws for
     `beta-tech`, alpha is still processed, the error is printed for beta, exit 1.
   - `ingest:backfill --page alpha-news --from 2024-12-01 --to 2024-12-07` inserts only in-range articles (`origin = 'backfill'`).
   - `--json` prints one JSON document with the reports.
   - exit 2 with a usage message and no fetch for: neither `--page` nor `--all`; both; unknown page key;
     `--all` on `ingest:backfill`; `--from` after `--to`; a bad date format; `--to` in the future; a range above
     `backfill.maxRangeDays`; missing `DATABASE_URL` (the message names the variable, never a value).
   - `--no-triage` makes no LLM call; when building the LLM gateway throws, the command exits 1 before any fetch with
     the hint `use --no-triage to ingest without triage`.
   - no captured line contains article body text or a secret value.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/cli/ingest-commands.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/cli/commands/ingest.ts`:
  - `export function createIngestCommands(deps?: { fetch?: typeof fetch; openDb?: (io: CliIo) => Db | null; llm?: (app: AppConfig, db: Db, io: CliIo) => LlmGateway; now?: () => Date; sleep?: (ms: number) => Promise<void>; ingestPage?: typeof ingestPage }): Record<'ingest:run' | 'ingest:backfill', CliCommand>`
    (`openDb` default: `createDb(DATABASE_URL)` when set, else `null`; `llm` default:
    `createLlmGateway(app, { db, env: io.env, logger })`; the DB is destroyed at the end).
  - `ingest:run (--page <key> | --all) [--no-triage] [--config-dir <path>] [--json]`
  - `ingest:backfill --page <key> --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--no-triage] [--config-dir <path>] [--json]` -
    `from` = 00:00 and `to` = 23:59:59.999 of those days in `app.timezone` (`zonedTimeToUtc` from T-023).
  - One `newRunId()` and one `createPoliteFetcher` per command invocation, shared by all pages. Pages are processed
    sequentially in key order; one page's thrown error is printed (`<key>: FAIL <message>`) and the others continue.
  - Output per page: `<key>: inserted <n>, duplicates <url+text>, skipped <n>, blocked <n>, fetch errors <n>, triaged <n>, triage failed <n>, deferred <n>`
    plus one line per source whose status is not `ok` / `not-modified` (`  source <url>: <status> <reason>`).
  - Exit codes: 0 all pages ran (source-level fetch errors are normal and do not fail the command); 1 a page threw,
    a config error, or the LLM gateway could not be built; 2 bad arguments.
  - `export const ingestCommands = createIngestCommands()`.
- `src/cli/commands/index.ts`: add the two entries from `ingestCommands`. Nothing else changes there.
- Fixtures: `test/fixtures/ingest/cli/config/app.yaml`, `.../pages/alpha-news.yaml`, `.../pages/beta-tech.yaml` (sources
  on `https://tin-a.example`), and the site files those sources need under `test/fixtures/ingest/cli/site/`.
- Assumption (planner): a failure to build the LLM gateway stops the command unless `--no-triage` is given. Why: a
  silent run without triage would leave every article `pending` and look like success. Alternatives: warn and
  continue without triage.

## Work
- [ ] Write `src/cli/commands/ingest.ts` and register it.
- [ ] Write the CLI fixtures and `test/cli/ingest-commands.test.ts` (DB cases `describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/cli/ingest-commands.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour in `src/ingest/**` (T-020, T-022, T-023, T-025..T-028) or `src/llm/**`; a bug there goes in the
  Handoff log.
- Print article text, tokens, keys or the full `DATABASE_URL`.
- Add a command that ingests across pages into one shared pool, or that skips robots.txt.

## Handoff log
- planner 2026-12-10: split from requirement 03; carries the acceptance criterion "ingest:run inserts N, a second run
  inserts 0". Comes after T-018 (shared CLI registry). Assumption: no silent fallback when the LLM gateway fails.
  Written as T-028, renumbered to T-029 because the harness shifted the ingestion ids while they were being written
  (id map in `tasks/_context/news-ingestion.md`).
