---
id: T-009
title: Add the `doctor` CLI command - config valid, database reachable, migrations applied
status: waiting-bugs
deps: [T-002, T-003, T-004]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/doctor.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T10:57:03.110Z
complexity: S
tier: light
domains: []
touches:
  - "src/cli/commands/doctor.ts"
  - "src/cli/commands/index.ts"
  - "test/cli/doctor.test.ts"
  - "test/cli/doctor.edge.test.ts"
  - "test/cli/doctor.hang.test.ts"
  - "test/cli/doctor.password.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-config
workflow: null
---

# T-009 · Add the `doctor` CLI command - config valid, database reachable, migrations applied

Area: foundation
Depends on: T-002, T-003, T-004
File: `src/cli/commands/doctor.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
Before the unattended daily run starts (and whenever the owner edits a page profile), one command must say
whether the system can run: config valid, DB reachable, schema up to date. A broken profile must name its file and
field. This is the requirement's main acceptance check.

## Orchestration analysis
1. End goal: `npm run cli -- doctor` exits 0 with valid config and a migrated DB. It exits 1 and prints
   `<file>: <field> - <message>` when a page profile is invalid. It reports an unreachable DB or pending
   migrations by name.
2. Subtasks: (a) `doctor.ts` (`runDoctor` + the `CliCommand`); (b) register `doctor` in `src/cli/commands/index.ts`;
   (c) tests.
3. Dependencies between subtasks: (a) before (b); (c) last.
4. What can run independently or in parallel: runs in parallel with T-005..T-008. It is the only task in this
   requirement that edits the command registry.
5. Expertise and tools: the T-003 loader, T-004 `createDb`/`pendingMigrations`, the T-002 logger, vitest.
6. Validation: the tests call `main(['doctor', '--config-dir', <fixture>], io)` with a captured `io`. With
   the valid fixture and a migrated test schema (`withTestDb()`, `TEST_DATABASE_URL` + `searchPath`), the exit code
   is 0 and three `ok` lines appear. With the broken fixture the exit code is 1, and `err` contains `broken-page.yaml`
   and `postsPerDay`. A DB URL that cannot be reached (port 1 on 127.0.0.1) gives exit code 1, a `database` FAIL, and
   `migrations` skipped. A fresh unmigrated schema gives exit code 1 with `pending: 0001_init`. A missing
   `DATABASE_URL` gives a FAIL naming the variable. The DB-backed cases are skipped without a test DB; the
   broken-config case always runs.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/cli/doctor.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/cli/commands/doctor.ts`:
  `export interface DoctorCheck { name: 'config' | 'database' | 'migrations'; status: 'ok' | 'fail' | 'skipped'; detail: string }`;
  `export async function runDoctor(opts: { configDir: string; env: NodeJS.ProcessEnv; createDb?: (url: string) => Db }): Promise<DoctorCheck[]>`;
  `export const doctorCommand: CliCommand` (summary: "check config, database and migrations").
  Args: `--config-dir <path>` (default `<io.cwd>/config`), `--database-url-env <NAME>` (default `DATABASE_URL`;
  tests pass `TEST_DATABASE_URL`), `--search-path <schema>` (tests only; passed to `createDb`).
  The output is one line per check, `ok   config   2 pages (alpha-news, beta-tech)`, with failures on `err`. The
  config failure detail is the full `ConfigError` message (one line per issue). Exit code 0 when all are ok, else 1.
  The DB connection is always closed (`db.destroy()`), including on failure.
- `src/cli/commands/index.ts`: adds `doctor: doctorCommand` to `commands`. Nothing else changes there.
- The connection error detail never contains the URL's password: print the host/port/db only, or the
  pg error code.

## Work
- [ ] Write `doctor.ts` and register it.
- [ ] Write `test/cli/doctor.test.ts` with the fixtures from T-003 (`test/fixtures/config/valid`, `.../broken`)
      and `withTestDb()` from T-004.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/cli/doctor.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/cli/doctor.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Run migrations from `doctor` (it only reports; `npm run db:migrate` applies).
- Check the Anthropic key or Meta tokens (no network; later requirements may add checks).

## Handoff log
- planner 2026-12-10: split from requirement 01. `--database-url-env` and `--search-path` exist so the test can aim
  doctor at the per-test schema without touching the dev database.
