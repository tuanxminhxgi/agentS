---
id: T-001
title: Add the TypeScript workspace scaffold - package.json, tooling, docker-compose, module layout, CLI registry
status: done
deps: []
gate: none
verify:
  - npm ls --all
  - npm run typecheck
  - npm run lint
  - npx vitest run test/scaffold.test.ts test/core/ids.test.ts test/cli/main.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:59:06.794Z
complexity: M
tier: standard
domains: []
touches:
  - package.json
  - package-lock.json
  - tsconfig.json
  - eslint.config.js
  - vitest.config.ts
  - docker-compose.yml
  - .env.example
  - .gitignore
  - src/core/ids.ts
  - src/cli/main.ts
  - src/cli/commands/index.ts
  - src/meta/index.ts
  - src/ingest/index.ts
  - src/pipeline/index.ts
  - src/analytics/index.ts
  - src/watchdog/index.ts
  - test/scaffold.test.ts
  - test/core/ids.test.ts
  - test/cli/main.test.ts
  - src/db/.gitkeep
  - src/llm/.gitkeep
locks: [lockfile]
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: null
workflow: null
---

# T-001 · Add the TypeScript workspace scaffold - package.json, tooling, docker-compose, module layout, CLI registry

Area: foundation
Depends on: -
File: `package.json`
Requirement: `requirements/01-project-foundation.md`

## Goal
Every later task needs the same strict TypeScript/ESM project, the same scripts, and the same packages.
This is the **seam task** for the shared files: `package.json` and the lockfile (which every other
foundation task would otherwise edit), `eslint.config.js`, `vitest.config.ts`, `src/core/ids.ts`, and the
CLI command registry. It adds every connection point up front, so that T-002..T-010 never touch these files
and can run in parallel.

## Orchestration analysis
1. End goal: a clean clone can run `npm run check` (typecheck + lint + test) on an empty module layout. All
   dependencies for requirement 01 are installed and locked. The CLI entry and command registry exist, and the lint
   rules for the module boundaries are active.
2. Subtasks: (a) package.json with scripts, engines, and every dependency of requirement 01, plus the lockfile;
   (b) tsconfig, eslint flat config with the import-boundary rules, vitest config; (c) docker-compose.yml with
   Postgres 16, `.env.example`, `.gitignore`; (d) module skeleton, `src/core/ids.ts`, CLI `main` + registry;
   (e) seam tests.
3. Dependencies between subtasks: (a) before everything else (the tools must be installed); (b), (c), (d) are
   independent of each other; (e) last.
4. What can run independently or in parallel: nothing else in requirement 01 can start before this task. It
   touches the lockfile, so it runs in the serial lane. After it merges, T-002, T-003 and T-004 can run in
   parallel.
5. Expertise and tools: npm, TypeScript compiler options for ESM/NodeNext, ESLint flat config with
   typescript-eslint, vitest. The developer runs `npm install` itself to create the lockfile and `node_modules`
   (Q-001 = A: `Bash(npm install:*)` and `Bash(npm ci:*)` are on the developer allow-list). The task holds the
   `lockfile` lock, so this install happens in the serial lane.
6. Validation: `npm ls --all` proves that package.json, the lockfile and node_modules agree. Typecheck and lint pass
   on the skeleton. The seam tests fail if a script, a module directory, the SDK import restriction, or the CLI
   registry is missing.
7. Done condition (same as the verify commands): `npm ls --all`; `npm run typecheck`; `npm run lint`;
   `npx vitest run test/scaffold.test.ts test/core/ids.test.ts test/cli/main.test.ts`;
   `agentq task tests affected --run`, all exit 0.

## Contract
- `package.json`: `"name": "agents"`, `"private": true`, `"type": "module"`, `"engines": { "node": ">=22" }`.
  Scripts (exact names, other tasks and the docs rely on them):
  - `typecheck`: `tsc --noEmit`
  - `lint`: `eslint .`
  - `test`: `vitest run`
  - `check`: `npm run typecheck && npm run lint && npm run test`
  - `db:migrate`: `tsx src/db/migrate.ts` (file created by T-004)
  - `cli`: `tsx src/cli/main.ts` (so `npm run cli -- doctor` works)
- dependencies: `zod` (^4), `yaml`, `pino`, `kysely`, `pg`, `@anthropic-ai/sdk`. devDependencies: `typescript`,
  `tsx`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`, `@types/node`, `@types/pg`. Use current stable
  versions with caret ranges. No `dotenv`: `.env` is loaded with Node's `process.loadEnvFile`.
- `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes: false`,
  `module`/`moduleResolution` `NodeNext`, `target` `ES2023`, `noEmit`, `include` `src`, `test`, config files.
  Relative imports use the `.js` suffix.
- `eslint.config.js` (flat config): `@eslint/js` recommended plus `typescript-eslint` `recommendedTypeChecked`
  for `src/**` and `test/**`, with type information from `tsconfig.json`. The rule `no-restricted-imports`
  forbids `@anthropic-ai/sdk` everywhere except `src/llm/**` (message: "only src/llm may import the Anthropic SDK"),
  and forbids `pg` everywhere except `src/db/**` and `test/helpers/**`. Ignores `node_modules`, `coverage`,
  `.claude`, `logs`, `tasks`, `requirements`.
- `vitest.config.ts`: `include: ['test/**/*.test.ts']`, `environment: 'node'`.
- `docker-compose.yml`: service `db`, image `postgres:16`, env `POSTGRES_USER=agents`, `POSTGRES_PASSWORD=agents`,
  `POSTGRES_DB=agents`, port `${POSTGRES_PORT:-5432}:5432`, named volume, healthcheck with `pg_isready`.
- `.env.example`: `DATABASE_URL=postgres://agents:agents@127.0.0.1:5432/agents`,
  `TEST_DATABASE_URL=postgres://agents:agents@127.0.0.1:5432/agents_test`, `ANTHROPIC_API_KEY=`,
  `META_SYSTEM_USER_TOKEN=`, `META_APP_SECRET=`, `LOG_LEVEL=info`. Values are placeholders only.
- `.gitignore`: keep the existing agent-orchestration block. Add `node_modules` (no trailing slash: workers
  symlink it), `.env`, `.env.test`, `coverage/`, `reports/digest/`.
- `src/core/ids.ts`:
  `export type PageId = string & { readonly __brand: 'PageId' }`,
  `export type RunId = string & { readonly __brand: 'RunId' }`,
  `export function asPageId(value: string): PageId` (throws `TypeError` unless `/^[a-z0-9]+(-[a-z0-9]+)*$/`, max 64 chars),
  `export function newRunId(now?: Date): RunId` (`run-YYYYMMDD-HHMMSS-<6 hex>`).
- `src/cli/commands/index.ts`:
  `export interface CliIo { out(line: string): void; err(line: string): void; env: NodeJS.ProcessEnv; cwd: string }`,
  `export interface CliCommand { summary: string; run(args: string[], io: CliIo): Promise<number> }`,
  `export const commands: Record<string, CliCommand> = {}` (empty now; T-009 registers `doctor`).
- `src/cli/main.ts`: `export async function main(argv: string[], io?: CliIo): Promise<number>`.
  No command or `help` prints the command list (name + summary) and returns 0. An unknown command prints
  `unknown command: <name>` and the list to `err` and returns 2. A command that throws prints the error message
  (never the stack unless `DEBUG=1`) and returns 1. When it is run as the entry point, it loads `.env` from the
  cwd if the file exists (`process.loadEnvFile`), then calls `process.exit(await main(process.argv.slice(2)))`.
- `src/{meta,ingest,pipeline,analytics,watchdog}/index.ts`: `export {};` with a one-line comment that names the
  requirement that fills the module. `src/core`, `src/db` and `src/llm` get their files from T-002..T-008.
- Assumption (planner): `NodeNext` + `.js` import suffixes, no build step (`tsx` runs the sources). Why: this is
  native ESM that `tsc` can also emit later without rewriting the imports. Alternatives: `moduleResolution: bundler`
  with extensionless imports; a `tsc` build to `dist/`.
- Assumption (planner): `npm ls --all` stands in for "`npm ci` on a clean clone" in verify. Why: `npm ci` would
  delete the `node_modules` that workers share by symlink. The clean-clone run is a manual check of T-011.
  Alternatives: a scripted `git clone` + `npm ci` in a temporary directory (needs the network on every verify).
- Installing (Q-001 = A): the developer runs `npm install` (with `--no-audit --no-fund`) in its worktree. The
  generated `package-lock.json` is committed with the task. `npm install` is not a `verify:` line: verify only
  checks that package.json, the lockfile and node_modules agree (`npm ls --all`), so verify needs no network.
  Use only `npm install` / `npm ci`, never `npm uninstall`, `npm update` or global installs (`-g`).
- Worktree note: workers symlink `node_modules` from the main checkout (`worker.linkDirs`). If the worktree's
  `node_modules` is such a symlink, `npm install` writes through it into the main checkout's `node_modules`. That is
  fine here and is the intended first install. Do not delete or replace the symlink.
- After the merge (owner step, part of Q-001 = A, not a developer step): the owner runs `npm ci` once in the main
  checkout, so later parallel tasks find their packages in the linked `node_modules`.

## Work
- [ ] Write `package.json` per the Contract. Run `npm install --no-audit --no-fund` to create `package-lock.json`
      and `node_modules`, then `npm ls --all` to confirm they agree. Commit `package-lock.json`.
- [ ] Add `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `docker-compose.yml`, `.env.example`; extend `.gitignore`.
- [ ] Add `src/core/ids.ts`, `src/cli/commands/index.ts`, `src/cli/main.ts` and the five placeholder module index files.
- [ ] `test/scaffold.test.ts`: every script in the Contract exists with the exact command. Every module directory
      under `src/` exists. ESLint (Node API, `new ESLint().lintText(...)` with a virtual `filePath` under the
      `src/core` directory) reports `no-restricted-imports` for `import Anthropic from '@anthropic-ai/sdk'`, and
      reports nothing for the same text with a virtual `filePath` under `src/llm`. No file is created for either path.
      `.gitignore` contains `.env` and `node_modules`.
- [ ] `test/core/ids.test.ts`: valid and invalid page keys, and the run id format.
- [ ] `test/cli/main.test.ts`: help lists the registered commands (register a fake one in the test). Unknown
      command returns 2. A throwing command returns 1 without a stack trace.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/scaffold.test.ts test/core/ids.test.ts test/cli/main.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npm ls --all` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npx vitest run test/scaffold.test.ts test/core/ids.test.ts test/cli/main.test.ts` exits 0

## Do not
- Write any logging, config, DB or LLM code (T-002..T-008).
- Put real secrets in `.env.example`, or commit `.env`.
- Add a web framework, a dashboard or a build step.

## Handoff log
- planner 2026-12-10: split from requirement 01 as the seam task for package.json/lockfile, eslint, vitest, ids
  and CLI registry. Blocked on Q-001 (the developer allow-list refuses `npm install`). Assumptions: NodeNext + `.js`
  imports with no build step; `npm ls --all` instead of `npm ci` in verify.
- planner 2026-12-10: Rewritten for Q-001 = A. The developer runs `npm install` itself (allow-list widened by the
  owner). Install stays out of `verify:`. The owner runs `npm ci` once in the main checkout after the merge.
  Cleared `revise-for`. Note: when this was written, `roles` in `.claude/agent-queue.config.json` was still `{}`.
  The owner has to add `"Bash(npm install:*)"` and `"Bash(npm ci:*)"` to `roles.developer.bash` before T-001 runs.
  Otherwise the developer's install is refused again. `touches suggest T-001` returned "no index", so there was
  nothing to add.
- developer 2026-12-10: Added the scaffold, lockfile and tests. `npm ls --all`, typecheck, lint, the 36 tests and `tests affected` pass. I also ran `npm run check`; the whole suite is currently just these three test files.
- Decided: `.gitkeep` in `src/db` and `src/llm` (added to `touches`) so the directories survive a clone; the boundary test disables type-aware linting because its virtual files have no type information; run ids use UTC.
- Left: owner runs `npm ci` in the main checkout if needed. npm reports the `esbuild` postinstall as not covered by `allowScripts`; I did not approve it (CLI and tests run). `.env.test` is also covered by the existing `.env.*` rule.
  Denied (needs approval), not retried: `mv logs/T-001-outcome.md logs/agent-queue/T-001-outcome.md`. `logs/T-001-outcome.md` is a scratch file; do not commit it.
  Also denied, so the outcome block was not machine-checked: `agentq task outcome check --file logs/T-001-outcome.md`.
