---
id: T-002
title: Add structured JSON logging (pino) with page_id/run_id/stage context and secret redaction
status: doing
deps: [T-001]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/logger.test.ts test/core/secrets.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-10T17:00:01.570Z
complexity: S
tier: light
domains: []
risk: medium
touches:
  - src/core/logger.ts
  - src/core/secrets.ts
  - test/core/logger.test.ts
  - test/core/secrets.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-config
workflow: null
---

# T-002 · Add structured JSON logging (pino) with page_id/run_id/stage context and secret redaction

Area: foundation
Depends on: T-001
File: `src/core/logger.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
Every stage of the unattended daily run must be traceable per page and per run. Tokens and API keys must never
end up in log files. One logger factory gives every module the same JSON shape and the same redaction.

## Orchestration analysis
1. End goal: `createLogger()` returns a pino logger that writes JSON lines with `page_id`, `run_id`, `stage` when
   given. It never prints the value of a secret environment variable or a secret-named field.
2. Subtasks: (a) `src/core/secrets.ts`: the list of secret env names, `readSecret`, `secretValues`;
   (b) `src/core/logger.ts`: factory, context child, key-based and value-based redaction; (c) tests for both.
3. Dependencies between subtasks: (a) before (b); tests with each.
4. What can run independently or in parallel: runs in parallel with T-003 and T-004 (no shared files).
5. Expertise and tools: pino options (`redact`, `formatters.log`, destination stream), vitest.
6. Validation: the tests capture the logger output through an in-memory destination stream. They assert
   the context fields, the key-based redaction (`token`, `apiKey`, `authorization`), the value-based redaction
   (a fake `ANTHROPIC_API_KEY` value inside a message string and inside a nested object), and the
   `readSecret` error on a missing variable.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/logger.test.ts test/core/secrets.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/core/secrets.ts`:
  - `export const SECRET_ENV_NAMES = ['ANTHROPIC_API_KEY', 'DATABASE_URL', 'TEST_DATABASE_URL', 'META_SYSTEM_USER_TOKEN', 'META_APP_SECRET'] as const`
  - `export function readSecret(name: (typeof SECRET_ENV_NAMES)[number], env?: NodeJS.ProcessEnv): string`.
    It throws `Error("missing environment variable <NAME>")` when the variable is empty or unset, and the error
    message never contains a value.
  - `export function secretValues(env?: NodeJS.ProcessEnv): string[]`: the non-empty values of the secret
    variables with length >= 8. The password part of a `postgres://user:pass@` URL is included on its own.
- `src/core/logger.ts`:
  - `export type Logger = pino.Logger`
  - `export interface LogContext { pageId?: PageId | null; runId?: RunId; stage?: string }`
  - `export function createLogger(opts?: { level?: string; env?: NodeJS.ProcessEnv; destination?: pino.DestinationStream }): Logger`.
    The level is `opts.level ?? env.LOG_LEVEL ?? 'info'`, and the output is JSON to stdout by default.
  - `export function withContext(logger: Logger, ctx: LogContext): Logger`: a child logger with `page_id`, `run_id`
    and `stage` (only the keys that are set).
  - Redaction as described in the context pack: pino `redact` key paths, censor `[REDACTED]`, plus a value
    scrubber over all strings in the log object (deep, cycle-safe, max depth 8).

## Work
- [ ] Write `src/core/secrets.ts` and `test/core/secrets.test.ts`.
- [ ] Write `src/core/logger.ts` and `test/core/logger.test.ts` (in-memory destination, parse each JSON line).
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/core/logger.test.ts test/core/secrets.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/core/logger.test.ts test/core/secrets.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Add a pretty printer or a log file transport (stdout JSON only; the runner decides where it goes later).
- Log any env value in tests' failure messages.

## Handoff log
- planner 2026-12-10: split from requirement 01. Redaction is by key name AND by secret value, because the later
  Graph API code may embed tokens in URLs.
- developer 2026-12-10: STOPPED on a denied command; no source or test files written, no verify command run. Denied:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-002 && cat node_modules/pino-std-serializers/lib/err.js node_modules/pino-std-serializers/lib/err-helpers.js node_modules/pino-std-serializers/lib/err-proto.js node_modules/pino/lib/tools.js; grep -n "streamWrite\|logMethod\|formatters" node_modules/pino/pino.d.ts`
- It was a read-only look at pino internals; a re-run can use the Read/Grep tools for that. Left: the whole Contract.
- Design notes (not yet verified): `formatters.log` likely misses `msg` and child bindings (check `hooks.streamWrite`);
  `*.token`-style redact paths do not match top-level keys, so list `token`, `apiKey`, etc. too.
- developer 2026-12-10: also denied, so the final outcome block is unchecked:
  `agentq task outcome check --file logs/T-002-developer-outcome.md`
- developer 2026-12-11: fixed the red by implementing the Contract (secrets, logger, tests); the 4 verify commands exit 0 (`tests affected` printed nothing). Added `streamWrite` (covers `msg`/bindings) and top-level redact paths.
  Limits: key redaction reaches one level only; passwords under 8 chars are not scrubbed alone. Outcome check not re-run (denied earlier).
- qa 2026-12-11: STOPPED on a blocked command; QA is incomplete. Blocked: `cat package.json tsconfig*.json vitest.config.* eslint.config.*; ls node_modules/pino/lib`
  (error: `ls` in `/home/martin/Desktop/project/agentS/node_modules/pino/lib` is outside the allowed directory, this worktree).
- Done: read the role file, task, bug template and the logger, secrets and ids sources. No tests written or run, no bugs filed, no `reports/T-002.qa.json`.
- Left: all of QA (edge-case tests, the task's tests, `tests affected`, report). A re-run should not list `node_modules` from the shell.
