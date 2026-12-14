---
id: T-010
title: Add the Claude Code headless gateway as the default llm.auth, with batch jobs run as sequential calls
status: done
deps: [T-008]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/llm/claude-code-gateway.test.ts test/llm/sequential-batch.test.ts
  - grep -q "auth: claude-code" config/app.yaml
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-14T15:01:28.366Z
complexity: M
tier: standard
domains: []
risk: medium
touches:
  - src/llm/claude-code.ts
  - src/llm/sequential-batch.ts
  - src/llm/index.ts
  - src/core/config/app-schema.ts
  - config/app.yaml
  - test/llm/claude-code-gateway.test.ts
  - test/llm/sequential-batch.test.ts
  - test/llm/anthropic-gateway.test.ts
  - test/llm/anthropic-batches.test.ts
  - test/core/config.test.ts
  - test/fixtures/llm/claude-code-result.json
  - test/fixtures/llm/claude-code-invalid.json
  - test/fixtures/llm/claude-code-refusal.json
  - test/fixtures/llm/claude-code-error.json
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-llm
workflow: null
---

# T-010 · Add the Claude Code headless gateway as the default llm.auth, with batch jobs run as sequential calls

Area: foundation
Depends on: T-008
File: `src/llm/claude-code.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
The owner answered Q-003 with **B**: Claude Code headless (`claude -p`) on the owner's Claude Max subscription
ships first and is the default `llm.auth`. Every Claude call in the harness goes through `LlmGateway`, so this
task adds a second implementation behind it. `LlmBatchGateway` is also used by the daily bulk jobs
(requirements 03/04), and the subscription has no Message Batches. So `claude-code` also gets a batch gateway that
runs the items one after another through the normal gateway. The API-key path (T-007, T-008) stays and is
selected with `llm.auth: api-key`.

## Orchestration analysis
1. End goal: `ClaudeCodeGateway implements LlmGateway`. It runs `claude -p` through an injected runner, sends the
   prompt on stdin, gets back the value typed by the zod schema or a typed `LlmError`, and records usage once per
   call. `SequentialBatchGateway implements LlmBatchGateway` runs batch items one at a time through any
   `LlmGateway`. `createLlmGateway` / `createLlmBatchGateway` build these for `auth: 'claude-code'`, and
   `claude-code` is the default in the schema and in `config/app.yaml`.
2. Subtasks: (a) `claude-code.ts`: args/stdin builder, `spawnClaude` runner, result parsing, error mapping, usage;
   (b) `sequential-batch.ts`; (c) factory wiring in `src/llm/index.ts`; (d) flip the `llm.auth` default in
   `app-schema.ts` and `config/app.yaml`; (e) fixtures + tests, and update earlier tests that assert the old
   "claude-code is refused" / "default api-key" behaviour.
3. Dependencies between subtasks: (a) and (b) are independent (b only needs the `LlmGateway` interface); (c)
   needs both; (d) is independent; (e) goes with each. Against other tasks: T-010 comes after T-008 because both
   edit `src/llm/index.ts`. It shares `app-schema.ts` and `config/app.yaml` with T-012 (meta config). The overlap
   in `touches` keeps them from running together, and each only adds or changes its own key.
4. What can run independently or in parallel: anything outside `src/llm/**` and the two config files, for
   example the Meta tasks T-013..T-017 and T-009 (doctor). T-011 (docs) does not wait for this task. Its text
   marks `claude-code` as pending, so it needs a docs follow-up once this task lands (see Handoff log).
5. Expertise and tools: Claude Code CLI headless mode (`-p`, `--output-format json` and its result object, the
   flags that set the model and system prompt, disable tools, skip settings/MCP and skip session persistence;
   check `claude --help` on the installed version), Node `child_process.spawn` with stdin, a timeout and kill,
   zod v4 (`z.toJSONSchema`, `safeParse`), vitest with an injected fake runner.
6. Validation: `test/llm/claude-code-gateway.test.ts` injects a fake `ClaudeRunner` that captures
   `(args, stdin, opts)` and returns the recorded fixtures. It checks these things:
   - the model comes from `modelForRole` (role override and default);
   - the args request JSON output and allow no tools;
   - the prompt (cached prefix, system, messages) is in stdin and appears in no argv element;
   - `opts.env` has no `ANTHROPIC_API_KEY` even when the parent env has one;
   - `opts.cwd` is not the repository directory;
   - `claude-code-result.json` gives the typed value and its usage;
   - `claude-code-invalid.json` gives `LlmParseError`, `claude-code-refusal.json` gives `LlmRefusalError`, and
     `claude-code-error.json` (a usage-limit error result) gives `LlmApiError` with `retryable: true`;
   - a non-zero exit with unparseable stdout gives `LlmApiError` with `retryable: false`, and a runner timeout
     gives `LlmApiError` with `retryable: true`;
   - `InMemoryUsageRecorder` holds exactly one record per call, with the right `outcome`, for each case above;
   - `createLlmGateway` with `auth: 'claude-code'` returns a `ClaudeCodeGateway` and `createLlmBatchGateway`
     returns a `SequentialBatchGateway`, both with a stub `db` and no query run;
   - `AppConfigSchema` gives `llm.auth === 'claude-code'` when `auth` is omitted.

   `test/llm/sequential-batch.test.ts` uses `FakeLlmGateway`. It checks that items run in submit order and never
   overlap (the fake records start/end). It checks that an invalid or duplicate `customId` and an empty batch are
   rejected before any call. Each item's `LlmError` becomes an `ok: false` item, and the other items still run.
   `fetchBatch` returns `ended` with the same items on every call and never calls the gateway again. An unknown
   `batchId` gives `LlmApiError` with `retryable: false`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/llm/claude-code-gateway.test.ts test/llm/sequential-batch.test.ts`;
   `grep -q "auth: claude-code" config/app.yaml`; `agentq task tests affected --run`.

## Contract
- `src/llm/claude-code.ts`:
  - `export type ClaudeRunner = (args: string[], stdin: string, opts: { timeoutMs: number; env: NodeJS.ProcessEnv; cwd: string }) => Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }>`.
  - `export const spawnClaude: ClaudeRunner`. This is the real implementation, and tests never run it. It spawns
    `claude` without a shell, writes stdin and closes it. On timeout it sends SIGTERM, then SIGKILL after 5 s, and
    resolves with `timedOut: true`.
  - `export function buildClaudeInvocation<T>(req: StructuredRequest<T>, llm: AppConfig['llm']): { args: string[]; stdin: string }`
    is the one place that turns a request into CLI input:
    - Args: print mode, JSON output, `modelForRole(llm, req.role)`, no tools, no MCP servers, no setting
      sources and no session persistence. Use the installed CLI's real flag names from `claude --help`, and
      leave out any flag that version does not have.
    - The system prompt replaces Claude Code's default agent prompt. It is `cachedPrefix` first (stable, so the
      CLI's automatic caching can reuse it), then `system`. Pass it in a way that keeps page content out of argv,
      for example a file flag pointing to a temp file, or else at the top of stdin.
    - Structured output: if the CLI has a JSON-schema flag, pass `z.toJSONSchema(req.schema)` and read the
      structured field of the result. Otherwise, add an instruction to answer with only one JSON object that
      matches the schema, and parse the `result` text (strip one surrounding code fence). The schema is not page
      content, so it may go in argv.
  - `export class ClaudeCodeGateway implements LlmGateway { constructor(deps: { run: ClaudeRunner; llm: AppConfig['llm']; recorder: UsageRecorder; env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs?: number; logger?: Logger }) }`.
    - `timeoutMs` defaults to 300 000. `cwd` defaults to an empty directory under `os.tmpdir()`, created once, so
      the child never loads this repo's `CLAUDE.md`/`AGENTS.md`/`.claude` hooks.
    - The child env is the given env minus `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`, so the subscription
      login is used.
    - Map the result object's usage fields (missing → 0) to `LlmUsage`. Map its stop reason through the shared
      `src/llm/outcome.ts` handling (T-006) when the output has one; a refusal gives `LlmRefusalError`, a
      `max_tokens` gives `LlmMaxTokensError`. An error result (`is_error` or a non-success subtype) gives
      `LlmApiError`. It has `retryable: true` when the text names a usage or rate limit or overload, otherwise
      `false`. A timeout gives `LlmApiError` with `retryable: true`. A non-zero exit with no parseable result
      gives `LlmApiError` with `retryable: false`. Stderr is cut to 2 000 chars in the error and logged at `debug`.
    - Usage is recorded exactly once per call, on every path (zero usage with outcome `api_error` when nothing
      was parsed).
- `src/llm/sequential-batch.ts`:
  - `export class SequentialBatchGateway implements LlmBatchGateway { constructor(deps: { gateway: LlmGateway; newId?: () => string; logger?: Logger }) }`.
  - `submitBatch(items)`: validates first. Each `customId` must match `^[a-zA-Z0-9_-]{1,64}$` and be unique,
    and there must be at least one item (reuse T-008's validator if it is exported, otherwise write a local
    one). Then it `await`s `gateway.generate(item.request)` one item at a time, in order. An `LlmError` becomes
    `{ ok: false, error }`, and any other thrown value becomes `{ ok: false, error: LlmApiError(retryable: false) }`.
    The items are stored in memory under `seq_<id>`, and that id is returned once every item has run.
  - `fetchBatch(batchId, schema, contexts)`: a known id returns `{ status: 'ended', items }` (the same items on
    every call, no new gateway call, no new usage). An unknown id throws `LlmApiError` (`retryable: false`). Its
    message says that sequential batches live only in the process that submitted them and must be resubmitted.
  - Usage is recorded by the inner gateway during `submitBatch`, once per item, without `batchId`/`customId`.
- `src/llm/index.ts`:
  - `createLlmGateway`: `auth: 'claude-code'` returns
    `new ClaudeCodeGateway({ run: spawnClaude, llm: cfg.llm, recorder: new EventsUsageRecorder(deps.db), env: deps.env ?? process.env, logger: deps.logger })`.
  - `createLlmBatchGateway`: `auth: 'claude-code'` returns
    `new SequentialBatchGateway({ gateway: createLlmGateway(cfg, deps), logger: deps.logger })` and no longer
    throws.
  - The `api-key` branches stay unchanged. Also export `ClaudeCodeGateway` and `SequentialBatchGateway`.
- `src/core/config/app-schema.ts`: the `llm.auth` default changes from `'api-key'` to `'claude-code'`. Nothing
  else in the schema changes.
- `config/app.yaml`: `llm.auth: claude-code`, with a one-line comment: `api-key` enables Message Batches and
  explicit prompt caching (Q-003).
- Earlier tests: change `test/llm/anthropic-gateway.test.ts`, `test/llm/anthropic-batches.test.ts` and
  `test/core/config.test.ts` only where they assert the old behaviour (claude-code refused, default `api-key`).
  If they do not assert it, leave them alone.
- Assumption (planner): requests with more than one message are sent on stdin as a tagged transcript
  (`<user>…</user>` / `<assistant>…</assistant>`, in order) after the system part. Why: `claude -p` takes one
  prompt, and the current callers send a single user message. Alternatives: reject multi-message requests; the
  CLI's stream-JSON input (user turns only).
- Assumption (planner): sequential batch results are kept in memory only. Why: the subscription path has no
  server-side batch to resume, and requirement 07 owns the resumable runner (it resubmits on an unknown id).
  Alternatives: persist item results in `events` or a new table (needs a migration and a gate).

## Work
- [ ] Run `claude --help` (no prompt, no network) and write down which of the flags above exist, then write
      `claude-code.ts`.
- [ ] Write the four fixtures in the CLI's `--output-format json` result shape. Use readable ids, no real page
      data and no account details. Then write `test/llm/claude-code-gateway.test.ts`.
- [ ] Write `sequential-batch.ts` and `test/llm/sequential-batch.test.ts`.
- [ ] Wire both into `src/llm/index.ts`. Flip the default in `app-schema.ts` and `config/app.yaml`. Fix the earlier
      tests that assert the old behaviour.
- [ ] Run `npm run typecheck`, `npm run lint` and
      `npx vitest run test/llm/claude-code-gateway.test.ts test/llm/sequential-batch.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/llm/claude-code-gateway.test.ts test/llm/sequential-batch.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `grep -q "auth: claude-code" config/app.yaml` exits 0

## Do not
- Spawn the real `claude` CLI from a test, or run any prompt through it while developing.
- Put the prompt, the cached prefix or any page content in argv. Use stdin or a temp file.
- Run the child in the repository directory, or pass it `ANTHROPIC_API_KEY`.
- Run batch items concurrently, or fake Message Batch ids/status for the subscription path.
- Remove or change the `api-key` gateway or batch behaviour (T-007, T-008).
- Add dependencies.

## Handoff log
- planner 2026-12-10: written from the requirement's open question on auth; blocked on Q-003 (owner picks which
  auth ships first and must confirm the subscription terms allow unattended use).
- planner 2026-12-10: Rewritten for Q-003 = B. The owner chose Claude Code headless first, and the owner made
  the call on the subscription terms. Changes: the task is built now and `claude-code` becomes the default
  `llm.auth` (schema + `config/app.yaml`). It adds `SequentialBatchGateway`, because B says batch jobs run as
  sequential calls; this replaces the old "createLlmBatchGateway keeps refusing claude-code" rule. Assumptions:
  multi-message requests go as a tagged transcript; sequential batch results are in memory only. Left for
  later: T-011's docs describe `claude-code` as pending and need a follow-up docs task once this lands. `doctor`
  (T-009) does not check that `claude` is installed and logged in.
- 2026-12-11 supervisor (S-017, question-with-recommendation): escalate-human — T-010: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12 supervisor (S-085, question-with-recommendation): answer-recommended — Q-015 answered with its own recommendation
- 2026-12-14 developer (main session, at the owner's request): implemented on the main tree; all `verify:` commands pass
  (`agentq task verify`). `done` not run yet. `test/core/config.test.ts` default updated to `claude-code`.
  Unchecked: no prompt was sent to the real `claude` CLI, so `--tools ""`, `--setting-sources ""`, `--json-schema` and the
  result shape are untested against it (Q-015 = A). `maxTokens` is not applied in claude-code mode (no CLI flag used).
  `npx vitest run` has 11 failures in `test/pipeline/guards-*` that also occur on a clean HEAD (5583ab9).
  Follow-up: docs/foundation.md still says the default is `api-key`. The old worktree `.claude/worktrees/T-010` is unused.
- 2026-12-14 developer: at the owner's request, one real prompt went through `ClaudeCodeGateway` + `spawnClaude`
  (model claude-opus-5-5): exit 0, empty stderr, all flags accepted, `structured_output` and `usage` as expected,
  stop_reason `tool_use`. This supersedes the "Unchecked" note above, except for error, refusal and usage-limit result
  shapes (still only fixtures) and `maxTokens`.
