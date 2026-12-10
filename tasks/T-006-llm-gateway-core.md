---
id: T-006
title: Add the LlmGateway interface, structured-output parsing, stop_reason handling, usage recorder and fake gateway
status: doing
deps: [T-003]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/llm/structured.test.ts test/llm/outcome.test.ts test/llm/fake-gateway.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-10T17:01:21.615Z
complexity: M
tier: standard
domains: []
touches:
  - src/llm/types.ts
  - src/llm/errors.ts
  - src/llm/structured.ts
  - src/llm/outcome.ts
  - src/llm/usage.ts
  - src/llm/models.ts
  - src/llm/fake.ts
  - test/llm/structured.test.ts
  - test/llm/outcome.test.ts
  - test/llm/fake-gateway.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-llm
workflow: null
---

# T-006 · Add the LlmGateway interface, structured-output parsing, stop_reason handling, usage recorder and fake gateway

Area: foundation
Depends on: T-003
File: `src/llm/types.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
Triage, writer, reviewer, analyst and moderator (requirements 03-06) all call Claude. They must do it through
one interface that returns validated, typed objects and turns refusals and truncated replies into explicit
errors. Every call's tokens must be accounted for. A fake implementation lets every later test run without the
network or a real model.

## Orchestration analysis
1. End goal: `LlmGateway` / `LlmBatchGateway` interfaces, the shared parsing and outcome logic, `UsageRecorder`,
   `modelForRole`, and a `FakeLlmGateway` that implements both interfaces with scripted replies and the same
   parsing/outcome/usage code path that the real implementation will use.
2. Subtasks: (a) `types.ts` + `errors.ts`; (b) `structured.ts` (zod -> tool definition, parse the tool input);
   (c) `outcome.ts` (stop_reason -> value or typed error); (d) `usage.ts` + `models.ts`; (e) `fake.ts`; (f) tests.
3. Dependencies between subtasks: (a) first; (b), (c), (d) are independent of each other; (e) needs all; (f) with each.
4. What can run independently or in parallel: runs in parallel with T-004/T-005 (no DB here: usage goes to a
   `UsageRecorder` interface; the events-backed recorder is T-007).
5. Expertise and tools: zod v4 (`z.toJSONSchema`, `safeParse`, issues), Anthropic Messages response shape
   (content blocks, `stop_reason`, `usage`), TypeScript generics, vitest.
6. Validation: structured tests turn a nested zod schema into a tool definition with `input_schema` of type
   `object`, parse a valid tool input into the typed value, and raise `LlmParseError` with the issues for an invalid
   one and for a reply without a `tool_use` block. Outcome tests map `refusal` -> `LlmRefusalError`, `max_tokens` ->
   `LlmMaxTokensError`, `tool_use` -> parsed, `pause_turn` -> `LlmParseError`, and each error carries the usage.
   Fake gateway tests cover a scripted reply -> typed value, a scripted refusal -> `LlmRefusalError`, usage
   recorded once per call including failures, the captured requests (role, cachedPrefix, messages) readable by
   tests, and a batch submit/fetch round trip with mixed ok/refused items matched by `customId`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/llm/structured.test.ts test/llm/outcome.test.ts test/llm/fake-gateway.test.ts`;
   `agentq task tests affected --run`.

## Contract
The types, errors, usage record and structured-output decision are written out in `tasks/_context/foundation-llm.md`
under "Gateway contract" and "Structured output decision". Implement them exactly. In addition:
- `src/llm/structured.ts`:
  `export function toToolDefinition(schemaName: string, schema: z.ZodType): { name: string; description: string; input_schema: Record<string, unknown> }`;
  `export function parseStructured<T>(content: ReadonlyArray<{ type: string; name?: string; input?: unknown }>, schemaName: string, schema: z.ZodType<T>): T`.
  The `schemaName` must match `^[a-z][a-z0-9_]{0,63}$`.
- `src/llm/outcome.ts`:
  `export function interpretReply<T>(reply: { stop_reason: string | null; content: ...; usage: LlmUsage; model: string }, schemaName: string, schema: z.ZodType<T>): StructuredResult<T>`.
  It throws the typed errors. `export function outcomeOf(error: unknown): UsageRecord['outcome']`.
- `src/llm/usage.ts`: `UsageRecorder`, `UsageRecord`, `InMemoryUsageRecorder` (`records: UsageRecord[]`),
  `ZERO_USAGE`, `addUsage(a, b)`.
- `src/llm/models.ts`: `modelForRole(llm: AppConfig['llm'], role: LlmRole): string`.
- `src/llm/fake.ts`: `export class FakeLlmGateway implements LlmGateway, LlmBatchGateway`.
  `constructor(opts: { recorder?: UsageRecorder; model?: string })`.
  - `reply(schemaName: string, script: FakeReply | ((req) => FakeReply))` queues replies per schema, where
    `FakeReply = { input: unknown; usage?: Partial<LlmUsage> } | { refusal: true } | { maxTokens: true } | { raw: AnthropicLikeMessage }`.
  - `requests: StructuredRequest<unknown>[]` (captured, for prompt assertions in later requirements).
  - With no scripted reply left, a call throws a clear `Error('FakeLlmGateway: no scripted reply for <schemaName>')`.
  - The fake builds a reply message and runs it through `interpretReply`, so it exercises the same code as the
    real gateway, and it records usage through the recorder.
- Assumption (planner): forced tool use for structured output (see the context pack). Why: it is supported on every
  current model and in Message Batches. Alternatives: the native JSON-schema output format; free-text JSON.
- Assumption (planner): no automatic retry on `refusal` or `max_tokens`. Why: the callers (writer/reviewer loop in
  requirement 04) decide what to do, and a silent retry doubles cost. Alternatives: one retry with a higher
  `max_tokens` on truncation.

## Work
- [ ] Write `types.ts`, `errors.ts`, `usage.ts`, `models.ts`.
- [ ] Write `structured.ts` and `outcome.ts` with their tests.
- [ ] Write `fake.ts` and `test/llm/fake-gateway.test.ts`.
- [ ] Run `npm run typecheck`, `npm run lint` and
      `npx vitest run test/llm/structured.test.ts test/llm/outcome.test.ts test/llm/fake-gateway.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/llm/structured.test.ts test/llm/outcome.test.ts test/llm/fake-gateway.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Import `@anthropic-ai/sdk` here except as `import type` in a file that only declares the narrow
  `AnthropicLike*` shapes. Prefer declaring the shapes yourself, so that the fake does not depend on the SDK.
- Write to the database (T-007 adds the events-backed recorder).
- Hard-code a model id other than in a test.

## Handoff log
- planner 2026-12-10: split from requirement 01. Assumptions: forced tool use for structured output; no automatic
  retry on refusal/max_tokens. Usage is recorded for every call, including failed ones.
- developer 2026-12-11: added `src/llm/{types,errors,structured,outcome,usage,models,fake}.ts` and 3 test files (30 tests); typecheck, lint, tests and `tests affected` exit 0.
  Decided: `AnthropicLikeMessage` (wire names) lives in `types.ts`; `UsageRecord.stopReason` is `string | null`; fake batches end at once and record usage on the first fetch only.
  For T-007/T-008: a throwing fake script records no usage; `z.toJSONSchema` rejects transforms; `fetchBatch` gets only contexts, so T-008 must find `UsageRecord.role` itself (e.g. keep it from `submitBatch`).
  Denied (needs approval), so the outcome block is unchecked: `agentq task outcome check --file /tmp/T-006-outcome.md`.
