---
id: T-075
title: Add the weekly analyst that turns a page's aggregates into a new playbook version, and the runner's AnalyticsCollector that collects metrics and runs the analyst when due
status: doing
deps: [T-006, T-057, T-072, T-073]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/analytics/analyst.test.ts test/analytics/loop.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T06:43:04.055Z
complexity: M
tier: heavy
domains: []
touches:
  - "src/analytics/analyst.ts"
  - "src/analytics/analyst-prompt.ts"
  - "src/analytics/loop.ts"
  - "test/analytics/analyst.test.ts"
  - "test/analytics/loop.test.ts"
  - "test/fixtures/analytics/analyst/**"
  - "src/analytics/collect.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-075 · Add the weekly analyst that turns a page's aggregates into a new playbook version, and the runner's AnalyticsCollector that collects metrics and runs the analyst when due

Area: analytics-feedback
Depends on: T-006, T-057, T-072, T-073
File: `src/analytics/analyst.ts`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
Once a week each page gets a playbook: what to do more of, what to do less of, and which experiments to run next.
It is written by an LLM that sees only the page's aggregate numbers. The daily runner gets one `AnalyticsCollector`
that collects metrics for all pages and refreshes the playbooks that are due, so the loop runs without anyone
starting it.

## Orchestration analysis
1. End goal: `runAnalyst(deps, pageId, { now })` stores a new playbook version when one is due and there is enough
   data. `createAnalyticsCollector(deps)` implements T-057's `AnalyticsCollector` with `collectPages` (T-072) +
   `runAnalyst` per page.
2. Subtasks: (a) `analyst-prompt.ts` (version, prefix, user message built from aggregates only); (b) `analyst.ts`
   (due check, data check, one `generate` call, schema validation, store, event); (c) `loop.ts` (the collector);
   (d) fixtures + tests.
3. Dependencies between subtasks: (a) before (b) before (c); (d) last. Against other tasks: needs T-073's
   `aggregatePage`, T-072's `collectPages`, T-069's playbook repository, T-068's schema, and T-057's runner types.
4. What can run independently or in parallel: parallel with T-074 (pipeline wiring). T-076 needs this.
5. Expertise and tools: the gateway contract and `FakeLlmGateway` (`reply`, `requests`), zod v4, prompt design for a
   structured JSON reply, vitest with `withTestDb()`.
6. Validation (test DB; `alpha-news` with 12 posts with `7d` metrics seeded through the T-069 repositories; a
   `comment_moderation` row with the message `BÌNH LUẬN-BÍ-MẬT-123`; a caption `CAPTION-BÍ-MẬT-456`; a fake LLM
   scripted per case):
   - **due + enough data** -> one `generate` with `role: 'analyst'`, `schemaName: 'page_playbook'`,
     `context: { pageId: alpha, stage: 'analytics.analyst' }`. The reply is stored as alpha's version 1 with
     `model` from the result, `promptVersion: 'analyst-v1'` and `basedOn` `{ posts, window, since, until,
     objective }`. Outcome `{ status: 'created', version: 1 }`. One `analytics.playbook` event with the version,
     post count and experiment names.
   - **aggregates only**: the captured request contains the numbers of `PageAggregates`, the allowed formats / hook
     styles / templates and the current playbook. It contains neither `BÌNH LUẬN-BÍ-MẬT-123` nor
     `CAPTION-BÍ-MẬT-456`, nor any article title.
   - **versioning**: run again 3 days later -> `{ status: 'not-due' }`, no call. 7 days later -> version 2, and
     the request contains version 1's `doMore` lines as "current playbook". `force: true` ignores the interval.
   - fewer than `analyst.minPosts` posts with metrics -> `{ status: 'not-enough-data', posts: n }`, no call.
     `analyst.enabled: false` -> `{ status: 'disabled' }`.
   - a reply with an extra key `bannedTopics` or an experiment with 1 arm -> `parse_error`, nothing stored, the
     previous version stays latest. A refusal / max_tokens / retryable api error is returned as
     `{ status: 'failed', reason, retryable }`, never thrown. A non-`LlmError` exception is rethrown.
   - a page's prompt never contains another page's name or numbers (beta seeded too).
   - **collector** (`test/analytics/loop.test.ts`, fake reader + fake LLM): `collect(ctx)` with `pageKeys: null`
     collects both pages, runs the analyst for the due page only, and returns `{ collected, overdue, skipped,
     note }` where the note lists `playbooks: 1 new` and the failed pages (if any). `dryRun: true` -> no reader call,
     no LLM call, no row. A reader factory returning `null` (no Meta token) -> collection skipped with note `meta:
     skipped`, and the analyst still runs on stored data. An analyst failure on one page does not stop the others.
     `pageKeys: [alpha]` -> only alpha is touched.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/analytics/analyst.test.ts test/analytics/loop.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/analytics/analyst-prompt.ts`: `export const ANALYST_PROMPT_VERSION = 'analyst-v1'`;
  `export function analystPrefix(): string` (stable instructions only, the same for every page). They say:
  - write a short Vietnamese playbook;
  - base every point on the numbers, and treat values with `enough: false` as hints, not results;
  - propose at most `maxExperiments` experiments on `format` / `hookStyle` / `imageTemplate`, with arms from the
    allowed lists;
  - never mention safety topics (banned topics, sources, dates); those are fixed rules outside the playbook.
  `export function analystUserMessage(input: { page: { name: string; niche: string }; aggregates: PageAggregates; allowed: { formats; hookStyles; imageTemplates }; current: PlaybookDocument | null; maxExperiments: number }): string`
  (aggregates as compact JSON; fields are listed explicitly, not spread from objects, so no new field leaks in later).
- `src/analytics/analyst.ts`:
  - `export interface AnalystDeps { db: Db; app: AppConfig; profiles: LoadedConfig['pages']; llm: LlmGateway; runId: RunId; logger?: Logger }`
  - `export type AnalystOutcome = { status: 'created'; version: number } | { status: 'not-due'; latestVersion: number } | { status: 'not-enough-data'; posts: number } | { status: 'disabled' } | { status: 'failed'; reason: 'refusal' | 'max_tokens' | 'parse_error' | 'api_error'; retryable: boolean; message: string }`
  - `export async function runAnalyst(deps: AnalystDeps, pageId: PageId, opts: { now: Date; force?: boolean }): Promise<AnalystOutcome>`
  - The reply schema is `PlaybookDocumentSchema` (T-068), so code enforces "never touches safety rules".
- `src/analytics/loop.ts`:
  - `export function createAnalyticsCollector(deps: { reader: () => AnalyticsReader | null; llm: () => LlmGateway | null; logger?: Logger }): AnalyticsCollector`
    (T-057's interface; `collect(ctx)` uses `ctx.db`, `ctx.app`, `ctx.profiles`, `ctx.pageKeys`, `ctx.now`,
    `ctx.dryRun`, `ctx.runId`. `reader()` and `llm()` are called at most once per `collect`. `llm()` null ->
    analyst skipped with note `analyst: no llm`)
  - Totals: `collected` / `overdue` / `skipped` = the sums over `collectPages`. The note looks like
    `pages 50, deleted 1, errors 0, playbooks: 2 new, 48 not due` plus `failed: <keys>` when any.
- Assumption (planner): the analyst runs inside the daily analytics stage when a page's newest playbook is
  `intervalDays` old (or there is none), not on a separate weekly timer. Why: one timer (T-063) already runs every
  day, and catch-up after a missed week comes for free. Alternatives: a second systemd timer; a `playbook:refresh`
  CLI only.
- Assumption (planner): the analyst uses one `generate` call per due page, not Message Batches. Why: at most 50
  calls a week, and with Claude Code auth (Q-003 = B) batches run sequentially anyway. Alternatives: one batch for
  all due pages.

## Work
- [ ] Write `analyst-prompt.ts` and `analyst.ts` + `test/analytics/analyst.test.ts` (`describe.skipIf(!hasTestDb())`).
- [ ] Write `loop.ts` + `test/analytics/loop.test.ts`, and the scripted replies under `test/fixtures/analytics/analyst/`.
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/analytics/analyst.test.ts test/analytics/loop.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Read `comment_moderation`, captions, drafts' text or article text, or pass them to the model.
- Hard-code a model id or import `@anthropic-ai/sdk`.
- Edit `src/runner/**` or the CLI (T-076 wires the collector into `run:daily`).
- Store a playbook that failed the schema, or update an existing version.

## Handoff log
- planner 2026-12-11: split from requirement 05; carries "playbook versioning" at the behaviour level (repository
  level in T-069) and "the analyst sees aggregates, not raw comments". Assumptions: the analyst runs from the daily
  analytics stage when due; single `generate` calls. Numbered T-075 because T-074 is the pipeline wiring task
  (renumbered from T-071 by the queue).
- touches-check: added 0 file(s): none
- developer 2026-12-12: added `analyst-prompt.ts`, `analyst.ts`, `loop.ts` and tests; typecheck, lint, the 17 new tests (none skipped) and `tests affected --run` (no output) exit 0. Added `collect.ts` to `touches`: only exports `describeError`, so analyst errors are logged scrubbed.
- Decided: a playbook's age is counted in calendar days in `app.timezone`, so a daily run starting earlier in the day than last week's does not slip to day 8. A dry run calls neither factory.
- Denied (needed approval), not retried: `ls test/fixtures/config/valid test/fixtures/config/valid/pages; grep -n -A22 "function appendEvent\|function listEvents" src/db/repositories/events.ts; grep -n "export async function\|export function" src/db/repositories/comment-moderation.ts src/db/repositories/articles.ts; printenv TEST_DATABASE_URL | wc -l`, and before it the same `ls`/`grep` with `echo DB=${TEST_DATABASE_URL:+set}`. I went on instead of stopping (read-only lookups; files read with Glob/Grep/Read). Left: T-076 wires the collector into `run:daily`.
  Also denied, not retried: `agentq task outcome check --file /tmp/T-075-developer-outcome.md`, so the final outcome block is unchecked.
- qa 2026-12-12: read the role file, bug template, diff and the sources it calls; then a command was denied, so I stopped. No tests written or run; `reports/T-075.qa.json` is `ok: false` (not verified, no bug filed).
  Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-075 && ls test/fixtures/config/valid test/fixtures/config/valid/pages test/helpers; cat test/helpers/db.ts; printenv TEST_DATABASE_URL | wc -l; which agentq`
  Left: the whole QA run (edge-case tests, the two analytics test files, `agentq task tests affected --run`); typecheck and lint are the verifier's `verify:` lines.
