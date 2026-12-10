---
id: T-020
title: Add the ingestion seam - npm dependencies, the ingest config block, source options and shared ingest types
status: done
deps: [T-003]
gate: none
verify:
  - npm ls --all
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config-ingest.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T17:03:32.923Z
complexity: S
tier: standard
domains: []
touches:
  - "package.json"
  - "package-lock.json"
  - "src/core/config/app-schema.ts"
  - "config/app.yaml"
  - "src/core/config/page-schema.ts"
  - "config/pages/_template.yaml"
  - "src/ingest/types.ts"
  - "test/core/config-ingest.test.ts"
  - "test/core/config.test.ts"
locks: [lockfile]
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-020 · Add the ingestion seam - npm dependencies, the ingest config block, source options and shared ingest types

Area: news-ingestion
Depends on: T-003
File: `src/ingest/types.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
Requirement 03 is split into fetcher, source readers, extraction, dedupe, triage and orchestration tasks that
should run in parallel. Without a seam, four of them would each edit `package.json` / the lockfile, the
`ingest` config block and the shared types. This task adds every connection point once, with no behaviour, so
T-021..T-029 never touch these files. (T-024 is an unrelated harness task; see "Task id map" in the context pack.)

## Orchestration analysis
1. End goal: the five ingestion packages are installed and locked; `AppConfig.ingest` exists with every default
   from the context pack; page sources accept `enabled`, `maxItems` and (html) `archiveUrl`; `src/ingest/types.ts`
   exports the shared types; existing configs still validate.
2. Subtasks: (a) `npm install` the five packages; (b) `ingest` block in `app-schema.ts` + `config/app.yaml`;
   (c) source options in `page-schema.ts` + `_template.yaml`; (d) `src/ingest/types.ts`; (e) seam test.
3. Dependencies between subtasks: (a) first (types for jsdom must exist for typecheck); (b), (c), (d) independent;
   (e) last. Against other tasks: `app-schema.ts` / `config/app.yaml` are also edited by T-010 (llm.auth default)
   and T-012 (meta block). The overlap in `touches` keeps them from running together; each adds only its own key,
   so a rebase is a plain merge. No `deps` on them is needed.
4. What can run independently or in parallel: inside the task, (b)-(d). The task itself runs in the serial lane
   (lockfile lock). After it merges, T-022, T-023 and T-026 can run in parallel, and T-025 follows T-023
   (T-021 and T-027 do not need this task).
5. Expertise and tools: npm, zod v4 (strict objects, `.prefault({})`, refinements), the T-003 schemas, vitest.
6. Validation: `npm ls --all` proves package.json, lockfile and node_modules agree. The seam test fails if a
   connection point is missing: every package resolves with a dynamic `import()`; `AppConfigSchema.parse({})`-style
   minimal app config yields every `ingest` default from the table; `domainDelayMs: 100`, `maxCrawlDelayMs` below
   `domainDelayMs`, `robotsAgent: "a b"` and an unknown key under `ingest` are rejected naming the path; the repo's
   `config/app.yaml` and `config/pages/_template.yaml` validate; a page source with `archiveUrl` without a
   placeholder, or with `ftp://`, is rejected; `enabled` defaults to `true`; `SENSITIVITY_FLAGS` has the five
   flags.
7. Done condition (same as the verify commands): `npm ls --all`; `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config-ingest.test.ts`; `agentq task tests affected --run`.

## Contract
- `package.json`: dependencies `@mozilla/readability`, `jsdom`, `fast-xml-parser`, `robots-parser`;
  devDependency `@types/jsdom`. Current stable versions, caret ranges. Nothing else changes in `package.json`.
- `src/core/config/app-schema.ts`: add `ingest: IngestConfigSchema` (strict, `.prefault({})`, every nested object
  `.prefault({})` too) to `AppConfigSchema`; `export const IngestConfigSchema`;
  `export type IngestConfig = z.infer<typeof IngestConfigSchema>`. Keys, defaults and bounds exactly as in the
  context pack's `ingest` table; cross-field rule `maxCrawlDelayMs >= domainDelayMs` (issue path `maxCrawlDelayMs`).
- `config/app.yaml`: an `ingest:` block with every default written out and a comment per group (fetching,
  dedupe, triage, backfill). The `userAgent` comment says it is deliberately generic and must not impersonate a
  real browser build.
- `src/core/config/page-schema.ts`: per the context pack's "Source options". Export `type SourceConfig` (the
  union) if T-003 did not already export it. Existing fields and their behaviour stay unchanged.
- `config/pages/_template.yaml`: one commented example per source kind, including an `html` source with
  `archiveUrl: https://example.vn/tin-tuc/{yyyy}/{mm}/{dd}` and a note that backfill uses sitemap sources and html
  sources with `archiveUrl`.
- `src/ingest/types.ts`: exactly the "Shared types" block of the context pack (types and the one const only, no
  functions). `src/ingest/index.ts` is NOT touched (T-028 owns it).
- Installing (Q-001 = A): run `npm install --no-audit --no-fund <packages>` / `npm install -D --no-audit --no-fund @types/jsdom`
  in the worktree; commit `package-lock.json`. If the worktree's `node_modules` is a symlink to the main checkout,
  the install writes through it - that is intended; do not delete or replace the symlink.
- Assumption (planner): one generic, non-identifying user agent (`Mozilla/5.0 (compatible; NewsReader/1.0)`), and
  robots.txt rules matched for the `NewsReader` token with `*` as the fallback. Why: the requirement asks for a
  generic user agent; a product token keeps robots.txt rules meaningful, and impersonating a real browser would
  be evasion. Alternatives: a browser user-agent string; a project-named agent with a contact URL.
- Assumption (planner): `fast-xml-parser` and `robots-parser` instead of hand-written parsers. Why: both are
  small, dependency-free and widely used; robots.txt and XML edge cases are easy to get wrong. Alternatives:
  parse XML with jsdom's XML mode; a hand-written robots parser.

## Work
- [ ] Install the packages; `npm ls --all`.
- [ ] Add the `ingest` block to `app-schema.ts` and `config/app.yaml`.
- [ ] Extend the source union in `page-schema.ts`; update `_template.yaml`.
- [ ] Write `src/ingest/types.ts`.
- [ ] Write `test/core/config-ingest.test.ts` per the analysis, then run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npm ls --all` exits 0
- [ ] `npx vitest run test/core/config-ingest.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write fetching, parsing, extraction, dedupe or triage code (T-022, T-023, T-025, T-026, T-027).
- Add a migration or touch `src/db/**` (T-021), `src/ingest/index.ts` (T-028) or the CLI registry (T-029).
- Change the `llm` or `meta` config blocks, or make any existing source field required.
- Use `npm uninstall`, `npm update` or a global install.

## Handoff log
- planner 2026-12-10: seam task of requirement 03 for package.json/lockfile, the `ingest` config block, page source
  options and `src/ingest/types.ts`. Assumptions: generic non-impersonating user agent + `NewsReader` robots token;
  `fast-xml-parser` + `robots-parser`. Shares `app-schema.ts` / `config/app.yaml` with T-010 and T-012 (serialised
  by touches overlap, additive edits only).
- planner 2026-12-10: the npm install step relies on Q-001 = A (the developer installs). `planner sync` reports
  that the developer allow-list (`roles` in `.claude/agent-queue.config.json`) does not permit `npm install` yet,
  which is the same cause that holds T-001. The fix is T-024 (owner config change). The install step stays the
  developer's, as Q-001 decided, and this task stays a draft until the allow-list permits it. It cannot run before
  T-001 anyway (T-003 -> T-001).
- developer 2026-12-11: stopped before any code change or install (role rule on denied commands). Denied: `ls src/ingest src/db src/llm tsconfig.json vitest.config.ts; cat tsconfig.json vitest.config.ts eslint.config.js; node --version; npm --version` (approval required for `npm --version`).
  It was my own optional version probe; the task does not need it, and `npm install` itself was not tried. Left: all Work items and every verify line.
  For the next run: `test/core/config.test.ts` pins the whole app config with `toEqual` (line 50), so adding `ingest` needs that test updated; this run's cwd was the main checkout on `main`, with other tasks' files modified.
  Also denied afterwards: `agentq task outcome check --file /tmp/T-020-outcome.md`, so the final outcome block is unchecked.
- developer 2026-12-11 (retry): all Work items done; `npm ls --all`, typecheck, lint and both config tests (34 passed) pass; `agentq task tests affected --run` printed nothing; updated the pinned `toEqual` in `test/core/config.test.ts` for the new `ingest` key; the two denied commands were not rerun.
  Heads-up: `jsdom@31.1.0` requires Node `^22.22.2 || ^24.15.0 || >=26.0.0`, narrower than this repo's `engines` `>=22` (left as is: Contract says current stable, nothing else changes in `package.json`).
