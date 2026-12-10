---
id: T-004
title: Add the Postgres schema - Kysely connection, SQL migrations for the initial tables, db:migrate, test DB helper
status: doing
deps: [T-001]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/db/migrate.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-10T16:59:38.331Z
complexity: M
tier: standard
domains: []
risk: medium
touches:
  - src/db/connection.ts
  - src/db/schema.ts
  - src/db/migrate.ts
  - src/db/migrations/0001_init.sql
  - test/helpers/db.ts
  - test/db/migrate.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-db
workflow: null
---

# T-004 · Add the Postgres schema - Kysely connection, SQL migrations for the initial tables, db:migrate, test DB helper

Area: foundation
Depends on: T-001
File: `src/db/migrations/0001_init.sql`
Requirement: `requirements/01-project-foundation.md`

## Goal
Every later requirement stores its state in Postgres (articles, briefs, drafts, reviews, posts, metrics, audit
events, pause flags). This task creates those tables with an idempotent migration runner, plus a typed Kysely
`Database` and a per-test-file schema helper for the DB tests that follow.

## Orchestration analysis
1. End goal: running `npm run db:migrate` against an empty database creates the ten tables, and a second run
   applies nothing. The `Database` types match the SQL. Tests get an isolated migrated schema through one helper.
2. Subtasks: (a) `0001_init.sql` with the ten tables from the context pack; (b) `schema.ts` Kysely types +
   `PAGE_OWNED_TABLES`; (c) `connection.ts`; (d) `migrate.ts` (SQL-file provider, `migrateToLatest`,
   `pendingMigrations`, entry point); (e) `test/helpers/db.ts`; (f) `test/db/migrate.test.ts`.
3. Dependencies between subtasks: (a) and (b) must agree column for column; (c) before (d); (d) before (e) and (f).
4. What can run independently or in parallel: runs in parallel with T-002 and T-003. T-005 (repositories) and
   T-009 (doctor) depend on it.
5. Expertise and tools: PostgreSQL DDL, Kysely `Migrator`/`MigrationProvider`, `pg` pool options, vitest.
6. Validation: the migrate test, against `TEST_DATABASE_URL` through the helper, checks that the first run
   applies `0001_init` and that every table exists in the test schema (`information_schema.tables`). A second run
   applies nothing, and `pendingMigrations` returns `[]` afterwards. Every table in `PAGE_OWNED_TABLES` has a
   `page_id` column that is NOT NULL, and `events.page_id` is nullable. Inserting a `sources` row with an unknown
   `page_id` fails on the foreign key. The test is skipped when no test DB is set; the queue always sets one.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/db/migrate.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/db/connection.ts`: `export type Db = Kysely<Database>`;
  `export function createDb(url: string, opts?: { searchPath?: string; max?: number }): Db`.
  `searchPath` becomes the pg `options: '-c search_path=<name>'`.
- `src/db/schema.ts`: `export interface Database { pages: PagesTable; page_state: PageStateTable; sources: ...; articles: ...; briefs: ...; drafts: ...; reviews: ...; posts: ...; post_metrics: ...; events: EventsTable }`;
  `export const PAGE_OWNED_TABLES = ['page_state','sources','articles','briefs','drafts','reviews','posts','post_metrics'] as const`;
  `export type PageOwnedTable = (typeof PAGE_OWNED_TABLES)[number]`. `events` is not in the list: its `page_id`
  is nullable, and T-005 scopes it explicitly.
- `src/db/migrate.ts`: `export async function migrateToLatest(db: Db): Promise<{ applied: string[] }>` (throws
  when a migration fails, with its name in the message); `export async function pendingMigrations(db: Db): Promise<string[]>`;
  `export const MIGRATIONS_DIR` (absolute path of `src/db/migrations`). As the entry point it reads
  `DATABASE_URL` (via `readSecret` if T-002 has merged, otherwise `process.env` with the same error message),
  migrates, prints `applied: <names>` or `no pending migrations`, and exits 0 (1 on failure).
- `src/db/migrations/0001_init.sql`: the tables and indexes exactly as in the context pack's table. There are no
  schema-qualified names.
- `test/helpers/db.ts`: `export function hasTestDb(): boolean`;
  `export async function withTestDb(): Promise<{ db: Db; schema: string; drop(): Promise<void> }>`.
  It creates the schema `t_<8 random hex>`, connects with that `searchPath`, and runs `migrateToLatest`.
- Assumption (planner): `bigint generated always as identity` ids and a text page key as `pages.id`. Why: the page
  key is already the stable, human-readable identity in config and logs. Alternatives: uuid ids; a serial
  `pages.id` with a separate `key` column.
- Assumption (planner): no `gate: migration`. Why: `risk.migrationPaths` in the queue config is empty (the owner's
  rule), and this is the initial schema of an empty database. Alternatives: gate it for a human look before start.

## Work
- [ ] Write `0001_init.sql` and `schema.ts` side by side (same columns, same nullability).
- [ ] Write `connection.ts` and `migrate.ts` (custom provider: read `*.sql` sorted by name, `up` runs `sql.raw`).
- [ ] Write `test/helpers/db.ts` and `test/db/migrate.test.ts` (`describe.skipIf(!hasTestDb())`, `drop()` in `afterAll`).
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/db/migrate.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/db/migrate.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Add columns beyond the context pack; later requirements add their own migrations.
- Write repositories or queries outside `migrate.ts` (T-005).
- Hard-code a schema name, a host or credentials.

## Handoff log
- planner 2026-12-10: split from requirement 01. Assumptions: identity ids + text page key; no migration gate
  (config rule is empty). DB tests need `TEST_DATABASE_URL` (see Q-002); without it the queue marks the vitest
  line skipped, and the task waits in needs-human.
- developer 2026-12-10: stopped before writing code; a command was denied. Exact command: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-004 && cat eslint.config.js .gitignore; cat src/core/ids.ts test/scaffold.test.ts; ls logs node_modules/kysely/dist; env | grep -c -E '^(TEST_)?DATABASE_URL='; cat tasks/INBOX.md`
  The refusal named it as needing approval up to `env`. This was my mistake: the env probe was not needed. I did not retry it (session rule: log and stop).
  Left: everything (SQL, schema, connection, migrate, helper, test); no verify command was run. A rerun should use Read for files and skip `env`.
  Also denied: `agentq task outcome check --file logs/T-004-outcome.md`, so the final outcome block is unchecked.
- developer 2026-12-11: implemented all six `touches` files; typecheck, lint, migrate test (4 passed) and `tests affected --run` (exit 0, no output) are green; `npm run db:migrate` itself was not run. Decided: Kysely gets `migrationTableSchema = current_schema()` (else a migration table in any schema counts), and `searchPath` drops a URL `options` param (else the URL wins).
  Denied after the checks: `agentq task worktree rm logs/T-004-outcome.md`; that stale "failed" draft is still there, untracked, and should not be committed.
- qa 2026-12-11: added `test/db/migrate.edge.test.ts` (SQL vs context pack, rollback, concurrency, entry point); both migrate test files (15 passed), typecheck, lint and `tests affected --run` (exit 0, no output) are green; no bugs, report in `reports/T-004.qa.json`.
  Decided: the stale `logs/T-004-outcome.md` is not a code bug, but it is now staged and still says "failed"; replace or drop it before commit. Left: `npm run db:migrate` via the npm script was not run (the entry point was run with `node --import tsx`).
  Non-blocking, outside this contract, not reproduced: `createDb` adds no `error` listener on the pg pool, which matters once a long-running process uses it.
