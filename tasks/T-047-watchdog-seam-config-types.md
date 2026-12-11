---
id: T-047
title: Add the watchdog seam - the watchdog config block, shared watchdog types and the git-ignored digest folder
status: doing
deps: [T-003]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config-watchdog.test.ts test/watchdog/types.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T01:22:55.007Z
complexity: S
tier: standard
domains: []
touches:
  - src/core/config/app-schema.ts
  - config/app.yaml
  - .gitignore
  - src/watchdog/types.ts
  - test/core/config-watchdog.test.ts
  - test/watchdog/types.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-047 · Add the watchdog seam - the watchdog config block, shared watchdog types and the git-ignored digest folder

Area: watchdog
Depends on: T-003
File: `src/watchdog/types.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
Requirement 06 is split into breakers, signals, moderation, orchestration, audit, digest and CLI tasks. Most of them
read thresholds from config and share the same types. Without a seam, each would edit `app-schema.ts`,
`config/app.yaml` (already claimed by five open tasks) and one type file. This task adds every connection point
once, with no watchdog behaviour, so T-048..T-055 never touch these files and can run in parallel.

## Orchestration analysis
1. End goal: `AppConfig.watchdog` exists with every default of the context pack table; `config/app.yaml` has the
   block written out; `src/watchdog/types.ts` exports the shared types; `reports/digest/` is git-ignored; existing
   configs still validate.
2. Subtasks: (a) `WatchdogConfigSchema` in `app-schema.ts`; (b) `watchdog:` block in `config/app.yaml`; (c)
   `types.ts`; (d) `.gitignore`; (e) tests.
3. Dependencies between subtasks: (a) before (b) and (e); (c), (d) independent; (e) last. Against other tasks:
   `app-schema.ts` / `config/app.yaml` are also edited by T-003, T-010, T-012, T-020, T-033; the `touches` overlap
   keeps them apart and each adds only its own key, so a rebase is a plain merge. `.gitignore` is also in T-033.
4. What can run independently or in parallel: inside the task (a)+(b), (c), (d). After it merges T-049 and T-053
   (and T-050, T-051 once their other deps land) run in parallel. T-048 does not need it.
5. Expertise and tools: zod v4 (strict objects, `.prefault({})`, `z.record`), the T-003 schema, vitest.
6. Validation: the config test fails if a connection point is missing - a minimal app config yields every
   `watchdog` default of the table (spot-check every group: `breakers.reach.dropRatio 0.3`, `breakers.graph.tripKinds`,
   `global.reviewRejection.minSamples 20`, `moderation.batchSize 50`, `digest.outputDir 'reports/digest'`,
   `digest.prices {}`); `breakers.reach.dropRatio: 1.5`, `moderation.batchSize: 0`, a price with a negative
   `inputPerMTok` and an unknown key under `watchdog` are each rejected naming the dotted path; the repo's
   `config/app.yaml` validates. The types test asserts the const tuples (`PAGE_BREAKERS`, `GLOBAL_BREAKERS`,
   `COMMENT_CATEGORIES`, `COMMENT_SENTIMENTS`, `MODERATION_ACTIONS`) have exactly the listed members,
   `GLOBAL_REASON_PREFIX === 'global:'` and `WATCHDOG_EVENTS` has the six listed values, and that `.gitignore`
   contains a `reports/digest/` line.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config-watchdog.test.ts test/watchdog/types.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/core/config/app-schema.ts`: `watchdog: WatchdogConfigSchema` per the context pack table;
  `export const WatchdogConfigSchema`; `export type WatchdogConfig = z.infer<typeof WatchdogConfigSchema>`.
  `breakers.graph.tripKinds` is `z.array(z.string().min(1))` (kinds are T-012's `MetaError.kind` strings).
- `config/app.yaml`: a `watchdog:` block with every default written out and one comment per group; the
  `breakers.reach` comment says the data comes from requirement 05's `post_metrics`; the `digest.prices` comment
  shows one commented example entry and says costs show `n/a` for a model without a price.
- `src/watchdog/types.ts`: exactly the "Shared types" block of the context pack (types and const objects only, no
  functions). Imports `PageId`, `RunId` from `src/core/ids.js`.
- `.gitignore`: add `reports/digest/`. Keep everything else.
- Assumption (planner): thresholds are global only, no per-page override. Why: 50 pages should behave the same, and
  per-page tuning can be added later as an optional page field without breaking configs. Alternatives: a
  `watchdog` block in every page profile.
- Assumption (planner): `digest.prices` starts empty and the digest shows tokens with cost `n/a` per unpriced
  model. Why: with Claude Code headless (Q-003 = B) there is no per-token bill, and hard-coding list prices would go
  stale silently; the owner fills the table if an API-equivalent estimate is wanted. Alternatives: built-in prices.
- Assumption (planner): `reports/digest/` is git-ignored. Why: the digest quotes comment text from the public
  (personal data) and changes daily. Alternatives: commit digests as a history.

## Work
- [ ] Add the `watchdog` block to `app-schema.ts` and `config/app.yaml`.
- [ ] Write `src/watchdog/types.ts`; add the `.gitignore` line.
- [ ] Write the two tests per the analysis, then run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/core/config-watchdog.test.ts test/watchdog/types.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write breaker, signal, moderation, digest or CLI code (T-049..T-055).
- Add a migration or touch `src/db/**` (T-048), `src/watchdog/index.ts` or the CLI registry (T-055).
- Change the `llm`, `meta`, `ingest` or `pipeline` blocks, or make an existing field stricter.

## Handoff log
- planner 2026-12-10: seam task of requirement 06 for the `watchdog` config block, shared types and `.gitignore`.
  Assumptions: global thresholds only; empty price table (cost `n/a`); `reports/digest/` git-ignored.
- developer 2026-12-11: stopped before any code change - the allow-list denied a read-only check; exact command:
  `git log --oneline -3 -- .gitignore && git status --short && ls node_modules | head -3`
  Not retried or split. Seen while reading: `.gitignore` already has the `reports/digest/` line, so it needs no edit.
  Left: the `app-schema.ts` block, the `config/app.yaml` block, `src/watchdog/types.ts`, both tests, all verify commands.
  Also denied, so the final message is unchecked: `agentq task outcome check --file logs/agent-queue/T-047-developer-outcome.md`
- developer 2026-12-11 (after red verify): implemented the config block, `app.yaml`, `types.ts` and both tests (`.gitignore` unchanged); price
  keys must be Claude model ids. typecheck, lint, the 13 new tests passed; `tests affected --run` printed nothing. Outcome check not rerun.
- qa 2026-12-11: stopped, denied command: `agentq task tests affected`. Added `test/core/config-watchdog-edges.test.ts` (51 pass); 13 task tests, typecheck, lint pass.
  FOUND: `npx vitest run test/core/config.test.ts test/core/config-ingest.test.ts test/llm/outcome.test.ts` exits 1 (44 pass, 1 fails):
  `test/core/config.test.ts:50-60` expects `app` without `watchdog`. Stale test (the contract adds the key); likely fix: add `watchdog: AppConfigSchema.parse({}).watchdog,` at line 59.
  Left: `reports/T-047.qa.json` and the bug file (B-T047-1, `stale-test: true`) are NOT written; `tests affected --run` exited silently and did not surface this failure.
