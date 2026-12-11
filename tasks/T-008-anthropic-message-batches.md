---
id: T-008
title: Add Message Batches to the Anthropic gateway - submit, poll, collect typed per-item results with usage
status: doing
deps: [T-007]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/llm/anthropic-batches.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T10:59:39.406Z
complexity: M
tier: standard
domains: []
risk: medium
touches:
  - "src/llm/anthropic-batches.ts"
  - "src/llm/index.ts"
  - "test/llm/anthropic-batches.test.ts"
  - "test/fixtures/llm/batch-results.jsonl"
  - "src/llm/anthropic.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-llm
workflow: null
---

# T-008 · Add Message Batches to the Anthropic gateway - submit, poll, collect typed per-item results with usage

Area: foundation
Depends on: T-007
File: `src/llm/anthropic-batches.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
The daily writer and reviewer runs (requirement 04) and the triage of many articles (requirement 03) are bulk
jobs. Message Batches cost less and do not need the machine to hold connections open. The submit and fetch
steps are separate, so the resumable daily runner (requirement 07) can store the `batchId` and pick it up after
a crash.

## Orchestration analysis
1. End goal: `AnthropicBatchGateway` implements `LlmBatchGateway`. `submitBatch` sends one request per item
   (built with `buildMessageParams`), and `fetchBatch` returns `in_progress` or the typed per-item results.
   Usage is recorded once per item with `batchId` and `customId`.
2. Subtasks: (a) `anthropic-batches.ts` (custom id validation, submit, retrieve status, stream results, interpret
   each item); (b) register it in `src/llm/index.ts` (`createLlmBatchGateway`); (c) fixture + tests.
3. Dependencies between subtasks: (a) then (b); (c) with (a).
4. What can run independently or in parallel: it edits `src/llm/index.ts` after T-007, so it is chained by `deps`.
   It can run beside T-009 (doctor).
5. Expertise and tools: Anthropic Message Batches API (`batches.create/retrieve/results`, result types), async
   iterables, vitest.
6. Validation: the tests inject a fake `AnthropicLike`. `submitBatch` sends `custom_id` + params per item, with
   the same params `buildMessageParams` produces, and rejects a duplicate or invalid `customId` before any call.
   `fetchBatch` returns `{status:'in_progress'}` while `processing_status` is not `ended`. When it is ended, the
   recorded `batch-results.jsonl` (succeeded tool-use, succeeded refusal, succeeded max_tokens, errored, expired,
   canceled; out of order) maps to ok/typed-error items matched by `customId`. Each item's usage is recorded with
   its own context from `contexts`, and errored/expired items record usage zero with outcome `api_error`.
   Calling `fetchBatch` again on an ended batch returns the same items without recording usage twice.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/llm/anthropic-batches.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/llm/anthropic-batches.ts`:
  `export class AnthropicBatchGateway implements LlmBatchGateway { constructor(deps: { client: AnthropicLike; llm: AppConfig['llm']; recorder: UsageRecorder; logger?: Logger }) }`.
  `customId` must match `^[a-zA-Z0-9_-]{1,64}$` and be unique within a batch. A batch holds at least one item.
  `fetchBatch(batchId, schema, contexts)`: `contexts` maps a `customId` to its `LlmCallContext`. A result whose
  `customId` is missing from `contexts` is an `LlmApiError` item (not a crash).
  Usage is recorded once per `(batchId, customId)` for the lifetime of the instance. A process restart can record
  again; requirement 07 owns cross-run idempotency, and stores whether a batch was collected.
- `src/llm/index.ts`: adds
  `createLlmBatchGateway(cfg: AppConfig, deps: { db: Db; env?: NodeJS.ProcessEnv; logger?: Logger }): LlmBatchGateway`.
  It follows the same `auth` rule as `createLlmGateway`, and `claude-code` throws "batches need llm.auth api-key".
  `FakeLlmGateway` already implements `LlmBatchGateway` (T-006).
- `test/fixtures/llm/batch-results.jsonl`: one result object per line in the API's results format.

## Work
- [ ] Write `anthropic-batches.ts`, reusing `buildMessageParams` and `interpretReply`.
- [ ] Add `createLlmBatchGateway` to `src/llm/index.ts`.
- [ ] Write the fixture and `test/llm/anthropic-batches.test.ts`.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/llm/anthropic-batches.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/llm/anthropic-batches.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Poll in a loop inside `fetchBatch` (one status check per call; the runner decides when to call again).
- Call the real API from tests.

## Handoff log
- planner 2026-12-10: split from requirement 01. Submit and fetch are separate calls so the daily runner can
  resume a batch after a crash; per-item usage is deduplicated within one process only.
- developer 2026-12-11: stopped on a denied command, no code written. Exact command:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-008 && ls node_modules/@anthropic-ai/sdk/resources/messages/ && cat node_modules/@anthropic-ai/sdk/resources/messages/batches.d.ts && cat tasks/T-008-anthropic-message-batches.md | head -20`
  It only read SDK types and the task header; a next run can open `batches.d.ts` with the Read tool instead of chaining shell commands.
  Also denied, so the outcome block is unchecked: `agentq task outcome check --file /home/martin/Desktop/project/agentS/.claude/worktrees/T-008/logs/T-008-outcome.md`
  Left: all Work items. Note: `toUsage` in `src/llm/anthropic.ts` is not exported; reusing it means adding that file to `touches`.
- developer 2026-12-11: fixed the red verify (no code): added the batch gateway, factory, fixture and tests; `anthropic.ts` added to `touches` only to export `toUsage`. typecheck, lint, the 20 batch tests pass; `tests affected --run` printed nothing.
  Limit: results carry no role, so a batch collected by a new instance (after a restart) records `role: 'unknown'` (also `model` for errored/expired/canceled). Requirement 07 would need to supply the role if it matters.
- qa 2026-12-11: stopped on a denied command (blocked: outside the allowed directory). Exact command:
  `ls /home/martin/Desktop/project/agentS/node_modules/@anthropic-ai/sdk/resources/messages /home/martin/Desktop/project/agentS/node_modules/@anthropic-ai/sdk/internal/decoders`
  Done: read the diff and the related `src/llm` files only. No tests run or written, no bug filed; `reports/T-008.qa.json` is `ok: false` because QA is incomplete, not because a defect was shown.
  Left: all test runs and edge tests. To check (unconfirmed): whether a connection drop while streaming results gives `LlmApiError.retryable: false` (`toLlmApiError` marks only SDK connection, 429 and 5xx errors retryable).
