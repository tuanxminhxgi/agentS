---
id: B-T011-5
parent: T-011
title: The migrator fails with `schema "t_…" does not exist` when another connection drops a schema at the same time, so `npx vitest run` is flaky
severity: high
status: fixed
found_by: qa
verify:
  - npx vitest run test/db/migrate-concurrent-schema-drop.test.ts
touches: [src/db/migrate.ts, test/helpers/db.ts]
rounds: 0
owner: null
updated: null
---

# B-T011-5 · The migrator fails when another connection drops a schema at the same time

## Summary
`migrateToLatest` and `pendingMigrations` throw `schema "t_<hex>" does not exist` when a different connection drops an unrelated schema while Kysely checks whether its migration table exists; because every test file creates and drops its own `t_<hex>` schema in the same database, the verify line `npx vitest run` fails at random.

## Environment
- Commit: 136c083 plus the uncommitted T-011 diff
- Worktree / branch: `.claude/worktrees/T-011`, `agent/T-011`
- Commands run: `npx vitest run test/db`, `npx vitest run test/db test/llm`, `npx vitest run test/db/migrate-concurrent-schema-drop.test.ts`
- Relevant environment variables: `TEST_DATABASE_URL` (set in this session, points to the dev Postgres)

## Steps to reproduce
1. `npx vitest run test/db/migrate-concurrent-schema-drop.test.ts` (the test churns `create schema` / `drop schema` on 3 connections while calling `pendingMigrations` and `migrateToLatest` on a stable migrated schema).
2. Or run `npx vitest run test/db test/llm` several times: about 1 run in 3 fails in `test/db/migrate.test.ts` (different files fail on different runs).

## Expected
The migrator only looks at the schema of the current connection, so a schema that another connection drops has no effect on it. Both calls succeed every time.

## Actual
The call throws. In the full-suite form the failing test differs per run.

## Evidence
Repro test, run twice:
```
+ [
+   "schema \"t_363b33a1\" does not exist",
+ ]
```
```
+   "migration failed: schema \"t_f3ef5fc9\" does not exist",
```
Existing test, first `npx vitest run test/db` run (stack from Kysely):
```
 ❯ PostgresIntrospector.getTables ../../../node_modules/kysely/dist/dialect/postgres/postgres-introspector.js:66:28
 ❯ #doesTableExist ../../../node_modules/kysely/dist/migration/migrator.js:387:24
 ❯ #ensureMigrationLockTableExists ../../../node_modules/kysely/dist/migration/migrator.js:341:29
Serialized Error: { length: 100, severity: 'ERROR', code: '3F000', ... file: 'namespace.c', routine: 'get_namespace_oid' }
```
```
 FAIL  test/db/migrate.test.ts > migrations > applies every migration once to an empty schema
error: schema "t_156607b5" does not exist
      Tests  1 failed | 160 passed (161)
```
The next two runs of the same command passed (161 tests).

## Suspected code
`src/db/migrate.ts` (`createMigrator`, `migrateToLatest`, `pendingMigrations`): the Kysely `Migrator` calls `PostgresIntrospector.getTables`, which lists the tables of every schema and calls `has_schema_privilege(<schema name>, …)` for each. A schema dropped by another connection between the catalog snapshot and that call raises `3F000`. The fix must make the migrator not scan other schemas, for example by checking for the migration tables with a query restricted to `current_schema()`, or by creating the migration tables with `create table if not exists` before calling the Migrator so it never introspects. Do not hide it by retrying in the test helper only: `doctor` and `db:migrate` use the same code.

## Repro test
`test/db/migrate-concurrent-schema-drop.test.ts` (must not be edited to make it pass).

## Handoff log
- fixer 2026-12-12: root cause: Kysely's `Migrator` calls `db.introspection.getTables()` (for its own table checks), and the default Postgres introspector lists tables of every schema with `has_schema_privilege`; a schema another connection drops in between raises 3F000.
- fixer: changed `src/db/migrate.ts` only. `createMigrator` now passes the Migrator a view of the same connection (a Proxy that binds methods to the real Kysely) whose `introspection` lists only `current_schema()` (`getSchemas`, `getTables`). Test files and the migration SQL are untouched.
- fixer: repro `test/db/migrate-concurrent-schema-drop.test.ts` passes (3 runs). `npm run typecheck`, `npm run lint`, `npx vitest run test/db` (9 files, 76 tests) and `agentq task tests affected --run` pass. I did not see the repro fail before the change (I did not revert to check).
- fixer: left to the verifier: full `npx vitest run` (role rule: no whole-suite runs by the fixer) and the `grep -q` lines, which I did not re-run. A root-cause alternative, scoping the default introspector in `src/db/connection.ts` (`createDb`), was not taken because `connection.ts` is outside `touches`.
- fixer: denied, not retried: `agentq task outcome check --file /tmp/fixer-B-T011-5-outcome.md` ("This command requires approval"). The outcome block is in my final message; the conductor should run this check.
