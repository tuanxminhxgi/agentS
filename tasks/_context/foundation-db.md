# Context pack: foundation-db

Tasks: T-004 (connection + SQL migrations + migrate script + test DB helper), T-005 (page-scoped repositories).
Requirement: `requirements/01-project-foundation.md`.

## Project conventions (fixed by T-001, do not re-decide)

- Node.js >= 22, npm, ESM, TypeScript strict, `NodeNext` imports with `.js` suffix, run through `tsx`.
- Tests: vitest, `test/**/*.test.ts`, mirroring `src/`. Lint forbids importing `pg` outside `src/db/**`.
- Dependencies already installed by T-001: `kysely`, `pg`, `@types/pg`. Do not add dependencies.
- `src/core/ids.ts`: `PageId` (branded kebab-case string = page key), `RunId`, `asPageId`, `newRunId`.
- `npm run db:migrate` = `tsx src/db/migrate.ts` (script registered by T-001; T-004 creates the file).
- Local Postgres 16 comes from `docker-compose.yml` (service `db`, T-001). Connection string from env only:
  `DATABASE_URL` (app), `TEST_DATABASE_URL` (tests).

## Migration decisions (T-004)

- Kysely `Migrator` with a **custom `MigrationProvider`** that reads plain SQL files
  `src/db/migrations/NNNN_<name>.sql` (sorted by name) and runs each file's text inside the migration's
  transaction via `sql.raw(text).execute(db)`. Up-only (no down files).
- Never schema-qualify table names (`public.x`): the queue runs each worker in its own schema through
  `search_path`, and Kysely's migration tables (`kysely_migration`, `kysely_migration_lock`) must follow it too.
- A second `db:migrate` run applies nothing and exits 0 (Kysely records applied migrations).
- `src/db/migrate.ts` exports `migrateToLatest(db): Promise<{applied: string[]}>` and
  `pendingMigrations(db): Promise<string[]>` (used by `doctor`, T-009), and runs `migrateToLatest` when executed
  as the entry point, printing the applied names or `no pending migrations`.
- `src/db/connection.ts`: `createDb(url: string): Db` (Kysely + `PostgresDialect` + `pg.Pool`), `type Db = Kysely<Database>`.
- `src/db/schema.ts`: the Kysely `Database` interface, one table interface per table, `Generated<>` for
  defaults, `ColumnType<Date, Date | string | undefined, never>` style for `created_at`. Also export
  `PAGE_OWNED_TABLES` (every table with a `page_id` column) as a `const` tuple and `type PageOwnedTable`.

## Initial tables (`0001_init.sql`)

Every page-owned row carries `page_id text not null references pages(id)`. `bigint generated always as
identity` ids, `timestamptz not null default now()` timestamps. Minimum columns (later requirements add
columns with new migrations - do not guess fields beyond these):

| table | columns |
|---|---|
| `pages` | `id text pk` (page key), `fb_page_id text unique null`, `name text not null`, `niche text not null`, `created_at`, `updated_at` |
| `page_state` | `page_id text pk references pages`, `paused boolean not null default false`, `reason text null`, `updated_at` |
| `sources` | `id`, `page_id`, `kind text not null check (kind in ('rss','sitemap','html'))`, `url text not null`, `settings jsonb not null default '{}'`, `enabled boolean not null default true`, `created_at`; unique `(page_id, url)` |
| `articles` | `id`, `page_id`, `source_id bigint null references sources`, `url text not null`, `canonical_url text not null`, `url_hash text not null`, `title text not null`, `author text null`, `published_at timestamptz null`, `date_unknown boolean not null default false`, `language text null`, `body text not null`, `fingerprint text null`, `triage jsonb null`, `fetched_at timestamptz not null default now()`; unique `(page_id, url_hash)` |
| `briefs` | `id`, `page_id`, `article_ids bigint[] not null`, `slot_at timestamptz null`, `content jsonb not null`, `status text not null`, `created_at` |
| `drafts` | `id`, `page_id`, `brief_id bigint not null references briefs`, `version int not null`, `text text not null`, `image_path text null`, `status text not null`, `created_at` |
| `reviews` | `id`, `page_id`, `draft_id bigint not null references drafts`, `score numeric(4,2) not null`, `issues jsonb not null default '[]'`, `model text not null`, `created_at` |
| `posts` | `id`, `page_id`, `draft_id bigint null references drafts`, `idempotency_key text not null unique`, `fb_post_id text null`, `scheduled_at timestamptz null`, `status text not null`, `permalink text null`, `created_at`, `updated_at` |
| `post_metrics` | `id`, `page_id`, `post_id bigint not null references posts`, `window text not null`, `metrics jsonb not null`, `collected_at timestamptz not null default now()`; unique `(post_id, window)` |
| `events` | `id`, `page_id text null references pages` (null = global/run-level event), `run_id text null`, `type text not null`, `stage text null`, `payload jsonb not null default '{}'`, `created_at`; index `(page_id, created_at)`, index `(type, created_at)` |

Index `page_id` on every page-owned table.

## Test DB helper (T-004, `test/helpers/db.ts`)

- `withTestDb()` for a test file: reads `TEST_DATABASE_URL`; creates a fresh schema `t_<random>` on a pool whose
  connections set `search_path` to it (pg `options: '-c search_path=t_xxx'`), runs `migrateToLatest`, returns
  `{ db, schema, drop() }`; `drop()` drops the schema cascade and destroys the pool.
  One schema per test file keeps parallel vitest files independent.
- `hasTestDb()` = `TEST_DATABASE_URL` is set. DB test files use `describe.skipIf(!hasTestDb())` so `npm run check`
  passes on a clean clone without Postgres; the queue always provides the URL (a vitest verify line without it is
  reported as skipped, never green).

## Repository decisions (T-005)

- Repositories live in `src/db/repositories/<table>.ts`; every function takes `db: Db` first and, for page-owned
  tables, `pageId: PageId` as a required argument and filters by it. No function reads across pages.
- Cross-page reads are only allowed in `src/analytics/**` and `src/watchdog/**` (admin/report queries) and in
  `src/db/repositories/pages.ts` (`listPages`, the root registry of pages).
- A guard test fails if `selectFrom(` / `updateTable(` / `deleteFrom(` / `insertInto(` appears in `src/**` outside
  `src/db/**`, `src/analytics/**`, `src/watchdog/**`.
- Only `pages`, `page_state` and `events` get full repositories now; the other tables get theirs in the
  requirement that first uses them. `selectForPage(db, table, pageId)` is the shared helper they will build on.

## Already known - do not search again

- No application code exists before T-001. Requirements 02-07 describe later work: do not build their repositories.
- Kysely `Migrator` API: `new Migrator({ db, provider })`, `migrateToLatest()` -> `{ error, results }`
  (`results[].status` is `Success` | `Error` | `NotExecuted`), `getMigrations()` -> `{ name, executedAt }[]`.
