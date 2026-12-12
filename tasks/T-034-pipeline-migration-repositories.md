---
id: T-034
title: Add migration 0003 for pipeline state and the page-scoped briefs, drafts, reviews and article-picks repositories
status: doing
deps: [T-021]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/db/pipeline-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T06:02:01.609Z
complexity: M
tier: standard
domains: []
touches:
  - "src/db/migrations/0003_pipeline.sql"
  - "src/db/schema.ts"
  - "src/db/repositories/briefs.ts"
  - "src/db/repositories/drafts.ts"
  - "src/db/repositories/reviews.ts"
  - "src/db/repositories/article-picks.ts"
  - "test/db/pipeline-repositories.test.ts"
  - "test/db/migrate.test.ts"
  - "test/db/migrate.edge.test.ts"
  - "test/db/pipeline-repositories.edge.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-034 · Add migration 0003 for pipeline state and the page-scoped briefs, drafts, reviews and article-picks repositories

Area: content-pipeline
Depends on: T-021
File: `src/db/migrations/0003_pipeline.sql`
Requirement: `requirements/04-content-pipeline.md`

## Goal
The daily job must be safe to re-run: a slot planned once is never planned again, every draft version, guard
result and review is kept for provenance and the owner's shadow-mode review, and articles already used by a page
are not offered to it again. All of it stays strictly per page.

## Orchestration analysis
1. End goal: `0003_pipeline.sql` applies on top of `0002_ingest`, `schema.ts` matches it, and four page-scoped
   repositories give the pipeline everything it stores or reads.
2. Subtasks: (a) migration; (b) `schema.ts`; (c) `briefs.ts`; (d) `drafts.ts`; (e) `reviews.ts`;
   (f) `article-picks.ts`; (g) repository test; (h) `migrate.test.ts` only where it lists migrations/tables.
3. Dependencies between subtasks: (a)+(b) first; (c)-(f) independent; (g), (h) last. Against other tasks: after
   T-021 (migration order, `articles` triage columns; both edit `schema.ts` and `migrate.test.ts`).
4. What can run independently or in parallel: does not need T-033 (repositories define their own input types), so
   it runs in parallel with T-033 and T-035..T-041.
5. Expertise and tools: PostgreSQL DDL (`alter table`, partial checks, `= any(array)`), Kysely, `selectForPage`,
   vitest with `withTestDb()`.
6. Validation (test DB, pages `alpha-news` and `beta-tech` seeded):
   - migrating an empty schema applies `0001`..`0003`; a second run applies nothing.
   - `insertBrief` twice with one slot key -> `created: true` then `created: false` with the first row; the same slot
     key on beta creates its own row; status `bogus` is rejected by the check constraint.
   - `setBriefStatus(alpha, id, 'dropped', { droppedReason })` stores the reason; `setBriefStatus(beta, alphaId, ...)` throws.
   - `listBriefsBySlotKeys(alpha, keys)` returns only alpha's rows for those keys.
   - `insertDraft` versions 1 and 2 for one brief; version 1 again returns the existing row; `latestDraft` = v2;
     `setDraftGuard`, `setDraftStatus`, `setDraftImage` update only alpha's row.
   - `recentPostedCaptions(alpha, since)` returns accepted drafts whose brief is `scheduled` or `awaiting-approval`,
     created since `since`, never beta's.
   - `listAwaitingApproval(alpha)` returns brief + latest accepted draft pairs, oldest slot first.
   - `insertReview` / `listReviews` round-trip `issues` and `passed`.
   - `listPlannableArticles(alpha, ...)`: only `triage_status = 'done'`, `relevance >= minRelevance`,
     `date_unknown = false`, `published_at` not null, not referenced by any alpha brief; a `timely` article older
     than `timelySince` is excluded, an old `evergreen` one is included; beta's articles never appear; an article
     used by a beta brief is still plannable for alpha.
   The query-boundary guard still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/db/pipeline-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/db/migrations/0003_pipeline.sql`: exactly the context pack's "DB changes". No schema-qualified names, no
  change to existing columns.
- `src/db/schema.ts`: the new columns on `BriefsTable`, `DraftsTable`, `ReviewsTable`.
- `src/db/repositories/briefs.ts`:
  - `export type BriefStatus = 'briefed' | 'accepted' | 'awaiting-approval' | 'scheduled' | 'dropped' | 'no-article'`
  - `export interface BriefRow { id: string; pageId: PageId; slotKey: string; slotAt: Date; articleIds: string[]; content: Record<string, unknown>; attributes: Record<string, unknown>; status: BriefStatus; droppedReason: string | null; createdAt: Date; updatedAt: Date }`
  - `insertBrief(db, pageId, b: { slotKey: string; slotAt: Date; articleIds: string[]; content: Record<string, unknown>; attributes: Record<string, unknown>; status: BriefStatus; droppedReason?: string | null }): Promise<{ row: BriefRow; created: boolean }>` (`on conflict (page_id, slot_key) do nothing`, then read)
  - `getBrief(db, pageId, id)`, `listBriefsBySlotKeys(db, pageId, keys: string[])` (empty -> no query),
    `setBriefStatus(db, pageId, id, status, opts?: { droppedReason?: string; slotAt?: Date })` (throws
    `Error('brief <id> not found for page <pageId>')` when no row matched).
- `src/db/repositories/drafts.ts`:
  - `export type DraftStatus = 'pending-review' | 'guard-failed' | 'rejected' | 'accepted'`
  - `export interface DraftRow { id; pageId; briefId; version: number; text: string; caption: string | null; hashtags: string[]; guard: Record<string, unknown> | null; image: Record<string, unknown> | null; imagePath: string | null; promptVersion: string | null; model: string | null; fingerprint: string | null; status: DraftStatus; createdAt: Date; updatedAt: Date }`
  - `insertDraft(db, pageId, d: { briefId; version; text; caption; hashtags; promptVersion; model; fingerprint; status }): Promise<{ row: DraftRow; created: boolean }>`
  - `getDraft`, `listDrafts(db, pageId, briefId)` (by version), `latestDraft(db, pageId, briefId)`,
    `setDraftGuard(db, pageId, id, guard, status)`, `setDraftStatus(db, pageId, id, status)`,
    `setDraftCaption(db, pageId, id, caption, fingerprint)`, `setDraftImage(db, pageId, id, imagePath, image)` - same not-found rule.
  - `recentPostedCaptions(db, pageId, since: Date): Promise<{ draftId: string; caption: string; fingerprint: string | null }[]>`
  - `listAwaitingApproval(db, pageId): Promise<{ brief: BriefRow; draft: DraftRow }[]>`
- `src/db/repositories/reviews.ts`: `insertReview(db, pageId, r: { draftId; score: number; issues: unknown[]; model; promptVersion; passed: boolean }): Promise<{ id: string }>`,
  `listReviews(db, pageId, draftId)`, `listReviewsForBrief(db, pageId, briefId)`.
- `src/db/repositories/article-picks.ts`:
  - `export interface PlannableArticleRow { id; title; canonicalUrl; publishedAt: Date; fetchedAt: Date; relevance: number; timeliness: 'timely' | 'evergreen'; sensitivity: string[]; summary: string; body: string }`
    (`sensitivity` / `summary` from the `triage` jsonb; missing -> `[]` / `''`)
  - `listPlannableArticles(db, pageId, opts: { minRelevance: number; timelySince: Date; limit: number }): Promise<PlannableArticleRow[]>`
    (relevance desc, then `published_at` desc).
- `test/db/migrate.test.ts`: change it only where it asserts the exact list of migrations or tables.
- Assumption (planner): an article is "used" once any brief of the page references it, whatever that brief's status.
  Why: a dropped slot's article failed review once; offering it again the same day mostly repeats the failure.
  Alternatives: only scheduled briefs count; a cooldown in days.
- Assumption (planner): no `gate: migration`. Why: `risk.migrationPaths` is empty (the owner's rule, as for T-004 and
  T-021) and the change only adds nullable/defaulted columns and constraints on tables that are still empty.
  Alternatives: gate it for a human look.

## Work
- [ ] Write `0003_pipeline.sql` and the `schema.ts` changes.
- [ ] Write the four repositories (reads built on `selectForPage`).
- [ ] Write `test/db/pipeline-repositories.test.ts` (`describe.skipIf(!hasTestDb())`); adjust `migrate.test.ts` only if needed.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/db/pipeline-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Edit `0001_init.sql`, `0002_ingest.sql`, or the repositories of T-005 / T-015 / T-021.
- Add a function that reads page-owned rows without `pageId`.
- Import from `src/pipeline/**`.

## Handoff log
- planner 2026-12-10: split from requirement 04. Assumptions: any brief marks its articles as used; no migration
  gate (same rule as T-021). The `(page_id, slot_key)` unique index is what makes re-planning impossible.
- developer 2026-12-12: added `0003_pipeline.sql`, the `schema.ts` columns and `briefs.ts`, `drafts.ts`, `reviews.ts`,
  `article-picks.ts` (reads via `selectForPage`; the two cross-table reads use a subquery, not a join, because the
  unqualified `page_id` filter of `selectForPage` would be ambiguous after a join). Tests: `pipeline-repositories.test.ts` (20, real DB).
- Decided: `insertDraft` / `insertReview` check the parent brief/draft belongs to the page (else `not found for page`), so a
  page cannot attach rows to another page's brief; `briefToRow` is exported from `briefs.ts` for `drafts.ts`; `listPlannableArticles` also requires `timeliness is not null`.
- Existing tests updated because they pin the migration list/columns/constraints/status `'s'`: `test/db/migrate.test.ts`,
  `test/db/migrate.edge.test.ts` (outside the Contract's `migrate.test.ts`, same reason).
- Ran: typecheck, lint, the vitest line of verify (+ `migrate.edge`), `agentq task tests affected --run`. Nothing left.
- developer 2026-12-12 (second run): code already staged, no product change. Denied, so I stopped: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-034 && agentq task status 2>&1 | grep -E "T-034" ; git diff --stat`. No verify line re-run; all left to the verifier.
- Check (from reading the diff, not run): `pipeline-repositories.edge.test.ts` (not in `touches`, not in the entry above) passes a UUID as a brief id; with bigint ids Postgres would reject it before the expected `not found` error, failing that case.
- Also denied, so the outcome block is unchecked: `agentq task outcome check --file logs/T-034-outcome.txt`.
- qa 2026-12-12: ran the five `test/db` files for this area (57/57 pass), typecheck and lint (exit 0), `agentq task tests affected --run` (exit 0, no output). No product bug; report in `reports/T-034.qa.json`.
- Decided: the one first-run failure was a test defect (UUID passed as a `bigint` brief id), so I fixed only that input (`'999999'`) and the title in `pipeline-repositories.edge.test.ts`; no bug filed. The edit is unstaged.
- Left: the verifier runs `verify:`.
