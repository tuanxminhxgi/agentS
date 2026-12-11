---
id: T-007
title: Add the Anthropic SDK gateway - per-role model, prompt caching, stop_reason handling, usage written to events
status: waiting-bugs
deps: [T-005, T-006]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/llm/anthropic-gateway.test.ts test/llm/events-usage-recorder.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T10:56:54.526Z
complexity: M
tier: standard
domains: []
risk: medium
touches:
  - "src/llm/anthropic.ts"
  - "src/llm/anthropic-client.ts"
  - "src/llm/events-usage-recorder.ts"
  - "src/llm/index.ts"
  - "test/llm/anthropic-gateway.test.ts"
  - "test/llm/events-usage-recorder.test.ts"
  - "test/fixtures/llm/message-tool-use.json"
  - "test/fixtures/llm/message-refusal.json"
  - "test/fixtures/llm/message-max-tokens.json"
  - "test/fixtures/llm/message-invalid-input.json"
  - "test/llm/anthropic-gateway-max-tokens.test.ts"
  - "test/llm/anthropic-gateway.edge.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-llm
workflow: null
---

# T-007 · Add the Anthropic SDK gateway - per-role model, prompt caching, stop_reason handling, usage written to events

Area: foundation
Depends on: T-005, T-006
File: `src/llm/anthropic.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
This is the production implementation of `LlmGateway` on `@anthropic-ai/sdk`. It picks the model per role from
config, caches the stable page-profile prefix so 50 pages × several calls a day do not pay for it again, maps
`stop_reason` to typed errors, and writes token usage to `events` for every call. The digest's cost estimate
(requirement 06) reads that usage.

## Orchestration analysis
1. End goal: `AnthropicGateway.generate()` sends a correct Messages request (model per role, cached prefix block,
   forced tool), returns the typed value or a typed error, and records usage once per call. `EventsUsageRecorder`
   stores it as an `llm.usage` event. `createLlmGateway(config, deps)` builds the gateway for `llm.auth = api-key`.
2. Subtasks: (a) `anthropic-client.ts`: the narrow `AnthropicLike` interface and `createAnthropicClient(apiKey)`
   (the only `new Anthropic(...)`); (b) `anthropic.ts`: build params, call, `interpretReply`, map SDK errors
   to `LlmApiError`, record usage; (c) `events-usage-recorder.ts`; (d) `index.ts` factory + re-exports;
   (e) recorded fixtures + tests.
3. Dependencies between subtasks: (a) before (b); (c) is independent; (d) after (b) and (c); (e) with each.
4. What can run independently or in parallel: T-008 (batches) builds on `anthropic-client.ts` and `index.ts`
   from here, so it is chained after this task (`deps`) rather than run beside it. T-009 (doctor) can run in
   parallel.
5. Expertise and tools: Anthropic Messages API (system blocks, `cache_control`, tools, `tool_choice`, usage
   fields, error classes), Kysely via the T-005 repository, vitest with injected fakes.
6. Validation: the gateway tests inject a fake `AnthropicLike` that returns the recorded fixtures and captures
   the params. They check that the model comes from `llm.models[role]`, falling back to `defaultModel`. With a
   cached prefix, `system[0]` has `cache_control: {type: 'ephemeral'}` and `system[1]` (the call's system text)
   does not. `tools[0].name` equals `schemaName`, and `tool_choice` forces it. `max_tokens` comes from the
   request or the config. A tool-use fixture gives the typed value. The refusal, max-tokens and invalid-input
   fixtures give the typed errors. A thrown SDK 429 gives `LlmApiError` with `retryable: true`, and a 400 gives
   one with `retryable: false`. The `InMemoryUsageRecorder` holds exactly one record per call, cache tokens
   included, with the outcome set. The events recorder test (DB) records two usages, and `listEvents` for the
   page returns them with the payload fields. A global (pageId null) usage is stored too.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/llm/anthropic-gateway.test.ts test/llm/events-usage-recorder.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/llm/anthropic-client.ts`: `export interface AnthropicLike { messages: { create(params: MessageCreateParamsNonStreaming): Promise<Message>; batches: { create(...); retrieve(id: string); results(id: string): Promise<AsyncIterable<...>> } } }`.
  Use the SDK's exported types. `export function createAnthropicClient(apiKey: string, opts?: { maxRetries?: number; timeoutMs?: number }): AnthropicLike`.
  The default `maxRetries` is 2, and the SDK retries 429/5xx itself.
- `src/llm/anthropic.ts`:
  `export class AnthropicGateway implements LlmGateway { constructor(deps: { client: AnthropicLike; llm: AppConfig['llm']; recorder: UsageRecorder; logger?: Logger }) }`.
  `export function buildMessageParams<T>(req: StructuredRequest<T>, llm: AppConfig['llm']): MessageCreateParamsNonStreaming`.
  This is exported because T-008 reuses it for batch requests.
  `export function toLlmApiError(err: unknown): LlmApiError`.
  Usage is recorded in a `finally`-style path, so a failure after the reply arrived (refusal, max tokens, parse)
  still records. A transport error records usage zero with outcome `api_error`.
- `src/llm/events-usage-recorder.ts`: `export class EventsUsageRecorder implements UsageRecorder { constructor(db: Db) }`.
  The payload follows the context pack.
- `src/llm/index.ts`: re-exports types, errors, `FakeLlmGateway`, `modelForRole`. It also exports
  `createLlmGateway(cfg: AppConfig, deps: { db: Db; env?: NodeJS.ProcessEnv; logger?: Logger }): LlmGateway`.
  For `auth: 'api-key'` it reads `ANTHROPIC_API_KEY` with `readSecret` and uses `EventsUsageRecorder`. For
  `auth: 'claude-code'` it throws `Error('llm.auth claude-code is not implemented yet (T-010, Q-003)')`.
- Fixtures are recorded response JSON with ids and content that a human can read. They contain no API key and no
  real page data.

## Work
- [ ] Write `anthropic-client.ts` and `anthropic.ts`; check the installed SDK's `.d.ts` for type names first.
- [ ] Write `events-usage-recorder.ts` on `appendEvent` (T-005).
- [ ] Write `index.ts` with the factory.
- [ ] Write the four fixtures, `test/llm/anthropic-gateway.test.ts` and `test/llm/events-usage-recorder.test.ts`
      (DB test: `withTestDb()`, `describe.skipIf(!hasTestDb())`).
- [ ] Run `npm run typecheck`, `npm run lint` and
      `npx vitest run test/llm/anthropic-gateway.test.ts test/llm/events-usage-recorder.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/llm/anthropic-gateway.test.ts test/llm/events-usage-recorder.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Call the real API from any test, or read `ANTHROPIC_API_KEY` in tests.
- Log request or response bodies at `info` (page content and prompts go to `debug` only; secrets never).
- Implement batches (T-008) or the Claude Code path (T-010).

## Handoff log
- planner 2026-12-10: split from requirement 01. The SDK retries 429/5xx itself (maxRetries 2), and the gateway
  only maps the final error. `createLlmGateway` refuses `claude-code` until Q-003/T-010.
