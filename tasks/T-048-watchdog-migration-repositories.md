---
id: T-048
title: Add migration 0004 for comment moderation and owner audit scores, with their page-scoped repositories
status: doing
deps: [T-034]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/db/watchdog-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T06:08:41.345Z
complexity: M
tier: standard
domains: []
touches:
  - "src/db/migrations/0004_watchdog.sql"
  - "src/db/schema.ts"
  - "src/db/repositories/comment-moderation.ts"
  - "src/db/repositories/audit-scores.ts"
  - "test/db/watchdog-repositories.test.ts"
  - "test/db/migrate.test.ts"
  - "test/db/migrate.edge.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-048 · Add migration 0004 for comment moderation and owner audit scores, with their page-scoped repositories

Area: watchdog
Depends on: T-034
File: `src/db/migrations/0004_watchdog.sql`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
Hidden comments must be logged with their text and classification so the owner can reverse mistakes, and a comment
must never be classified (paid) twice. The owner's 1-5 scores of sampled posts must be stored to compare with the
reviewer. Both are page-owned data and follow the page-isolation rule.

## Orchestration analysis
1. End goal: `0004_watchdog.sql` applies on top of `0003_pipeline`, `schema.ts` matches it, and two page-scoped
   repositories store and read moderation rows and audit scores.
2. Subtasks: (a) migration; (b) `schema.ts` (tables + `PAGE_OWNED_TABLES`); (c) `comment-moderation.ts`;
   (d) `audit-scores.ts`; (e) repository test; (f) `migrate.test.ts` only where it lists migrations/tables.
3. Dependencies between subtasks: (a)+(b) first; (c), (d) independent; (e), (f) last. Against other tasks: after
   T-034 (migration order; both edit `schema.ts` and `migrate.test.ts`).
4. What can run independently or in parallel: does not need T-047 (the repositories define their own unions from
   string literals matching the context pack), so it runs in parallel with T-047.
5. Expertise and tools: PostgreSQL DDL, Kysely, `selectForPage`, vitest with `withTestDb()`.
6. Validation: one repository test on the test DB (pages `alpha-news`, `beta-tech`; one post per page) proves:
   - migrating an empty schema applies `0001`..`0004`; a second run applies nothing.
   - `insertClassifications(alpha, [2 rows])` -> 2; the same comment ids again -> 0 new, first rows unchanged; the
     same comment id on beta creates beta's own row; `category: 'bogus'` is rejected by the check constraint.
   - `classifiedCommentIds(alpha, [ids incl. one unknown and one of beta's])` returns only alpha's known ids;
     an empty list makes no query.
   - `listPendingHides(alpha, 3)` returns `pending-hide` and `hide-failed` rows with `hide_attempts < 3`, oldest first;
     `recordHideResult(alpha, id, 'hidden')` sets `hidden_at` and increments attempts; `'hide-failed'` with an error
     stores `last_error`; a beta id with `alpha` throws.
   - `upsertAuditScore(alpha, { postId, score: 4, note })` -> `created: true`; again with 2 -> `created: false`, score 2;
     score 6 is rejected by the check constraint; `listAuditScores(alpha, since)` never returns beta's rows.
   The query-boundary guard still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/db/watchdog-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/db/migrations/0004_watchdog.sql`: exactly the context pack's "DB changes". No schema-qualified names, no change
  to existing tables.
- `src/db/schema.ts`: `CommentModerationTable`, `AuditScoresTable`, both added to `Database` and `PAGE_OWNED_TABLES`.
- `src/db/repositories/comment-moderation.ts`:
  - `export interface CommentModerationRow { id: string; pageId: PageId; postId: string | null; fbPostId: string; fbCommentId: string; message: string; category: 'spam-scam' | 'abusive' | 'normal'; sentiment: 'negative' | 'neutral' | 'positive'; action: 'none' | 'pending-hide' | 'hidden' | 'hide-failed'; hideAttempts: number; lastError: string | null; model: string; promptVersion: string; commentCreatedAt: Date; classifiedAt: Date; hiddenAt: Date | null }`
  - `insertClassifications(db, pageId, rows: Omit<CommentModerationRow, 'id' | 'pageId' | 'hideAttempts' | 'lastError' | 'classifiedAt' | 'hiddenAt'>[]): Promise<number>` (`on conflict (page_id, fb_comment_id) do nothing`; returns rows inserted)
  - `classifiedCommentIds(db, pageId, fbCommentIds: string[]): Promise<Set<string>>`
  - `listPendingHides(db, pageId, maxAttempts: number): Promise<CommentModerationRow[]>`
  - `recordHideResult(db, pageId, id: string, result: 'hidden' | 'hide-failed', error?: string): Promise<void>` (throws
    `Error('comment moderation <id> not found for page <pageId>')` when no row matched)
- `src/db/repositories/audit-scores.ts`:
  - `export interface AuditScoreRow { id: string; pageId: PageId; postId: string; score: number; note: string | null; createdAt: Date; updatedAt: Date }`
  - `upsertAuditScore(db, pageId, s: { postId: string; score: number; note: string | null }): Promise<{ row: AuditScoreRow; created: boolean }>`
    (`on conflict (post_id) do update`, only when the existing row has the same `page_id`)
  - `listAuditScores(db, pageId, since: Date): Promise<AuditScoreRow[]>`
- `test/db/migrate.test.ts`: change it only where it asserts the exact list of migrations or tables.
- Assumption (planner): no author id or name is stored for a comment. Why: the comment id and text are enough to
  reverse a hide, and storing the public's identities is not needed. Alternatives: store author id for repeat-spammer rules.
- Assumption (planner): one owner score per post (re-scoring overwrites). Why: calibration needs the owner's current
  view, not a history. Alternatives: keep every score.
- Assumption (planner): no `gate: migration` - `risk.migrationPaths` is empty (the owner's rule, as for T-004, T-021,
  T-034) and the migration only adds two new tables.

## Work
- [ ] Write `0004_watchdog.sql` and the `schema.ts` changes.
- [ ] Write the two repositories (reads built on `selectForPage`).
- [ ] Write `test/db/watchdog-repositories.test.ts` (`describe.skipIf(!hasTestDb())`); adjust `migrate.test.ts` only if needed.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/db/watchdog-repositories.test.ts test/db/migrate.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Edit `0001`..`0003` or the repositories of T-005 / T-015 / T-021 / T-034.
- Add a function that reads page-owned rows without `pageId`.
- Import from `src/watchdog/**`.

## Handoff log
- planner 2026-12-10: split from requirement 06. Migration number 0004 follows T-034's 0003; requirement 05 (not yet
  planned) takes the next free number. Assumptions: no author data stored; one owner score per post; no migration gate.
- developer 2026-12-12: stopped on a denied command (below); only this log changed, no code written, no verify run.
  Denied parts: `head -80`, `echo ---`, `printenv TEST_DATABASE_URL`, `sed 's#...'`. They were extra checks of mine; the rerun can do without them (use Read).
  Left: the whole Contract. Also `test/db/migrate.edge.test.ts` (~lines 393-421) pins the migration list and will need `0004_watchdog` (outside `touches`).
  Exact denied command:
  ```
  cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-048 && sed -n 280,440p test/db/migrate.edge.test.ts; sed -n 140,200p test/db/repositories.edge.test.ts; cat src/db/migrations/0001_init.sql src/db/repositories/reviews.ts; cat tsconfig.json; ls tasks | head -80; echo ---; printenv TEST_DATABASE_URL | sed 's#//[^@]*@#//***@#'
  ```
  Also denied, so the outcome block is unchecked: `agentq task outcome check --file /tmp/T-048-outcome.md`
- developer 2026-12-12 (rerun): Contract implemented; all 4 verify lines pass. Updated `test/db/migrate.edge.test.ts` (outside `touches`): it pins the migration list and schema that 0004 changes.
  Decided: both repositories reject another page's `postId`; `listAuditScores` filters on `updated_at` (re-scoring counts as new). Outcome check not retried.
- qa 2026-12-12: added `test/db/watchdog-repositories.edge.test.ts`; it, the 3 verify test files (44 tests), typecheck and lint pass. No bugs; `reports/T-048.qa.json` written.
  `agentq task tests affected --run` showed no error and printed nothing, so how many tests it ran is unconfirmed; left to the verifier.
  Stopped after a denied command (nothing else left): `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-048 && agentq task tests affected --run; echo "exit=$?"; git status --short`
