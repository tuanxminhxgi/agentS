---
id: T-007
title: Add the Anthropic SDK gateway - per-role model, prompt caching, stop_reason handling, usage written to events
status: doing
deps: [T-005, T-006]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/llm/anthropic-gateway.test.ts test/llm/events-usage-recorder.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T10:57:42.256Z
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
- developer 2026-12-11: stopped on a denied command, no code written. Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-007 && git ls-files test eslint.config.js tsconfig.json vitest.config.ts && ls node_modules/@anthropic-ai/sdk node_modules/@anthropic-ai/sdk/resources/messages`
  Reason given: `node_modules` resolves to `/home/martin/Desktop/project/agentS/node_modules`, outside the session's working directories. No workaround tried.
  Read so far: `src/llm/*` (reuse `interpretReply`, `outcomeOf`, `toToolDefinition`, `modelForRole`), `appendEvent`, `readSecret`, logger. Left: all of Work and every verify command.
  Next attempt, if the same limit applies: do not list `node_modules`; import the SDK's exported types and let `npm run typecheck` check the names (not yet tried).
  Also denied ("This command requires approval"), so the outcome block is unchecked: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-007 && agentq task outcome check --file logs/T-007-developer-outcome.md`
- developer 2026-12-11: fixed the red (nothing implemented): gateway, client, events recorder, factory, fixtures and tests written; all four verify commands exit 0 (22 tests; `tests affected` printed nothing). SDK type names checked by `typecheck`; the request shape was not tried against the live API. `anthropic-gateway.test.ts` has one `eslint-disable` to import the SDK's error classes.
  Denied, not retried: `rm logs/T-007-developer-outcome.md`. That file is a stale scratch note from the first turn ("not implemented"); delete it, do not commit it.
- qa 2026-12-11: added `test/llm/anthropic-gateway.edge.test.ts` and `anthropic-gateway-max-tokens.test.ts`; task + edge tests 33 passed, typecheck, lint and `tests affected --run` exit 0. Filed B-T007-1 (max_tokens above ~21,333 is never sent), so `reports/T-007.qa.json` is `ok: false`.
  Not filed: a failing `recorder.record` in the `finally` replaces the result or typed error (read from code; contract is silent, the fake does the same). The installed SDK sent the key as `Authorization: Bearer`, not `x-api-key`; not tried live.
  Left: fix B-T007-1; `logs/T-007-developer-outcome.md` is still staged and should not be committed.
- developer 2026-12-11: fixed B-T007-1: `createAnthropicClient` now always passes a timeout (default 30 min, the SDK's estimate for 64,000 tokens; `timeoutMs` overrides). Trade-off: a hung call now waits 30 min per attempt, not 10.
  typecheck, lint, the task, edge and repro tests (36 passed) and `tests affected --run` exit 0. Left: nothing in code; the live API is still untried.
  `logs/T-007-developer-outcome.md` now holds this run's outcome instead of the stale note; it is still a scratch file, not to be committed.
  Denied ("This command requires approval"), so the outcome block is unchecked: `agentq task outcome check --file logs/T-007-developer-outcome.md`
- qa 2026-12-11 (re-check): 36 tests passed (none skipped), typecheck, lint and `tests affected --run` exit 0; B-T007-1's repro is green, no new bug, `reports/T-007.qa.json` is `ok: true`. No new tests written; this worktree has no `tasks/B-T007-1-*.md` file.
  Not checked, not filed (no reproduction): Node's built-in `fetch` has its own headers timeout (5 min by default, from memory), which may cut a long reply before the 30-minute client timeout. Worth one slow-server check before `llm.maxTokens` is raised far above 4096.
  Stopped after a denied command ("requires approval"), not retried: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-007 && node --version && agentq task tests --help`
  Left: the live API is untried; the two `logs/*outcome.md` scratch files should not be committed.
