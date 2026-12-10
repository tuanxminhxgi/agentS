---
id: T-044
title: Add the per-page pipeline run - plan, brief, write-review loop, image, schedule and provenance events, with the end-to-end, re-run, shadow and pause tests
status: todo
deps: [T-035, T-036, T-040, T-042, T-043]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/run.test.ts test/pipeline/provenance.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:39:55.499Z
complexity: L
tier: heavy
domains: []
touches:
  - src/pipeline/run.ts
  - src/pipeline/provenance.ts
  - src/pipeline/index.ts
  - test/pipeline/run.test.ts
  - test/pipeline/provenance.test.ts
  - test/fixtures/pipeline/run/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-044 · Add the per-page pipeline run - plan, brief, write-review loop, image, schedule and provenance events, with the end-to-end, re-run, shadow and pause tests

Area: content-pipeline
Depends on: T-035, T-036, T-040, T-042, T-043
File: `src/pipeline/run.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
One call runs a page's day: triaged articles in, scheduled posts (or shadow drafts) out, with every decision
recorded. It is the function the CLI (T-045) and the daily runner (requirement 07) call, and it carries the
requirement's end-to-end acceptance criteria.

## Orchestration analysis
1. End goal: `runPipelineForPage(...)` returns a `PipelineReport`; re-running it for the same day schedules nothing
   new; `src/pipeline/index.ts` exports the public API.
2. Subtasks: (a) `provenance.ts` (payload builder + `recordSlotOutcome`); (b) `run.ts` (slots for all profiles ->
   this page's slots -> existing briefs -> picks + background kind -> `buildBrief` -> `runReviewLoop` -> images ->
   `scheduleSlot` -> provenance -> report); (c) `index.ts`; (d) fixtures + tests.
3. Dependencies between subtasks: (a) before (b); (c) after (b); (d) last. Against other tasks: uses every earlier
   pipeline task; T-041 is optional (gradient works without it).
4. What can run independently or in parallel: T-041 and docs of other requirements. T-045 needs this.
5. Expertise and tools: all pipeline modules, `FakeLlmGateway` + `SequentialBatchGateway`, a recording fake
   `MetaPublisher` (or `createMetaPublisher` with the T-013 graph fake), vitest with `withTestDb()`, temp image dir.
6. Validation (test DB; config fixture with pages `alpha-news` (3 posts/day, `autoPublish: true`) and `beta-tech`;
   3 triaged articles for alpha, one of them 2019 evergreen; injected `now` before the first window):
   - **acceptance e2e**: scripted fake LLM - 3 briefs; writer + reviewer pass slots 1 and 2; slot 3 reviewed 5, 6, 6
     -> report `scheduled: 2, dropped: 1`; exactly 2 `publishPhotoPost` calls with distinct keys and slot times;
     2 PNGs on disk; brief 3 `dropped` (`review-below-threshold`).
   - **re-run**: the same call again -> 0 Meta calls, 0 LLM calls, report counts the existing outcomes, no new rows.
   - **old news**: the 2019 article's scheduled caption contains `2019` (fake writer scripted to include it); a
     variant where the writer omits the year in all three versions -> that slot is dropped (`guards-failed`), never scheduled.
   - **shadow**: `autoPublish: false` -> 0 Meta calls, briefs `awaiting-approval`, drafts and images stored.
   - **pause**: `page_state.paused` -> 0 Meta calls, outcome `paused`; `AGENTS_PAUSE=1` -> 0 Meta calls and 0 LLM
     calls (checked at the start too).
   - **isolation**: every captured prompt contains alpha's name and none of beta's profile or article text; beta's
     articles are never picked for alpha.
   - **provenance**: one `pipeline.slot` event per final outcome with article ids, prompt versions (brief, writer,
     reviewer), models, guard reports per version, review scores + issue kinds, image template/background/attribution/
     aiGenerated, decision, idempotency key and fbPostId; no event payload contains the caption or article text.
   - not enough articles -> extra slots `no-article`, no LLM call for them; a brief failure -> `dropped` with reason;
     `BatchPendingError` -> report `waiting-batch`, the next run resumes; a deferred slot stays `briefed`.
   - `test/db/query-boundary.test.ts` still passes (no query builder calls in `src/pipeline`).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/run.test.ts test/pipeline/provenance.test.ts test/db/query-boundary.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/pipeline/run.ts`:
  - `export interface PipelineDeps { db: Db; llm: LlmGateway; batch: LlmBatchGateway; publisher: MetaPublisher; app: AppConfig; profiles: LoadedConfig['pages']; runId: RunId; env: NodeJS.ProcessEnv; now: () => Date; playbooks?: PlaybookProvider; stock?: StockBackgroundProvider | null; ai?: AiImageProvider | null; logger?: Logger; sleep?: (ms: number) => Promise<void> }`
  - `export interface PipelineReport { pageId: PageId; runId: RunId; date: string; slots: { slotKey: string; at: string; outcome: SlotOutcome; reason?: string; briefId?: string; fbPostId?: string }[]; counts: Record<SlotOutcome, number> }`
  - `export async function runPipelineForPage(deps: PipelineDeps, pageId: PageId, opts?: { date?: string }): Promise<PipelineReport>`
    - `date` defaults to today in `app.timezone`. Global pause -> returns at once with every slot `paused` and no LLM call.
    - Background kind per pick: `ai` only when `deps.ai` is set, `stock` when `deps.stock` is set, else `gradient`.
    - Article bodies for the reviewer come from `listPlannableArticles` results / the article ids of existing briefs
      (add no repository; if one is missing, write it in the Handoff log).
    - After images: if the caption changed (AI fallback), reassemble and re-run guards before scheduling.
- `src/pipeline/provenance.ts`: `export function slotProvenance(args): Record<string, unknown>`;
  `export async function recordSlotOutcome(db, pageId, runId, payload): Promise<void>` (`type: 'pipeline.slot'`, `stage: 'pipeline'`).
  Exported for T-045's `review:approve`.
- `src/pipeline/index.ts`: replaces the T-001 placeholder; re-exports `types`, `runPipelineForPage`, `PipelineDeps`,
  `PipelineReport`, `approveSlot`, `scheduleSlot`, `isGloballyPaused`, `recordSlotOutcome`, `planDaySlots`,
  `profilePlaybookProvider`, `createStockProvider`, `createAiProvider`, `renderPostImage`.
- Assumption (planner): one page per call; the CLI loops over pages. Why: one failing page never stops the others,
  and requirement 07 adds bounded concurrency on top. Alternatives: an all-pages function here.

## Work
- [ ] Write `provenance.ts` + `test/pipeline/provenance.test.ts`.
- [ ] Write `run.ts`, `index.ts`, the fixture config + articles + scripted replies, and `test/pipeline/run.test.ts`
      (`describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/run.test.ts test/pipeline/provenance.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour of the modules from T-035..T-043; a bug there goes in the Handoff log or a bug file.
- Add a migration, a repository, or a CLI command.
- Put caption or article text into events or logs.

## Handoff log
- planner 2026-12-10: the integrating code task of requirement 04; carries the acceptance e2e (3 articles -> 2
  scheduled, 1 dropped; re-run schedules nothing), shadow and pause tests, and the year check end to end.
