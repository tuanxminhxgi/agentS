---
id: T-021
title: Add migration 0002 for ingestion state and the page-scoped sources, articles and ingest_seen repositories
status: doing
deps: [T-005]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/db/ingest-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T01:25:17.597Z
complexity: M
tier: standard
domains: []
touches:
  - "src/db/migrations/0002_ingest.sql"
  - "src/db/schema.ts"
  - "src/db/repositories/sources.ts"
  - "src/db/repositories/articles.ts"
  - "src/db/repositories/ingest-seen.ts"
  - "test/db/ingest-repositories.test.ts"
  - "test/db/migrate.test.ts"
  - "test/db/migrate.edge.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-021 · Add migration 0002 for ingestion state and the page-scoped sources, articles and ingest_seen repositories

Area: news-ingestion
Depends on: T-005
File: `src/db/migrations/0002_ingest.sql`
Requirement: `requirements/03-news-ingestion.md`

## Goal
Ingestion must remember per page which sources exist and their conditional-request state, which candidate URLs
were already handled (so a second run inserts and refetches nothing), and each article's triage result in a form
the content pipeline (requirement 04) can filter on. All of it stays strictly per page.

## Orchestration analysis
1. End goal: `0002_ingest.sql` applies on top of `0001_init`, `schema.ts` matches it, and three page-scoped
   repositories give the ingestion code everything it stores or reads.
2. Subtasks: (a) migration; (b) `schema.ts` types + `ingest_seen` in `PAGE_OWNED_TABLES`; (c) `sources.ts`;
   (d) `articles.ts`; (e) `ingest-seen.ts`; (f) repository test; (g) adjust `test/db/migrate.test.ts` only if it
   asserts the exact migration list or table list.
3. Dependencies between subtasks: (a) and (b) together; (c)-(e) after (b), independent of each other; (f), (g) last.
4. What can run independently or in parallel: does not need T-020 (repositories take plain input types), so it runs
   in parallel with T-020 and every T-022..T-026 task. T-027 needs it.
5. Expertise and tools: PostgreSQL DDL (`alter table ... add column`, check constraints, `on conflict`), Kysely
   query builder, the `selectForPage` helper, vitest with `withTestDb()`.
6. Validation (test DB): migrating an empty schema applies `0001_init` and `0002_ingest`; a second run applies
   nothing. Seeding pages `alpha-news` and `beta-tech`:
   - `syncSources(alpha, [a, b])` adds 2; `syncSources(alpha, [b'])` (b with new settings) updates b and disables a
     (row kept, `enabled = false`); `listSources(alpha, { enabledOnly: true })` returns only b; beta sees none.
   - `recordFetch` with `status: 'ok'` stores etag/last-modified; with `not-modified` keeps the stored values and
     updates `last_fetched_at` / `last_status`.
   - `insertArticle` twice with the same `urlHash` -> `inserted: true` then `inserted: false` with the first id; the
     same hash on beta inserts its own row.
   - `recentFingerprints(alpha, since)` returns only alpha's non-null fingerprints fetched since `since`.
   - `listPendingTriage(alpha)` returns only alpha's pending rows, oldest first; `saveTriage` sets status `done`,
     `relevance`, `timeliness`, `triaged_at` and the jsonb; `saveTriage(beta, alphaArticleId, ...)` throws (no row);
     `markTriageFailed` sets `failed`.
   - `seenUrlHashes(alpha, [h1, h2])` returns the marked ones only; `markSeen` twice with one hash keeps the first row.
   - A relevance of 11 is rejected by the check constraint.
   The query-boundary guard still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/db/ingest-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/db/migrations/0002_ingest.sql`: exactly the context pack's "DB changes". No schema-qualified names, no
  change to existing columns.
- `src/db/schema.ts`: new columns on `SourcesTable` / `ArticlesTable`, new `IngestSeenTable`, `ingest_seen` in
  `Database` and in `PAGE_OWNED_TABLES`.
- `src/db/repositories/sources.ts`:
  - `export interface SourceSpec { kind: 'rss' | 'sitemap' | 'html'; url: string; enabled: boolean; settings: Record<string, unknown> }`
  - `export interface SourceRow { id: string; pageId: PageId; kind: SourceSpec['kind']; url: string; settings: Record<string, unknown>; enabled: boolean; etag: string | null; lastModified: string | null; lastFetchedAt: Date | null; lastStatus: string | null; lastError: string | null }`
  - `syncSources(db, pageId, specs: SourceSpec[]): Promise<{ added: number; updated: number; disabled: number }>` -
    upsert on `(page_id, url)`; rows of this page whose url is not in `specs` get `enabled = false` (never deleted:
    articles reference them). One transaction.
  - `listSources(db, pageId, opts?: { enabledOnly?: boolean }): Promise<SourceRow[]>` (ordered by id).
  - `recordFetch(db, pageId, sourceId: string, s: { status: string; etag?: string | null; lastModified?: string | null; error?: string | null; at: Date }): Promise<void>` -
    etag / last-modified are overwritten only when `status === 'ok'`.
- `src/db/repositories/articles.ts`:
  - `export interface NewArticle { sourceId: string | null; url: string; canonicalUrl: string; urlHash: string; title: string; author: string | null; publishedAt: Date | null; dateUnknown: boolean; language: string | null; body: string; fingerprint: string | null; origin: 'run' | 'backfill' }`
  - `insertArticle(db, pageId, a: NewArticle): Promise<{ inserted: true; id: string } | { inserted: false; existingId: string }>`
    (`on conflict (page_id, url_hash) do nothing`, then read the existing id for this page).
  - `recentFingerprints(db, pageId, since: Date): Promise<{ id: string; fingerprint: string }[]>`.
  - `export interface PendingArticle { id: string; url: string; title: string; publishedAt: Date | null; dateUnknown: boolean; body: string }`;
    `listPendingTriage(db, pageId, limit: number): Promise<PendingArticle[]>` (`triage_status = 'pending'`, oldest `fetched_at` first).
  - `export interface TriageRecord { relevance: number; timeliness: 'timely' | 'evergreen'; sensitivity: string[]; summary: string; reason: string; model: string; promptVersion: string }`;
    `saveTriage(db, pageId, articleId: string, t: TriageRecord): Promise<void>` (throws `Error('article <id> not found for page <pageId>')` when no row matched).
  - `markTriageFailed(db, pageId, articleId: string, reason: string): Promise<void>` (triage jsonb `{ error: reason }`; same not-found rule).
  - `countArticles(db, pageId, opts?: { origin?: 'run' | 'backfill' }): Promise<number>`.
- `src/db/repositories/ingest-seen.ts`:
  - `seenUrlHashes(db, pageId, hashes: string[]): Promise<Set<string>>` (empty input -> empty set, no query).
  - `markSeen(db, pageId, e: { urlHash: string; url: string; outcome: 'inserted' | 'duplicate' | 'skipped'; reason?: string | null; articleId?: string | null }): Promise<void>` (`on conflict do nothing`).
- `test/db/migrate.test.ts` (T-004): change it only where it asserts the exact list of applied migrations or
  tables, so it accepts `0002_ingest` / `ingest_seen`. Leave the rest alone.
- Assumption (planner): a separate `ingest_seen` table instead of storing skipped URLs as article rows. Why: skipped
  and duplicate URLs have no body, `articles.body` is NOT NULL, and the pipeline must never pick them up.
  Alternatives: a `status` column on `articles` with a nullable body; an in-memory seen set (refetches every run).
- Assumption (planner): denormalised `relevance` / `timeliness` / `triage_status` columns next to the full
  `triage` jsonb. Why: requirement 04 filters and sorts on them; typed indexed columns beat jsonb paths.
  Alternatives: jsonb only.
- Assumption (planner): no `gate: migration`. Why: `risk.migrationPaths` is empty (the owner's rule, same as
  T-004) and the change only adds nullable/defaulted columns and a new table. Alternatives: gate it for a human look.

## Work
- [ ] Write `0002_ingest.sql` and the matching `schema.ts` changes.
- [ ] Write the three repositories (built on `selectForPage` for reads).
- [ ] Write `test/db/ingest-repositories.test.ts` (`describe.skipIf(!hasTestDb())`); adjust `test/db/migrate.test.ts`
      only if needed.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/db/ingest-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Edit `0001_init.sql` or any repository from T-005 / T-015.
- Add a function that reads page-owned rows without `pageId`.
- Import from `src/ingest/**` (the repositories define their own input types; T-027 maps).

## Handoff log
- planner 2026-12-10: split from requirement 03. Assumptions: `ingest_seen` table for handled URLs; denormalised
  triage columns; no migration gate (config rule is empty). DB tests need `TEST_DATABASE_URL` (Q-002).
- developer 2026-12-11: stopped on a denied command, no code or tests written or run. Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-021 && printenv TEST_DATABASE_URL | sed -E 's#//[^@]*@#//***@#'; ls node_modules | head -3; git log --oneline -3`
  It was only my own environment probe, not a `verify:` line; whether the verify lines are allowed was not tried. All of the Contract is left to do.
  Also denied: `agentq task outcome check --file logs/T-021-outcome.md`, so the outcome block is unchecked. The allow-list may need a look, as `verify:` also uses `agentq`.
  For the next run: `test/db/migrate.edge.test.ts` (outside `touches`) also pins the `0001_init`-only migration list, columns and constraints, so it needs updating with `0002_ingest`; `migrate.test.ts` lines 47-53 do too.
- developer 2026-12-11 (retry): implemented the Contract; typecheck, lint, 59 DB tests (6 files) and `agentq task tests affected --run` pass. Added `migrate.edge.test.ts` to `touches` (it pinned the `0001_init`-only schema). `disabled` counts rows newly switched off, `updated` every listed url that already existed. Stray `logs/T-021-outcome.md` can be deleted.
- qa 2026-12-11: added `test/db/ingest-repositories.edge.test.ts` (edge cases, plus 0002 over existing 0001 rows); with the task's DB tests 34 pass, none skipped; typecheck, lint and `agentq task tests affected --run` are clean. No bugs filed; report in `reports/T-021.qa.json`.
  Left: the verifier runs `verify:`. Note for T-028 (by design of the DB changes, not a bug): `source_id` and `article_id` are not checked to belong to the same page, so the caller must pass this page's ids.
