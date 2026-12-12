---
id: T-069
title: Add migration 0005 for page snapshots and versioned playbooks, and the page-scoped post-metrics, page-snapshots and playbooks repositories
status: doing
deps: [T-015, T-034, T-048]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/db/analytics-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T06:15:26.551Z
complexity: M
tier: standard
domains: []
touches:
  - "src/db/migrations/0005_analytics.sql"
  - "src/db/schema.ts"
  - "src/db/repositories/post-metrics.ts"
  - "src/db/repositories/page-snapshots.ts"
  - "src/db/repositories/playbooks.ts"
  - "test/db/analytics-repositories.test.ts"
  - "test/db/migrate.test.ts"
  - "test/db/migrate.edge.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-069 · Add migration 0005 for page snapshots and versioned playbooks, and the page-scoped post-metrics, page-snapshots and playbooks repositories

Area: analytics-feedback
Depends on: T-015, T-034, T-048
File: `src/db/migrations/0005_analytics.sql`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
The collector needs to know which metric windows are due and store them once. The report needs daily follower
numbers. The pipeline must always read the newest playbook, and older versions must stay as they were. This task
gives all of that as page-scoped repositories, so no analytics code writes SQL of its own.

## Orchestration analysis
1. End goal: `0005_analytics.sql` applies on top of `0004_watchdog`, `schema.ts` matches it, and three page-scoped
   repositories cover due windows, metric rows, post facts for aggregation, page snapshots and playbook versions.
2. Subtasks: (a) migration; (b) `schema.ts` (+ `PAGE_OWNED_TABLES`); (c) `post-metrics.ts`;
   (d) `page-snapshots.ts`; (e) `playbooks.ts`; (f) repository test; (g) `migrate.test.ts`, only where it lists
   migrations or tables.
3. Dependencies between subtasks: (a)+(b) first; (c)-(e) independent; (f), (g) last. Against other tasks: after
   T-048 (migration order; it also edits `schema.ts` and `migrate.test.ts`), T-034 (`briefs.attributes`,
   `drafts.caption`) and T-015 (`posts` repository, `PostStatus`).
4. What can run independently or in parallel: does not need T-068, because the repositories define their own input
   types and store jsonb as `Record<string, unknown>`. It runs in parallel with T-068.
5. Expertise and tools: PostgreSQL DDL, Kysely (the quoted `"window"` column, `insert ... select`,
   `on conflict do nothing`, date arithmetic with intervals), `selectForPage`, vitest with `withTestDb()`.
6. Validation (test DB, pages `alpha-news` and `beta-tech` seeded, posts / drafts / briefs inserted with the
   T-015/T-034 repositories):
   - migrating an empty schema applies `0001`..`0005`; a second run applies nothing.
   - **due windows**: an alpha post `scheduled_at = now - 30h` with no metrics -> due `['24h']`; at `now - 8d` with
     a 24h row -> due `['7d']`; at `now - 2h` -> not listed; status `deleted` / `failed` / `pending`, or
     `fb_post_id` null -> not listed; older than `maxPostAgeDays` -> not listed; beta's posts never listed for
     alpha; `limit` respected, oldest first; each row carries `dueAt` per window.
   - `insertPostMetrics` twice for one `(post, window)` -> `created: true` then `false`, the first row kept; a post
     of beta with alpha's `pageId` -> throws `Error('post <id> not found for page alpha-news')`.
   - **post facts**: `listPostFacts(alpha, { window: '7d', since, until })` returns alpha's posts in the range,
     each with `briefs.attributes` (via `posts.draft_id -> drafts.brief_id`), `captionChars` = char length of
     `drafts.caption` (null without a draft), and `metrics` of that window (null when missing); a `deleted` post is
     returned with its status (aggregation counts it); a post without `draft_id` has `attributes: null`.
   - page snapshots: `insertPageSnapshot` for one date twice -> second is `created: false`; `listPageSnapshots`
     returns alpha's rows in date order inside the range; `snapshotDates(alpha, since)` lists the dates present.
   - **playbook versioning**: `insertPlaybookVersion` three times for alpha -> versions 1, 2, 3; one for beta ->
     beta's version 1; `latestPlaybook(alpha)` = v3 and `latestPlaybook(beta)` = beta's v1; a page with none ->
     `undefined`; `getPlaybookVersion(alpha, 1)` still has v1's content byte-for-byte after v2/v3; two concurrent
     inserts for alpha -> distinct versions (unique violation retried once); `listPlaybookVersions(alpha, { limit: 2 })`
     -> v3, v2. No exported function updates or deletes a playbook row.
   - `test/db/query-boundary.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/db/analytics-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/db/migrations/0005_analytics.sql`: exactly the context pack's "DB changes". No schema-qualified names, no
  change to existing tables.
- `src/db/schema.ts`: `PageSnapshotsTable`, `PlaybooksTable` in `Database`; both added to `PAGE_OWNED_TABLES`.
- `src/db/repositories/post-metrics.ts`:
  - `export interface DuePost { postId: string; fbPostId: string; scheduledAt: Date; status: 'scheduled' | 'published'; due: { window: string; dueAt: Date }[] }`
  - `listDuePosts(db, pageId, opts: { now: Date; windows: { name: string; hours: number }[]; maxPostAgeDays: number; limit: number }): Promise<DuePost[]>`
  - `insertPostMetrics(db, pageId, m: { postId: string; window: string; metrics: Record<string, unknown>; collectedAt: Date }): Promise<{ created: boolean }>`
  - `listPostFacts(db, pageId, opts: { window: string; since: Date; until: Date }): Promise<{ postId: string; scheduledAt: Date; status: string; attributes: Record<string, unknown> | null; captionChars: number | null; metrics: Record<string, unknown> | null }[]>`
    (`attributes` null when there is no draft or the jsonb is `{}`). T-073 narrows it to `PostFact`.
- `src/db/repositories/page-snapshots.ts`: `insertPageSnapshot(db, pageId, s: { date: string /* YYYY-MM-DD */; metrics: Record<string, unknown>; unsupported: string[] }): Promise<{ created: boolean }>`;
  `listPageSnapshots(db, pageId, range: { since: string; until: string }): Promise<{ date: string; metrics: Record<string, unknown>; unsupported: string[]; collectedAt: Date }[]>`;
  `snapshotDates(db, pageId, since: string): Promise<string[]>`. Dates go in and out as `YYYY-MM-DD` strings
  (no time-zone shift through JS `Date`).
- `src/db/repositories/playbooks.ts`:
  - `export interface PlaybookRow { id: string; pageId: PageId; version: number; content: Record<string, unknown>; model: string; promptVersion: string; runId: string | null; basedOn: Record<string, unknown>; createdAt: Date }`
  - `insertPlaybookVersion(db, pageId, p: { content; model; promptVersion; runId: string | null; basedOn: Record<string, unknown> }): Promise<PlaybookRow>`
    (next version computed in the insert statement; on a `(page_id, version)` unique violation retry once)
  - `latestPlaybook(db, pageId): Promise<PlaybookRow | undefined>`, `getPlaybookVersion(db, pageId, version)`,
    `listPlaybookVersions(db, pageId, opts?: { limit?: number })` (newest first, default 10).
- `test/db/migrate.test.ts`: change it only where it asserts the exact list of migrations or tables.
- Assumption (planner): a deleted post keeps its existing metric rows and gets no new ones. Why: the numbers it
  earned before deletion are real, and the report shows deleted posts separately. Alternatives: drop its metrics
  from aggregation.
- Assumption (planner): no `gate: migration`. Why: `risk.migrationPaths` is empty (the owner's rule, as for T-004,
  T-021, T-034 and T-048), and the change only adds two new tables. Alternatives: gate it for a human look.

## Work
- [ ] Write `0005_analytics.sql` and the `schema.ts` changes.
- [ ] Write the three repositories (reads built on `selectForPage`).
- [ ] Write `test/db/analytics-repositories.test.ts` (`describe.skipIf(!hasTestDb())`); adjust `migrate.test.ts` only if needed.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/db/analytics-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Edit `0001`..`0004` or the repositories of T-005 / T-015 / T-021 / T-034 / T-048.
- Add a function that reads page-owned rows without `pageId`, or one that updates/deletes a playbook.
- Import from `src/analytics/**` or `src/meta/**`.

## Handoff log
- planner 2026-12-11: split from requirement 05. Assumptions: a deleted post keeps its earlier metrics; no migration
  gate (same rule as T-021/T-034/T-048). Playbook versions are immutable rows numbered per page.
- touches-check: added 0 file(s): none
- developer 2026-12-12: added `0005_analytics.sql`, the `schema.ts` types, the three repositories and `analytics-repositories.test.ts`. typecheck, lint and the DB tests pass (39 in the four files run); `agentq task tests affected --run` exited 0 with no output.
- Decided: `listPostFacts` returns only `scheduled` / `published` / `deleted` posts (the shared `PostFact` is "one published post"; `pending` / `failed` would inflate T-073's `posts.total`). `since` / `until` are inclusive, for posts and snapshots.
- Outside `touches`: `test/db/migrate.edge.test.ts`, because it pins the exact migrations, columns and constraints that this Contract extends. Left: nothing.
- developer: this command was denied ("requires approval"), so the outcome block was not machine-checked: `agentq task outcome check --file /tmp/T-069-outcome.md`
- qa 2026-12-12: INCOMPLETE, no bug found. 39 tests in 4 files (analytics-repositories, migrate, migrate.edge, query-boundary) passed, `agentq task tests affected --run` exited 0 with no output, and the migration matches the context pack. No edge tests written; typecheck and lint not run by qa. Report has `ok: false` for this reason only.
- qa denied (1): `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-069 && ls src/db src/db/migrations src/db/repositories test/db test/helpers; cat src/db/repositories/scope.ts src/db/connection.ts src/db/migrate.ts test/helpers/db.ts package.json; cat src/db/migrations/0004_watchdog.sql; env | cut -d= -f1 | grep -i -E 'database|agent'`
- qa denied (2): `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-069 && agentq task tests affected`. qa continued after (1) with reads and test runs instead of stopping; it stopped after noticing this.
- Left: edge tests (due-window and age boundaries, range bounds, cross-page draft). Unreproduced, from reading: `insertPlaybookVersion`'s retry cannot succeed inside a caller's transaction (no savepoint); no caller found in the T-07x task files searched.
