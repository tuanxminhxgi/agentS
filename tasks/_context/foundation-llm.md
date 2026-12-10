# Context pack: foundation-llm

Tasks: T-006 (gateway interface, structured output, fake), T-007 (Anthropic Messages implementation + usage
to `events`), T-008 (Anthropic Message Batches), T-010 (Claude Code headless gateway + sequential batches; the
default `llm.auth` after Q-003 = B).
Requirement: `requirements/01-project-foundation.md`.

## Project conventions (fixed by T-001, do not re-decide)

- Node.js >= 22, npm, ESM, TypeScript strict, `NodeNext` imports with `.js` suffix, run through `tsx`.
- Tests: vitest, `test/**/*.test.ts`; recorded API responses under `test/fixtures/llm/*.json`.
  **No test touches the network or a real model**: the SDK client is always injected and faked.
- ESLint already forbids importing `@anthropic-ai/sdk` outside `src/llm/**` (requirement constraint).
- Dependencies installed by T-001: `@anthropic-ai/sdk`, `zod` (v4: `z.toJSONSchema(schema)` exists). Do not add any.
- `src/core/ids.ts`: `PageId`, `RunId`. Config (T-003): `AppConfig['llm']` =
  `{ auth: 'api-key' | 'claude-code', defaultModel: string, models: Record<string, string>, maxTokens: number }`
  with `defaultModel` = `claude-opus-5-5`. Secrets only from env: `ANTHROPIC_API_KEY`.

## Gateway contract (T-006 writes it; later tasks implement it)

```ts
// src/llm/types.ts
export type LlmRole = string;                       // 'triage' | 'writer' | 'reviewer' | 'analyst' | 'moderator' | ...
export interface LlmCallContext { pageId: PageId | null; runId: RunId; stage: string }
export interface LlmMessage { role: 'user' | 'assistant'; content: string }
export interface StructuredRequest<T> {
  role: LlmRole; context: LlmCallContext;
  cachedPrefix?: string;   // stable page-profile prefix: sent first in `system`, marked for prompt caching
  system?: string;         // per-call instructions, after the cached prefix, not cached
  messages: LlmMessage[];
  schemaName: string;      // snake_case, used as the forced tool name
  schema: z.ZodType<T>;
  maxTokens?: number;      // default from config
}
export interface LlmUsage { inputTokens: number; outputTokens: number; cacheCreationInputTokens: number; cacheReadInputTokens: number }
export interface StructuredResult<T> { value: T; model: string; usage: LlmUsage; stopReason: string }
export interface LlmGateway { generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> }

export interface BatchItem<T> { customId: string; request: StructuredRequest<T> }
export type BatchItemResult<T> =
  | { customId: string; ok: true; result: StructuredResult<T> }
  | { customId: string; ok: false; error: LlmError };
export interface LlmBatchGateway {
  submitBatch<T>(items: BatchItem<T>[]): Promise<{ batchId: string }>;
  fetchBatch<T>(batchId: string, schema: z.ZodType<T>, contexts: Record<string, LlmCallContext>):
    Promise<{ status: 'in_progress' } | { status: 'ended'; items: BatchItemResult<T>[] }>;
}
```

- Errors (`src/llm/errors.ts`), all extend `LlmError` with `kind` and the call's `usage` when known:
  `LlmRefusalError` (`stop_reason: refusal`), `LlmMaxTokensError` (`stop_reason: max_tokens` - the reply was cut,
  never parse a truncated reply), `LlmParseError` (reply does not match the zod schema; carries the zod issues),
  `LlmApiError` (transport/API error; `retryable: boolean`).
- Usage: `src/llm/usage.ts` - `interface UsageRecorder { record(u: UsageRecord): Promise<void> }`,
  `UsageRecord = { context, role, model, usage, stopReason, outcome: 'ok' | 'refusal' | 'max_tokens' | 'parse_error' | 'api_error', batchId?: string, customId?: string }`,
  `InMemoryUsageRecorder` for tests. **Every** call records usage exactly once - including refusals, truncations
  and parse failures (they cost tokens too).
- Model per role: `modelForRole(llm: AppConfig['llm'], role): string` = `llm.models[role] ?? llm.defaultModel`.

## Structured output decision

- Assumption (planner, T-006): structured output uses a **forced tool call** - one tool named `schemaName` whose
  `input_schema` is `z.toJSONSchema(schema)`, `tool_choice: { type: 'tool', name: schemaName }`; the reply's
  `tool_use.input` is validated with `schema.safeParse`. Alternatives: the API's native JSON-schema output format
  (newer, beta header); free-text JSON + parsing (fragile). Keep the conversion in ONE function
  (`toToolDefinition`) so switching later is one edit.
- `stop_reason` handling (`src/llm/outcome.ts`, shared by every implementation): `refusal` -> `LlmRefusalError`;
  `max_tokens` -> `LlmMaxTokensError`; `tool_use` / `end_turn` -> parse; anything else (`pause_turn`,
  `stop_sequence`, unknown) -> `LlmParseError` with the reason. No automatic retry on refusal.

## Anthropic SDK facts (T-007, T-008)

- `new Anthropic({ apiKey, maxRetries, timeout })`. Inject a narrow interface instead of the class:
  `AnthropicLike = { messages: { create(params): Promise<Message>; batches: { create(params); retrieve(id); results(id) } } }`.
- Prompt caching: put the cached prefix as the first `system` text block with
  `cache_control: { type: 'ephemeral' }`; the per-call `system` text goes in a second block without it. Tools are
  part of the cached prefix order (tools -> system -> messages), so keep tool definitions stable per schema.
  A prefix below the model's minimum cacheable length is simply not cached (no error).
- `Message.usage`: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`
  (the last two may be null/absent -> 0). `Message.stop_reason`: `end_turn` | `max_tokens` | `stop_sequence` |
  `tool_use` | `pause_turn` | `refusal`.
- Batches: `messages.batches.create({ requests: [{ custom_id, params }] })` -> `{ id, processing_status }`;
  `retrieve(id)` -> `processing_status` `in_progress` | `canceling` | `ended`; `results(id)` -> async iterable of
  `{ custom_id, result: { type: 'succeeded', message } | { type: 'errored', error } | { type: 'canceled' } | { type: 'expired' } }`.
  `custom_id` must match `^[a-zA-Z0-9_-]{1,64}$`. Results arrive in any order - match by `custom_id`.
- SDK errors: `Anthropic.APIError` subclasses with `status`; 429/5xx/529 overloaded are retryable.
- Check the installed SDK's `.d.ts` for exact type names before writing types; do not guess.

## Usage in `events` (T-007)

- `src/llm/events-usage-recorder.ts`: `EventsUsageRecorder` implements `UsageRecorder` by calling `appendEvent`
  from `src/db/repositories/events.ts` (T-005) with `type: 'llm.usage'`, `page_id`/`run_id`/`stage` from the
  context, `payload: { role, model, outcome, stopReason, inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens, batchId?, customId? }`.

## Already known - do not search again

- No other module imports the SDK; requirement 03/04/05/06 call the gateway through `LlmGateway`/`LlmBatchGateway`
  and use `FakeLlmGateway` (`src/llm/fake.ts`) in their tests.
- Q-003 answered **B**: Claude Code headless (`claude -p`, Claude Max subscription) ships first. T-010 makes it
  the default `llm.auth` and gives `claude-code` a `SequentialBatchGateway` (items run one at a time through
  `LlmGateway`, results in memory only). T-007/T-008 still build the API-key path (requirement scope). Their
  "claude-code is refused" factory branches are temporary; T-010 replaces them.
- Q-004 (cheaper models per role) changes only `config/app.yaml` values - code must not hard-code model ids.
