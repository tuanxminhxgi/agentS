---
id: T-005
title: Add page-scoped repositories for pages, page_state and events, plus a guard against cross-page queries
status: doing
deps: [T-004]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/db/repositories.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T01:22:54.957Z
complexity: M
tier: standard
domains: []
risk: medium
touches:
  - src/db/repositories/scope.ts
  - src/db/repositories/pages.ts
  - src/db/repositories/page-state.ts
  - src/db/repositories/events.ts
  - test/db/repositories.test.ts
  - test/db/query-boundary.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: foundation-db
workflow: null
---

# T-005 · Add page-scoped repositories for pages, page_state and events, plus a guard against cross-page queries

Area: foundation
Depends on: T-004
File: `src/db/repositories/scope.ts`
Requirement: `requirements/01-project-foundation.md`

## Goal
50 pages share one database. One page's articles, drafts or metrics must never leak into another page's
prompts or posts. This task makes `pageId` a required argument of every repository function and adds a test
that fails when query code appears outside the allowed modules. The pause flag and the audit log (`events`),
which the LLM gateway, the watchdog and the runner write to, get their repositories now.

## Orchestration analysis
1. End goal: typed repository functions for `pages`, `page_state` and `events`; a `selectForPage` helper that
   later repositories build on; and tests proving that two pages' rows never mix and that queries live only in the
   allowed modules.
2. Subtasks: (a) `scope.ts` (`selectForPage`); (b) `pages.ts`; (c) `page-state.ts`; (d) `events.ts`;
   (e) the repository test on a real DB; (f) the query-boundary guard test (a static scan of `src/`).
3. Dependencies between subtasks: (a) before (c) and (d); (e) after (a)-(d); (f) is independent.
4. What can run independently or in parallel: runs in parallel with T-006 (LLM core) and T-003. T-007 needs
   `appendEvent` from here.
5. Expertise and tools: Kysely query builder generics, PostgreSQL, vitest, Node `fs` for the static scan.
6. Validation: the repository test seeds pages `alpha-news` and `beta-tech` with page_state and events for each.
   `listEvents(db, alpha)` returns only alpha's events. `getPageState(db, beta)` is beta's. `selectForPage(db,
   'sources', alpha)` returns only alpha's sources. `setPaused`/`resumePage` write their reason and `updated_at`.
   `appendEvent` with `pageId: null` is stored and is not returned by `listEvents` for any page.
   `listGlobalEvents` returns it. The guard test fails on a temporary fixture string that contains
   `selectFrom(` in a path under `src/pipeline/`, and passes on the real tree.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/db/repositories.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/db/repositories/scope.ts`:
  `export function selectForPage<T extends PageOwnedTable>(db: Db, table: T, pageId: PageId)`. It returns a Kysely
  `SelectQueryBuilder` on `table` with `where('page_id', '=', pageId)` already applied; the caller adds
  `selectAll()`/columns. Internal casts are allowed inside this one function only.
- `src/db/repositories/pages.ts`:
  `upsertPage(db, page: { id: PageId; fbPageId: string | null; name: string; niche: string }): Promise<void>` (it also
  creates the `page_state` row with `paused = false` if it is missing);
  `getPage(db, pageId: PageId): Promise<PageRow | undefined>`; `listPages(db): Promise<PageRow[]>` (the root
  registry, the only cross-page read here).
- `src/db/repositories/page-state.ts`:
  `getPageState(db, pageId): Promise<{ paused: boolean; reason: string | null; updatedAt: Date }>` (throws for an
  unknown page); `setPaused(db, pageId, reason: string): Promise<void>` (`reason` must not be empty);
  `resumePage(db, pageId): Promise<void>`.
- `src/db/repositories/events.ts`:
  `export interface NewEvent { pageId: PageId | null; runId: RunId | null; type: string; stage: string | null; payload: Record<string, unknown> }`;
  `appendEvent(db, e: NewEvent): Promise<{ id: string }>`;
  `listEvents(db, pageId: PageId, opts?: { type?: string; since?: Date; limit?: number }): Promise<EventRow[]>`
  (the default limit is 100, newest first);
  `listGlobalEvents(db, opts?: same): Promise<EventRow[]>` (rows with `page_id is null` only).
- `test/db/query-boundary.test.ts`: it scans `src/**/*.ts` for `.selectFrom(`, `.insertInto(`, `.updateTable(`,
  `.deleteFrom(` and `sql\``. Hits are allowed only under `src/db/`, `src/analytics/` and `src/watchdog/`. The scan
  function is exported from the test file's local helper, so the test can also feed it a fixture.
- Assumption (planner): only `pages`, `page_state` and `events` get repositories now. Why: the other tables'
  access patterns belong to requirements 02-05, and guessing them now would be rewritten. Alternatives: CRUD for all
  ten tables now.

## Work
- [ ] Write `scope.ts`, `pages.ts`, `page-state.ts`, `events.ts`.
- [ ] Write `test/db/repositories.test.ts` with `withTestDb()` from `test/helpers/db.ts` (`describe.skipIf(!hasTestDb())`).
- [ ] Write `test/db/query-boundary.test.ts`.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/db/repositories.test.ts test/db/query-boundary.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/db/repositories.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Add a function that reads page-owned rows without a `pageId` argument, except in `src/analytics` / `src/watchdog`
  (later requirements).
- Change `0001_init.sql` or `schema.ts` (T-004). If a column is missing, write it in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 01. Assumption: repositories only for pages/page_state/events now;
  `selectForPage` is the base for the rest. A static guard test enforces the page-isolation constraint.
- developer 2026-12-11: stopped on a denied command (role rule). No code or tests written, no verify line run.
  Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-005 && cat src/db/schema.ts src/db/connection.ts src/core/ids.ts test/helpers/db.ts src/db/migrations/0001_init.sql tsconfig.json eslint.config.* package.json vitest.config.*; ls -R src; env | cut -d= -f1 | grep -i database`
  My mistake, not a task blocker: read files with Read/Glob and skip the `env` check. Left: all of the Work list.
  Also denied, not retried: `agentq task outcome check --file /home/martin/Desktop/project/agentS/.claude/worktrees/T-005/logs/T-005-outcome.md`
- developer 2026-12-11: fixed the red verify (nothing was implemented): added the four repositories and two tests; all four verify lines pass, 17 tests, none skipped.
  Decided: `setPaused`/`resumePage` throw for an unknown page (a pause must not silently do nothing), and `since` is inclusive. Nothing left; outcome check not run (denied earlier).
  Denied: `rm logs/T-005-outcome.md`. That untracked scratch file of mine holds the old "failed" block; delete it, do not commit it.
- qa 2026-12-11: added `test/db/repositories.edge.test.ts`; 34 tests (3 files), typecheck, lint and affected tests pass. No bugs; report in `reports/T-005.qa.json`. All verify lines were run.
  Note for later repositories (read from the code, not run): `selectForPage` filters an unqualified `page_id`, as the contract says, so a join with another page-owned table would probably fail as ambiguous.
  `logs/T-005-outcome.md` is staged in the diff and still says "failed"; remove it before commit (QA did not touch it).
