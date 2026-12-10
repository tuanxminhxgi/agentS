---
id: T-003
title: Add zod-validated config - global app.yaml and one page profile per page, failing fast on the bad field
status: doing
deps: [T-001]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-10T16:59:36.953Z
complexity: M
tier: standard
domains: []
touches:
  - src/core/config/app-schema.ts
  - src/core/config/page-schema.ts
  - src/core/config/loader.ts
  - src/core/config/index.ts
  - config/app.yaml
  - config/pages/_template.yaml
  - test/core/config.test.ts
  - test/fixtures/config/valid/app.yaml
  - test/fixtures/config/valid/pages/alpha-news.yaml
  - test/fixtures/config/valid/pages/beta-tech.yaml
  - test/fixtures/config/broken/app.yaml
  - test/fixtures/config/broken/pages/broken-page.yaml
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-config
workflow: null
---

# T-003 · Add zod-validated config - global app.yaml and one page profile per page, failing fast on the bad field

Area: foundation
Depends on: T-001
File: `src/core/config/loader.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
50 pages differ only by their profile: niche, persona, voice, banned topics, sources, posting windows,
volume, image templates, and whether they may auto-publish. A typo in one profile must stop the run with the
file and field named, before anything is generated or posted. Every later requirement reads this typed config.

## Orchestration analysis
1. End goal: `loadConfig(dir)` returns a typed `{ app, pages }` or throws one `ConfigError` that lists every
   invalid field as `<file>: <path> - <message>`.
2. Subtasks: (a) app schema; (b) page profile schema; (c) loader (read the YAML files, derive the page key from
   the file name, validate, aggregate the issues); (d) `config/app.yaml` with the requirement defaults and a
   `_template.yaml` profile; (e) fixtures + tests.
3. Dependencies between subtasks: (a) and (b) are independent; (c) needs both; (d) and (e) last.
4. What can run independently or in parallel: runs in parallel with T-002 and T-004 (no shared files).
5. Expertise and tools: zod v4 (strict objects, discriminated unions, `issue.path`), the `yaml` package, vitest.
6. Validation: the tests load the valid fixture dir (two pages, both typed correctly) and the broken fixture dir.
   The error message must name `broken-page.yaml` and the field paths (`postsPerDay`, `postingWindows.0.start`)
   and list every issue. Further tests cover an unknown key (rejected), a non-kebab file name (rejected), the
   `autoPublish` default false, the `llm.defaultModel` default `claude-opus-5-5`, a role override in
   `llm.models`, and that `config/app.yaml` and `config/pages/_template.yaml` in the repo themselves validate.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/core/config/app-schema.ts`: `export const AppConfigSchema` (zod strict), `export type AppConfig = z.infer<...>`:
  - `timezone: string` (default `Asia/Ho_Chi_Minh`, validated with `Intl.DateTimeFormat` accepting it)
  - `llm: { auth: 'api-key' | 'claude-code' (default 'api-key'); defaultModel: string matching /^claude-[a-z0-9-]+$/ (default 'claude-opus-5-5'); models: Record<string, model id> (default {}); maxTokens: int 256..64000 (default 4096) }`
  - `log: { level: 'fatal'|'error'|'warn'|'info'|'debug'|'trace' (default 'info') }`
- `src/core/config/page-schema.ts`: `export const PageProfileSchema` (zod strict), `export type PageProfile`:
  - `facebookPageId: string` (digits only), `name: string` (non-empty), `niche: string` (non-empty), `language: 'vi'` (default 'vi')
  - `persona: string`, `voiceRules: string[]` (min 1), `bannedTopics: string[]` (default [])
  - `sources: Source[]` (min 1), `Source` is a discriminated union on `kind`: `{ kind: 'rss', url }`,
    `{ kind: 'sitemap', url }`, `{ kind: 'html', url, selectors: { item: string; link: string; title?: string; date?: string } }`;
    `url` must be an http(s) URL
  - `postingWindows: { start: 'HH:MM'; end: 'HH:MM' }[]` (min 1, `start` < `end`)
  - `postsPerDay: int 0..10`, `imageTemplates: string[]` (min 1), `autoPublish: boolean` (default false)
  - The loaded value adds `key: PageId` (from the file name, not from the YAML).
- `src/core/config/loader.ts`:
  - `export class ConfigError extends Error { issues: { file: string; path: string; message: string }[] }`.
    The message is one line per issue: `<file relative to the config dir's parent>: <path> - <message>`.
  - `export interface LoadedConfig { app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }`
  - `export async function loadConfig(dir: string): Promise<LoadedConfig>`: reads `<dir>/app.yaml` and every
    `<dir>/pages/*.yaml` except files starting with `_`. A YAML syntax error, a missing `app.yaml` and a
    non-kebab-case file name are issues too. All files are checked before it throws.
  - `export function parsePageProfile(key: string, text: string, file: string): PageProfile & { key: PageId }`
    (used by the template test and by future tooling).
- `src/core/config/index.ts` re-exports the above.
- Path format: zod `issue.path` joined with `.` (`postingWindows.0.start`), or `(root)` when it is empty.
- Assumption (planner): `autoPublish` defaults to `false`. Why: a missing flag must mean shadow mode for an
  unattended publisher. Alternatives: required field with no default; default true.
- Assumption (planner): zero page profiles is valid config (the owner adds profiles over time), and `doctor`
  reports the count. Alternatives: require at least one page.
- Assumption (planner): source entries live in the page profile; requirement 03 syncs them into the `sources`
  table. Alternatives: sources only in the DB.

## Work
- [ ] Write the two schemas, the loader and the index.
- [ ] Write `config/app.yaml` (the requirement defaults; `llm.models` empty with a comment listing the role names
      `triage`, `writer`, `reviewer`, `analyst`, `moderator`; see Q-004) and `config/pages/_template.yaml` (every
      field, Vietnamese example values, a comment per field).
- [ ] Write the valid and broken fixtures. The broken profile has `postsPerDay: 25`, `postingWindows[0].start: "25:00"`
      and an unknown key `autopublish`.
- [ ] Write `test/core/config.test.ts` per the analysis, then run `npm run typecheck`, `npm run lint` and
      `npx vitest run test/core/config.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/core/config.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Put secrets, tokens or the Facebook page access token in YAML (env only).
- Add real page profiles for the 50 niches. The owner writes those (requirement 03 asks about the source lists).
- Add Graph API, ingestion or pipeline settings; later requirements extend the schemas.

## Handoff log
- planner 2026-12-10: split from requirement 01. Assumptions: `autoPublish` default false; zero pages is valid;
  sources declared in the profile. Model defaults follow the requirement (opus everywhere); Q-004 may change the
  values in `config/app.yaml` only.
- developer 2026-12-10: stopped before writing any code; a Bash command was denied and the role says to stop. Exact command:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-003 && ls node_modules | head -5; ls node_modules/zod/package.json node_modules/yaml/package.json; cat .gitignore`
  It was my own optional check (installed deps, ignore rules), not a `verify:` line; the denial named all three parts as needing approval.
  Left: all of the Work list; no verify command was run. A re-run needs no wider permissions: skip that command (Glob/Read are in the role's tools).
  Also denied: `agentq task outcome check --file /tmp/T-003-outcome.md`, so the final outcome block is unchecked.
- developer 2026-12-11: fixed the red run by implementing the Work list within `touches`; typecheck, lint, config tests (14/14) pass and `agentq task tests affected --run` ran without output.
  The denied commands above were not retried (outcome block still unchecked). Not in the Contract, so not built: nothing rejects two profiles with the same `facebookPageId`.
