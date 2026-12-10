---
id: T-042
title: Add the resumable batch runner and the write-guard-review loop with at most two rewrites per slot
status: draft
deps: [T-008, T-010, T-034, T-037, T-038, T-039]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/batch-runner.test.ts test/pipeline/review-loop.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: null
complexity: L
tier: heavy
domains: []
touches:
  - src/pipeline/batch-runner.ts
  - src/pipeline/review-loop.ts
  - test/pipeline/batch-runner.test.ts
  - test/pipeline/review-loop.test.ts
  - test/fixtures/pipeline/loop/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-042 · Add the resumable batch runner and the write-guard-review loop with at most two rewrites per slot

Area: content-pipeline
Depends on: T-008, T-010, T-034, T-037, T-038, T-039
File: `src/pipeline/review-loop.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
Writer and reviewer calls for a page's day go through Message Batches. A draft that fails the guards or the
reviewer is rewritten with the concrete issues, at most twice; after that the slot is dropped and logged. A crash or
a long-running batch must never lose or repeat work: a re-run continues from the DB state.

## Orchestration analysis
1. End goal: `runReviewLoop(...)` takes a page's `briefed` slots to `accepted` or `dropped`, persisting every draft,
   guard report and review; `runBatch(...)` submits or resumes one batch and waits for it within limits.
2. Subtasks: (a) `batch-runner.ts` (submit, record `pipeline.batch.submitted`, poll with injected sleep, resume a
   recorded open batch, resubmit when the gateway no longer knows it, `pipeline.batch.collected`); (b)
   `review-loop.ts` (rounds: writer batch -> caption -> guards -> reviewer batch -> decisions -> next round);
   (c) tests for each.
3. Dependencies between subtasks: (a) before (b); tests last. Against other tasks: uses T-034 repositories, T-037
   writer items + caption, T-038 guards, T-039 reviewer items, T-008/T-010 batch gateways.
4. What can run independently or in parallel: parallel with T-040, T-041, T-043. T-044 calls it.
5. Expertise and tools: async control flow, idempotent state machines over DB rows, `LlmBatchGateway`,
   `SequentialBatchGateway` over `FakeLlmGateway`, vitest with `withTestDb()`.
6. Validation (test DB, `SequentialBatchGateway` over `FakeLlmGateway`, one page, 3 briefed slots):
   - all three pass first time -> 1 writer batch + 1 reviewer batch, 3 drafts v1 `accepted`, briefs `accepted`.
   - slot B: review 6 -> rewrite (writer user message contains the issues) -> 9 -> `accepted` with v2.
   - slot C: guard `contact` fails v1, review 5 on v2, review 7 on v3 -> no fourth write, brief `dropped`
     (`review-below-threshold`); slot whose last version failed guards -> `guards-failed`. `maxRewrites: 0` -> no rewrite.
   - a blocking issue with score 9 -> rewrite, not accepted.
   - writer item `LlmRefusalError` -> slot dropped (`writer-refusal`); `LlmParseError` -> counts as a failed round with
     an issue; retryable `LlmApiError` for one item -> slot left `briefed`, nothing persisted for it, reported `deferred`.
   - **resume**: run the loop, kill it (throw from the fake) after the writer batch -> drafts v1 exist; second run
     makes no new writer call for those slots and continues with review.
   - batch runner with a fake async `LlmBatchGateway`: `in_progress` twice then `ended` -> 3 polls with the injected
     sleep; never ending -> `BatchPendingError` after `maxWaitMinutes` (injected clock), event recorded; a second
     `runBatch` with the same item ids fetches the recorded batch instead of submitting; the gateway throws
     non-retryable for an unknown id -> resubmits once.
   - every draft row stores `caption`, `fingerprint`, `prompt_version`, `model`, `guard`; every review row stores
     score, issues, `passed`, `prompt_version`, `model`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/batch-runner.test.ts test/pipeline/review-loop.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/pipeline/batch-runner.ts`:
  - `export class BatchPendingError extends Error { batchId: string }`
  - `export async function runBatch<T>(deps: { batch: LlmBatchGateway; db: Db; pageId: PageId; runId: RunId; sleep?: (ms: number) => Promise<void>; now?: () => Date; cfg: PipelineConfig['batch'] }, stage: 'write' | 'review', items: BatchItem<T>[], schema: z.ZodType<T>): Promise<BatchItemResult<T>[]>`
    - An open batch = latest `pipeline.batch.submitted` event of this page and stage whose `customIds` equal the
      sorted item ids and that has no `pipeline.batch.collected` event with the same `batchId`. Events through
      `appendEvent` / `listEvents` only.
- `src/pipeline/review-loop.ts`:
  - `export interface LoopReport { accepted: string[]; dropped: { briefId: string; reason: string }[]; deferred: string[]; rounds: number }`
  - `export async function runReviewLoop(deps: { db; batch: LlmBatchGateway; runId; app: AppConfig; logger?; sleep?; now? }, profile, briefs: BriefRow[], articles: Map<string, { body: string }>): Promise<LoopReport>`
    - Per round: briefs without a pending draft get a writer item (v = latest + 1, rewrite issues from the latest
      draft's guard findings and review issues); `assembleCaption` with the brief's background (`ai` -> label);
      `runGuards` with `recentPostedCaptions(since repetitionLookbackDays)`; guard pass -> `pending-review` and a
      reviewer item; results -> `insertReview`, draft `accepted`/`rejected`, brief `accepted` when passed.
    - A slot is dropped once it has `1 + maxRewrites` versions and the last is not accepted.
    - Drop reasons: `review-below-threshold`, `guards-failed`, `writer-refusal`, `reviewer-refusal`, `max-tokens`.
- Assumption (planner): open batches are found through `events`, not a new column. Why: no extra migration, and the
  events are the run's audit log anyway. Alternatives: a `batches` table.
- Assumption (planner): a retryable API error defers the slot to the next run instead of retrying in-process. Why:
  usage-limit errors with Claude Code last hours; the daily runner (requirement 07) re-runs. Alternatives: in-process retry.

## Work
- [ ] Write `batch-runner.ts` + `test/pipeline/batch-runner.test.ts`.
- [ ] Write `review-loop.ts`, fixtures (profile, briefs, article bodies, scripted replies) + `test/pipeline/review-loop.test.ts`
      (`describe.skipIf(!hasTestDb())`).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/batch-runner.test.ts test/pipeline/review-loop.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change prompts, guards or the reviewer decision (T-037, T-038, T-039) or `src/llm/**`; a bug there goes in the Handoff log.
- Render images or call Meta (T-043, T-044).
- Query the DB directly from `src/pipeline` (repositories only).

## Handoff log
- planner 2026-12-10: split from requirement 04; the core state machine, so `tier: heavy`. Assumptions: open batches
  tracked in `events`; retryable API errors defer the slot.
