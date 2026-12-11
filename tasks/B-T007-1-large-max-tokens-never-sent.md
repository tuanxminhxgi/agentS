---
id: B-T007-1
parent: T-007
title: With llm.maxTokens (or a request maxTokens) above about 21,333 the gateway fails every call before sending it
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/llm/anthropic-gateway-max-tokens.test.ts
touches:
  - src/llm/anthropic-client.ts
  - src/llm/anthropic.ts
rounds: 0
owner: null
updated: null
---

# B-T007-1 · A large max_tokens is accepted by config but the request is never sent

## Summary
The config schema accepts `llm.maxTokens` up to 64000, but with the client from `createAnthropicClient` the SDK
rejects large non-streaming requests locally, so `generate()` always throws a non-retryable `LlmApiError`.

## Environment
- Commit: 1b638e2 plus the uncommitted T-007 diff
- Worktree / branch: `.claude/worktrees/T-007`, `agent/T-007`
- Commands run: `npx vitest run test/llm/anthropic-gateway-max-tokens.test.ts`
- Relevant environment variables: none needed (the test stubs `fetch` and uses a made-up key)

## Steps to reproduce
1. Set `llm.maxTokens: 32000` (valid: the schema's maximum is 64000), or pass `maxTokens: 32000` in a request.
2. Build the gateway with `createAnthropicClient(key)`, as `createLlmGateway` does (no `timeoutMs`).
3. Call `generate()`.

## Expected
The Messages request is sent with `max_tokens: 32000` ("`max_tokens` comes from the request or the config").

## Actual
No request is sent. The SDK throws "Streaming is required for operations that may take longer than 10 minutes",
the gateway maps it to `LlmApiError` with `retryable: false`, and records an `api_error` usage. 21000 works;
32000 and 64000 fail.

## Evidence
```
 ❯ test/llm/anthropic-gateway-max-tokens.test.ts (3 tests | 2 failed) 22ms
   ❯ AnthropicGateway with a large max_tokens (3)
     × sends the request with llm.maxTokens 32000 2ms
     × sends the request with llm.maxTokens 64000 1ms

LlmApiError: Anthropic API call failed: Streaming is required for operations that may take longer than 10 minutes. See https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript#long-requests for more details
 ❯ toLlmApiError src/llm/anthropic.ts:53:10
 ❯ AnthropicGateway.send src/llm/anthropic.ts:130:13
 ❯ AnthropicGateway.generate src/llm/anthropic.ts:95:34
 ❯ test/llm/anthropic-gateway-max-tokens.test.ts:40:19

Caused by: AnthropicError: Streaming is required for operations that may take longer than 10 minutes. See https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript#long-requests for more details
 ❯ Anthropic.calculateNonstreamingTimeout ../../../node_modules/@anthropic-ai/sdk/client.mjs:1001:23
 ❯ Messages.create ../../../node_modules/@anthropic-ai/sdk/resources/messages/messages.mjs:359:40

 Test Files  1 failed (1)
      Tests  2 failed | 1 passed (3)
```

## Suspected code
`src/llm/anthropic-client.ts:24-28`: `timeout` is passed only when `opts.timeoutMs` is given, and the factory in
`src/llm/index.ts` gives none. Likely fix (not tried): always pass an explicit client timeout, which should turn
the SDK's non-streaming guard off. Streaming would change the `AnthropicLike` contract.

## Repro test
`test/llm/anthropic-gateway-max-tokens.test.ts`

## Handoff log
- fixer 2026-12-11: root cause: the client had no explicit timeout, so the SDK's non-streaming guard refused a large `max_tokens`. The fix is already on `agent/T-007` (WIP bf25694): `createAnthropicClient` always passes `timeout` (default 30 min). I changed no code and not the repro test.
  Because the fix was already there, I did not see the repro fail myself. Now: repro 3/3, task tests 22/22, typecheck, lint and `tests affected --run` all exit 0. The live API is untried.
  Trade-off: a hung call waits 30 min per attempt, not 10. `logs/T-007-developer-outcome.md` is a scratch file in that WIP commit and should be dropped before integration.
  Denied ("This command requires approval"), so the outcome block is unchecked: `agentq task outcome check --file logs/B-T007-1-fixer-outcome.md` (that file is scratch too, untracked).
