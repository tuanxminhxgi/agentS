---
id: T-009
title: Add the `doctor` CLI command - config valid, database reachable, migrations applied
status: doing
deps: [T-002, T-003, T-004]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/cli/doctor.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T10:59:54.679Z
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
- developer 2026-12-11: added `src/cli/commands/doctor.ts` (`runDoctor`, `doctorCommand`), registered `doctor` in
  `src/cli/commands/index.ts`, and wrote `test/cli/doctor.test.ts` (6 tests; the 2 DB-backed ones ran against
  `TEST_DATABASE_URL` and passed).
- developer decision: `runDoctor` takes one extra optional field, `databaseUrlEnv` (default `DATABASE_URL`), because the
  contract had no way to pass `--database-url-env` into the DB check. Config failures print one indented line per issue.
  Usage errors return 2. Connection details print host:port/db and the pg error code only, never the URL.
- verify: `npm run typecheck` and `npm run lint` exit 0; `npx vitest run test/cli/doctor.test.ts` 6/6 passed.
  `agentq task tests affected --run` completed with no output. The no-flag `agentq task tests affected` was denied by
  the allow-list, so I could not list the affected tests; the verifier should re-run the line.
- left: nothing in scope. No migrations were run. Verifier to confirm the `agentq task tests affected --run` line.
  Denied by the allow-list (not retried): `agentq task tests affected` and `agentq task outcome check --file logs/T-009-outcome.md`.
- qa 2026-12-11: added `test/cli/doctor.{edge,hang,password}.test.ts`; typecheck, lint, edge, task and main tests pass.
  Filed B-T009-1 (high: hangs on a silent DB server) and B-T009-2 (medium: password printed with an unencoded `/`);
  their repro tests fail on purpose. Output padding differs from the contract's example; cosmetic, no bug.
- left: fix both bugs. No `verify:` line was left unrun; `tests affected --run` printed nothing and predates the split.
- developer 2026-12-11 (bug fix): B-T009-2 fixed in `describeTarget`: a database name holding `/` or `@` is an invalid URL,
  so the password is never printed. B-T009-1 fixed in `checkDatabase`: `db.destroy()` is raced against a 2 s timeout
  (`CLOSE_TIMEOUT_MS`), because `pool.end()` waits for the connection still being opened. `main` calls `process.exit`, so
  the abandoned socket does not block the CLI. `connectionTimeoutMillis` in `src/db/connection.ts` was not added (outside touches).
- verify: `doctor.hang`, `doctor.password`, `doctor.edge`, `doctor.test` all pass (13/13, DB-backed cases ran);
  `npm run typecheck` and `npm run lint` exit 0. Repro tests were not edited.
- left: `agentq task tests affected --run` printed nothing again, so it is unverified; the verifier should re-run it.
  Denied by the allow-list (not retried): `agentq task outcome check --file logs/T-009-developer-outcome.md`. The outcome block is in that file, unchecked.
- qa 2026-12-11 (re-check): both bug fixes hold. Added edge tests (unencoded password forms, no tables created, CLI exits
  on a silent server); doctor + main tests 28/28 with none skipped, typecheck and lint exit 0. `tests affected --run`
  printed nothing. No new bug: rejecting an unencoded `@` in a query or the `user:pw@/db?host=` socket form (read, not
  run) is noted in `reports/T-009.qa.json`. Left: the verifier runs the `verify:` lines.
