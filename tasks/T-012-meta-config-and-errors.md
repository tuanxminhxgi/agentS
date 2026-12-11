---
id: T-012
title: Add the meta config section and typed Graph API error mapping
status: doing
deps: [T-003]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config-meta.test.ts test/meta/errors.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T01:29:01.818Z
complexity: M
tier: standard
prefer-agent: null
domains: []
touches:
  - "src/core/config/app-schema.ts"
  - "config/app.yaml"
  - "src/meta/errors.ts"
  - "test/core/config-meta.test.ts"
  - "test/meta/errors.test.ts"
  - "test/fixtures/meta/errors/**"
  - "test/core/config-meta-edges.test.ts"
  - "test/meta/errors-edges.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-012 · Add the meta config section and typed Graph API error mapping

Area: meta-graph
Depends on: T-003
File: `src/meta/errors.ts`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
Every Meta task needs the same two foundations: config values that change with Graph API versions (API version,
schedule window, retry and rate-limit thresholds, insight metric names) and one set of typed errors, so callers
(the pipeline, the watchdog) can tell an expired token from a throttle from a policy block. This is the only task
of requirement 02 that edits the app config schema.

## Orchestration analysis
1. End goal: `AppConfig.meta` exists with validated defaults, and `mapGraphError()` turns any Graph error
   response into the right typed `MetaError` subclass.
2. Subtasks: (a) `meta` section in `app-schema.ts` and `config/app.yaml`; (b) `src/meta/errors.ts` (classes,
   `mapGraphError`, `isRetryable`); (c) error fixtures (one JSON body per row of the mapping table); (d) tests.
3. Dependencies between subtasks: (a) and (b) are independent; (c) before the errors test; (d) last.
4. What can run independently or in parallel: (a) and (b) inside the task. The task itself is first in the
   requirement: T-013 builds on both parts. It does not conflict with T-004..T-010 (no shared files); it only
   follows T-003, which creates `app-schema.ts`.
5. Expertise and tools: zod v4 (`.prefault`, refinements), Graph API error codes (table in the context pack), vitest.
6. Validation: the config test parses `config/app.yaml` and an app config without `meta` (defaults applied in every
   nested object), and rejects `graphApiVersion: "24"`, `slowDownAtPercent >= stopAtPercent`, an empty
   `postMetrics` list and an unknown key under `meta`. The errors test feeds each fixture through `mapGraphError`
   and asserts the class, `kind`, `code`, `subcode`, `fbtraceId`, `retryable`; a non-JSON 502 body gives
   `MetaTransientError`; an empty 400 body gives `MetaInvalidRequestError`; `retryAfterMs` is set from
   `estimated_time_to_regain_access` when given.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config-meta.test.ts test/meta/errors.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/core/config/app-schema.ts`: add `meta: MetaConfigSchema` (strict, `.prefault({})`) to `AppConfigSchema` and
  `export const MetaConfigSchema`, `export type MetaConfig = z.infer<typeof MetaConfigSchema>`. Fields and defaults
  exactly as in the context pack's `meta` block. Bounds: `requestTimeoutMs` 1000..120000;
  `schedule.minLeadMinutes` int 1..1440; `schedule.maxLeadDays` int 1..180; `schedule.safetyMarginSeconds` int
  0..3600; `retry.maxAttempts` int 1..10; `retry.baseDelayMs` int 10..60000; `retry.maxDelayMs` int >= baseDelayMs;
  `rateLimit.*Percent` int 1..100 with `slowDownAtPercent < stopAtPercent`; `rateLimit.*Ms` int >= 0;
  `photo.maxBytes` int 1..10_000_000; `status.publishGraceMinutes` int 0..1440; `insights.postMetrics` and
  `insights.pageMetrics` non-empty arrays of `/^[a-z0-9_]+$/`; `baseUrl` an https URL without a trailing slash.
- `config/app.yaml`: add the `meta:` block with every default spelled out and a comment per group; the comment on
  `graphApiVersion` and `insights` says "check the Graph API changelog when bumping; metric names change between
  versions".
- `src/meta/errors.ts`:
  - `export type MetaErrorKind = 'auth' | 'permission' | 'restricted' | 'rate-limit' | 'transient' | 'not-found' | 'invalid-request' | 'schedule-window' | 'publish-in-progress'`
  - `export class MetaError extends Error { readonly kind: MetaErrorKind; readonly code: number | null; readonly subcode: number | null; readonly httpStatus: number | null; readonly fbtraceId: string | null; readonly retryable: boolean }`
  - Subclasses `MetaAuthError`, `MetaPermissionError`, `MetaRestrictedError`, `MetaRateLimitError` (adds
    `readonly retryAfterMs: number | null`), `MetaTransientError`, `MetaNotFoundError`, `MetaInvalidRequestError`,
    `MetaScheduleWindowError`, `MetaPublishInProgressError`. Each sets `name` to its class name.
  - `export function mapGraphError(input: { httpStatus: number; body: unknown; usage?: { regainAccessMinutes: number | null } }): MetaError`
    - first match wins, in the order of the context pack's table. Never throws; an unparseable body is treated as
    `{}`. Message: `Graph API <kind> error <code>[/<subcode>]: <meta message> (fbtrace <id>)`, or
    `Graph API <kind> error: HTTP <status>` when there is no error object.
  - `export function transientFromNetwork(cause: unknown): MetaTransientError` (fetch threw or timed out; message
    `Graph API transient error: network: <cause name>`, no URL in it).
  - `export function isRetryable(e: unknown): boolean` (true only for `MetaRateLimitError` and `MetaTransientError`).
- Assumption (planner): Graph API version default `v24.0`, insight defaults
  `post_media_view, post_clicks, post_reactions_by_type_total` / `page_media_view, page_post_engagements, page_follows`.
  Why: both are config, the agent cannot confirm Meta's current docs, and the owner's manual `meta:insights` run
  (T-019) shows whether a name is rejected; T-016 reports rejected names instead of failing. Alternatives: the
  older `*_impressions` metrics; leave the lists empty and require the owner to fill them.
- Assumption (planner): code 368 gets its own `MetaRestrictedError`, and codes 80000-80014 count as rate limits.
  Why: the watchdog (requirement 06) must tell a policy block from a permission loss, and 8000x are Meta's
  business-use-case throttles. Alternatives: only the codes the requirement lists.

## Work
- [ ] Add `MetaConfigSchema` to `app-schema.ts` and the `meta:` block to `config/app.yaml`.
- [ ] Write `src/meta/errors.ts`.
- [ ] Write fixtures `test/fixtures/meta/errors/<case>.json` (`{ httpStatus, body }`): 190, 190/463, 102, 10, 200,
      294, 368, 4, 17, 32, 613, 80001 (with usage), 100/33, 803, 1, 2, `is_transient`, 500 HTML body, 100 plain.
- [ ] Write `test/core/config-meta.test.ts` and `test/meta/errors.test.ts` per the analysis.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/core/config-meta.test.ts test/meta/errors.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/core/config-meta.test.ts test/meta/errors.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0 (T-003's `test/core/config.test.ts` still passes through the affected run)

## Do not
- Edit `page-schema.ts`, `loader.ts` or the T-003 fixtures (the `meta` defaults keep them valid).
- Do any HTTP, retry or token handling (T-013).
- Put a token or a real page id in a fixture.

## Handoff log
- planner 2026-12-10: split from requirement 02 as its config and error foundation (the only task editing
  `app-schema.ts`). Assumptions: version/metric defaults in config, confirmed by the owner's manual run; code 368 and
  8000x mapped explicitly.
- developer 2026-12-11: added `MetaConfigSchema`, the `meta:` yaml block, `src/meta/errors.ts`, 19 fixtures and 2 test files (added to `touches`: the Contract and Work list require them).
  Decided: `mapGraphError` also parses a JSON-text body; the 80001 fixture carries `usage`; `retryAfterMs` is null for 0 minutes; the network error keeps no `cause` (it may hold the URL).
  Checks: typecheck, lint, the 2 new test files (53 tests) pass; `agentq task tests affected --run` exited 0 with no output, so which tests it ran is not shown. Nothing left; verifier to confirm.
  Denied (extra diagnostic, not a verify line): `agentq task tests affected --run; echo "exit=$?"; agentq task tests affected; echo "exit=$?"; git status --short`.
  Also denied, so the outcome block is unchecked: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-012 && agentq task outcome check --file logs/T-012-outcome.md`.
- qa 2026-12-11: added `test/core/config-meta-edges.test.ts` and `test/meta/errors-edges.test.ts`; those plus the 2 task test files (127 tests), typecheck and lint pass. Report: `reports/T-012.qa.json`.
  Decided: no bug filed. `agentq task tests affected --run` printed nothing, so which tests it selected is not shown. `touches` lists 3 test entries twice (harmless) and not the 2 new qa files; front-matter left as is.
  Left: verifier to run the `verify:` lines.
- developer 2026-12-11 (second pass): re-ran the 4 `verify:` lines on the current tree; all exit 0 (task test files: 53 passed; the affected run again printed nothing).
  Decided: no code change, since no bug or failure was handed over. Nothing left for the developer; verifier to confirm.
  Denied, so the outcome block is unchecked: `agentq task outcome check --file logs/T-012-outcome.md`.
- qa 2026-12-11 (second pass): re-checked the change against the Contract and context pack; the 4 test files (127 tests), typecheck and lint pass; `agentq task tests affected --run` again printed nothing. Report rewritten.
  Decided: no bug filed, no new test added. The earlier qa note on `touches` no longer applies: it now lists each test file once, including the 2 edge files.
  Left: verifier to confirm.
