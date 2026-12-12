---
id: T-068
title: Add the analytics seam - the analytics config block, the page objective override, shared analytics types and the playbook document schema
status: doing
deps: [T-033]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config-analytics.test.ts test/analytics/playbook-schema.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-12T01:52:44.533Z
complexity: S
tier: standard
domains: []
touches:
  - "src/core/config/app-schema.ts"
  - "config/app.yaml"
  - "src/core/config/page-schema.ts"
  - "config/pages/_template.yaml"
  - "src/analytics/types.ts"
  - "src/analytics/playbook-schema.ts"
  - "test/core/config-analytics.test.ts"
  - "test/analytics/playbook-schema.test.ts"
  - "test/core/config.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-068 · Add the analytics seam - the analytics config block, the page objective override, shared analytics types and the playbook document schema

Area: analytics-feedback
Depends on: T-033
File: `src/analytics/types.ts`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
Requirement 05 is split into a migration, attributes/provider, pipeline wiring, collector, aggregation, analyst and
CLI task. Most of them would edit `app-schema.ts`, `config/app.yaml` (both shared by 5 open tasks) and the same type
file. This task adds every connection point once, with no analytics behaviour, so T-069..T-075 never touch these
files.

## Orchestration analysis
1. End goal: `AppConfig.analytics` exists with every default from the context pack; a page profile may set
   `analytics.objective`; `src/analytics/types.ts` exports the shared types; `PlaybookDocumentSchema` exists and
   has no safety field; existing configs still validate.
2. Subtasks: (a) `analytics` block in `app-schema.ts` + `config/app.yaml`; (b) `analytics` block in
   `page-schema.ts` + `_template.yaml`; (c) `types.ts`; (d) `playbook-schema.ts`; (e) tests.
3. Dependencies between subtasks: (a)-(d) independent; (e) last. Against other tasks: after T-033 (`types.ts`
   imports `POST_FORMATS` etc. from `src/pipeline/types.ts`; `page-schema.ts` gets its `content` block there).
   `app-schema.ts` / `config/app.yaml` are also edited by T-010, T-012, T-033, T-047 and T-057. The `touches`
   overlap keeps them apart, and each adds only its own key, so a rebase is a plain merge.
4. What can run independently or in parallel: inside the task (a)-(d). After it merges, T-070, T-072 and T-073 can
   start once their other deps are done. T-069 does not need it.
5. Expertise and tools: zod v4 (strict objects, `.prefault({})`, refinements, `z.infer`), the T-003/T-033 schemas,
   vitest.
6. Validation: the seam test fails if a connection point is missing:
   - a minimal app config yields every `analytics` default of the context-pack table.
   - Each of these is rejected, and the error names its path: `analytics.objective: "likes"`, `collect.windows: []`,
     `collect.windows: ['24h','24h']`, `collect.windows: ['30d']`, `aggregate.minSamples: 1`,
     `analyst.intervalDays: 0`, `metrics.reach: "Post Views"`, and an unknown key under `analytics`.
   - The repo's `config/app.yaml` and `_template.yaml` validate.
   - A profile without `analytics` stays valid. `analytics.objective: engagement-rate` is accepted, and
     `analytics.foo` is rejected.
   - The const tuples in `types.ts` have exactly the listed members, and `WINDOW_HOURS` is `{ '24h': 24, '7d': 168 }`.

   The schema test:
   - A full valid document parses.
   - Each of these is rejected: extra keys `bannedTopics`, `grounding`, `autoPublish`, `reviewThreshold` (top
     level and inside an experiment); `doMore` with 6 items; an experiment with 1 arm or duplicate arms;
     `attribute: 'hourBucket'`; `formats: ['meme']`; `timelyShare: 1.5`; an experiment name with spaces.
   - `null` lists are accepted.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config-analytics.test.ts test/analytics/playbook-schema.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/core/config/app-schema.ts`: `analytics: AnalyticsConfigSchema` per the context-pack table;
  `export const AnalyticsConfigSchema`; `export type AnalyticsConfig = z.infer<typeof AnalyticsConfigSchema>`.
  `objective` uses the `OBJECTIVES` values, written inline as `z.enum([...])` so the config module does not import
  `src/analytics`. The test checks it equals `OBJECTIVES`.
- `config/app.yaml`: an `analytics:` block with every default written out and a comment per group. The `objective`
  comment names Q-010 and the three choices. The `metrics` comment says the names must be in `meta.insights`.
- `src/core/config/page-schema.ts`: optional `analytics: z.strictObject({ objective: z.enum([...]).optional() }).optional()`.
  `export type PageAnalyticsPolicy`. Existing fields unchanged.
- `config/pages/_template.yaml`: a commented `# analytics: { objective: reach }` example line.
- `src/analytics/types.ts`: exactly the "Shared types" block of the context pack (types, const tuples and
  `WINDOW_HOURS` / `ANALYTICS_EVENTS` constants only, no functions). It imports `PostFormat`, `HookStyle`,
  `ImageTemplateId` from `src/pipeline/types.js`, `Timeliness` from `src/ingest/types.js`, and `PageId` from
  `src/core/ids.js`.
- `src/analytics/playbook-schema.ts`: `export const PlaybookDocumentSchema` and `export type PlaybookDocument` per the
  context pack. The arm values are free strings here; T-070 checks them against the profile.
- Assumption (planner): the default objective is `reach`, with a per-page override. Why: the requirement's goal is
  "grow viewers". Reach is per post, so experiments give results fastest. Q-010 asks the owner, and the answer only
  changes this default. Alternatives: engagement rate; follower growth; no default (required per page).
- Assumption (planner): windows are the fixed set `24h` / `7d` (the requirement's +24h and +7d), selectable but not
  free-form. Why: the watchdog (T-050) and digest (T-054) already read `window = '24h'`, and free-form names would
  split the data. Alternatives: free-form `<n>h` strings.

## Work
- [ ] Add the `analytics` block to `app-schema.ts` and `config/app.yaml`.
- [ ] Add the optional `analytics` block to `page-schema.ts`; update `_template.yaml`.
- [ ] Write `src/analytics/types.ts` and `src/analytics/playbook-schema.ts`.
- [ ] Write the two tests per the analysis, then run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/core/config-analytics.test.ts test/analytics/playbook-schema.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write collection, aggregation, analyst, provider or CLI code (T-069..T-075).
- Touch `src/analytics/index.ts` (T-075), `src/db/**` (T-069) or the CLI registry.
- Change the `llm`, `meta`, `ingest`, `pipeline`, `watchdog` or `runner` blocks, or make an existing profile field stricter.
- Add a field for banned topics, grounding, dating, guards, review threshold, autoPublish or posting windows to the playbook schema.

## Handoff log
- planner 2026-12-11: seam task of requirement 05 for `app-schema.ts`/`config/app.yaml`, the page objective,
  the shared types and the playbook schema. Assumptions: default objective `reach` (Q-010 asks the owner; the
  answer only changes the default); windows fixed to `24h`/`7d`.
- developer 2026-12-12: added `AnalyticsConfigSchema` (`app-schema.ts`, `config/app.yaml`), the optional page
  `analytics.objective` (`page-schema.ts`, `_template.yaml`), `src/analytics/types.ts`, `playbook-schema.ts`, and the
  two tests. Enums/windows are written inline in the config schema (no import of `src/analytics`); a test checks they match `OBJECTIVES`/`METRIC_WINDOWS`.
- Also edited `test/core/config.test.ts` (outside `touches`): its full-`app` `toEqual` pinned the app shape, so it
  failed on the new `analytics` key; it was missing `pipeline` too (already stale since T-033), added both.
- Ran: typecheck, lint, the two new test files, `test/core` (all vitest, pass). `agentq task tests affected --run`
  printed nothing here (no node-test targets), left to the verifier. No whole suite run.
- Denied by the allow-list: `agentq task outcome check --file /tmp/T-068-final.md` (so the outcome block was not machine-checked).
- qa 2026-12-12: read the contract and diff; ran typecheck, lint, the two task tests, `test/core` and `agentq task tests affected --run` (no output, exit 0). Wrote `test/analytics/seam-edge.test.ts` (28 edge-case tests, all pass). Report: `reports/T-068.qa.json`.
- qa decided: no bug filed - every limit in the contract behaves as written and I found no reproducible defect. Left to the verifier: the `verify:` lines and the whole-suite runs. Denied by the allow-list: `npx eslint test/analytics/seam-edge.test.ts` (I used `npm run lint` instead).
