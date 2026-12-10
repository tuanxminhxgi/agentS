---
id: Q-006
title: Fix the deps of the todo tasks T-028 and T-030 (ingestion) and delete two superseded stubs - the planner may not do either
status: closed
blocks: [T-028, T-030]
updated: 2026-12-10T16:30:41.670Z
---

## Question
While the planner was splitting requirement 03, the harness created `T-024` (an unrelated incident fix about the
developer allow-list) and renumbered the colliding ingestion tasks. It rewrote their `id:` and headings, but not
the ids they mention. A later `planner sync` renumbered the planner's two superseded stubs (T-031, T-032) and
rewrote T-030's deps to point at them. T-028, T-029 and T-030 are now `todo`. Planners may not edit `todo` tasks
or delete files, so three things are left for a human:

1. **`tasks/T-028-ingest-page-orchestration.md` (todo) has wrong `deps:`**:
   `[T-021, T-022, T-023, T-024, T-025, T-026]`. These were written under the old numbering, when T-024 was extraction
   and T-025 was dedupe. They should be:
   `deps: [T-021, T-022, T-023, T-025, T-026, T-027]`
   As written, it waits for the unrelated T-024, and it does NOT wait for the dedupe task T-027. It could start
   before `src/ingest/dedupe.ts` exists, and its verify would fail. Fix the "Depends on:" line in the body too.
2. **`tasks/T-030-ingest-docs-integration.md` (todo) has wrong `deps:`**. Sync replaced T-027 (dedupe) with T-031 and
   T-029 (CLI) with T-032. T-031 and T-032 are the empty stubs, so as written T-030 can never start. It should be:
   `deps: [T-011, T-020, T-021, T-022, T-023, T-025, T-026, T-027, T-028, T-029]`
   Fix its "Depends on:" line too.
3. **Delete the two superseded stubs**: `tasks/T-028-ingest-cli-commands.md` (id T-031) and
   `tasks/T-032-ingest-docs-integration.md` (id T-032). They are leftover first drafts with empty verify. The real tasks
   are `T-029-ingest-cli-commands.md` and `T-030-ingest-docs-integration.md`. Fix the deps of T-030 first (item 2),
   then delete them.

Old ids also appear in the body text of the todo tasks T-021 ("T-027 needs it" means T-028), T-027 and T-028.
These are cosmetic. The context pack `tasks/_context/news-ingestion.md` has a "Task id map" with the new numbering.

## Options
- A: The owner makes the two `deps:` edits above and deletes the two stub files.
- B: The owner sets T-028 and T-030 back to `draft` (the planner then fixes their deps and bodies on its next pass)
  and deletes the two stub files.

## Recommendation
A: two front-matter lines and two deletions, and it takes effect right away. Until it is done, this question keeps
T-028 and T-030 from starting. That matters most for T-028: if T-024 finished first, T-028 could start without
the dedupe code.

## Answer
B
