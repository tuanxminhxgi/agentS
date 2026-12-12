---
id: T-053
title: Add owner audit - a deterministic ~5% sample of yesterday's posts, owner scores and the reviewer calibration report
status: doing
deps: [T-047, T-048]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/watchdog/audit.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w4
updated: 2026-12-12T06:16:22.294Z
complexity: M
tier: standard
domains: []
touches:
  - src/watchdog/audit.ts
  - test/watchdog/audit.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-053 · Add owner audit - a deterministic ~5% sample of yesterday's posts, owner scores and the reviewer calibration report

Area: watchdog
Depends on: T-047, T-048
File: `src/watchdog/audit.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
The reviewer model decides what gets published. To know whether its scores still mean what the owner means, the
owner scores a small random sample each day and a report compares the two. The worst case to catch is a reviewer
that passes posts the owner finds bad.

## Orchestration analysis
1. End goal: `pickAuditSample` chooses the same posts for the same day every time; `recordAuditScore` stores a 1-5
   score for a post by its local id; `buildCalibrationReport` + `renderCalibration` compare owner and reviewer scores.
2. Subtasks: (a) candidate posts of a day + seeded selection; (b) `recordAuditScore` (post lookup, validation);
   (c) report data (pairs, statistics, lenient list); (d) markdown section; (e) test.
3. Dependencies between subtasks: (a), (b), (c) independent; (d) after (c); (e) last.
4. What can run independently or in parallel: parallel with T-049..T-052. T-054 uses all of it.
5. Expertise and tools: Kysely joins (`posts` -> `drafts` -> `reviews`), seeded PRNG (`node:crypto` sha256 of the
   date as seed), Spearman rank correlation, vitest with `withTestDb()`.
6. Validation: an audit test on the test DB (pages `alpha-news`, `beta-tech`; posts with drafts and passing reviews on days D and D-1) proves:
   - sample: 40 posts on day D (both pages, `published` or `scheduled` with `scheduled_at` in D in `app.timezone`)
     -> 2 posts (`round(40 * 0.05)`); 5 posts -> 1 (at least one when any exist); 0 -> empty; the same call twice ->
     the same ids in the same order; another date -> an independent draw; posts without `draft_id`, `deleted` posts
     and posts already scored are never sampled. Each item has post id, page, permalink, scheduled time and the
     reviewer score of the draft's latest passing review.
   - `recordAuditScore(db, postId, 4, 'ok')` stores it on the post's own page; score `0`, `6`, `3.5` -> `RangeError`;
     an unknown post id -> `NotFoundError`; scoring again overwrites.
   - calibration over seeded pairs (owner 1..5, reviewer 0..10): `n`, mean absolute difference with the owner score
     scaled to 0..10 as `(s - 1) * 2.5`, Spearman correlation (null when n < 3), per-page counts, and the `lenient`
     list = owner <= 2 while the reviewer score >= `pipeline.review.threshold`; pairs older than `calibrationDays`
     are excluded.
   - `renderCalibration` gives a markdown section headed `## Reviewer calibration`, with `n`, the two statistics,
     and at most 10 lenient posts (`post <id> (<page>): owner <s>/5, reviewer <r>/10`); with n = 0 it says
     `No owner scores yet.`
   - `test/db/query-boundary.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/watchdog/audit.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/watchdog/audit.ts`:
  - `export interface AuditSampleItem { postId: string; pageId: PageId; permalink: string | null; scheduledAt: Date; reviewerScore: number | null }`
  - `export async function pickAuditSample(db: Db, date: string /* YYYY-MM-DD */, opts: { timezone: string; share: number }): Promise<AuditSampleItem[]>`
  - `export class NotFoundError extends Error {}`
  - `export async function recordAuditScore(db: Db, postId: string, score: number, note: string | null): Promise<{ pageId: PageId; created: boolean }>`
    (finds the post's page with one cross-page lookup, then writes through `upsertAuditScore`)
  - `export interface CalibrationReport { since: Date; n: number; meanAbsDiff: number | null; spearman: number | null; byPage: Record<string, number>; lenient: { postId: string; pageId: PageId; owner: number; reviewer: number }[] }`
  - `export async function buildCalibrationReport(db: Db, opts: { now: Date; days: number; threshold: number }): Promise<CalibrationReport>`
  - `export function renderCalibration(r: CalibrationReport): string`
- Assumption (planner): the sample is drawn from posts scheduled for the covered day (Meta publishes them at that
  time), seeded by the date. Why: a re-built digest must show the same sample, and the owner scores what readers
  saw that day. Alternatives: a fresh random draw each build.
- Assumption (planner): the owner's 1-5 is mapped to 0-10 as `(s - 1) * 2.5` for the difference, and the rank
  correlation ignores scale. Why: the two scales differ; rank agreement is what calibration needs. Alternatives:
  ask the owner for 0-10 scores.
- Assumption (planner): `<postId>` in `audit:score` is the local `posts.id` printed in the digest. Why: it is short
  and unique across pages. Alternatives: the Graph post id.

## Work
- [ ] Write `audit.ts`.
- [ ] Write `test/watchdog/audit.test.ts` (`describe.skipIf(!hasTestDb())` for DB cases; the render and statistics
      parts are pure).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/watchdog/audit.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write the digest file (T-054) or a CLI command (T-055).
- Change the T-048 repositories or `src/db/schema.ts`.

## Handoff log
- planner 2026-12-10: split from requirement 06. Assumptions: date-seeded sample from posts scheduled that day;
  owner score scaled `(s - 1) * 2.5` + Spearman; `audit:score` takes the local post id.
- developer 2026-12-12: stopped on a denied command, as the permission rule requires; no source or test written, no verify run.
  Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-053 && cat package.json; cat .env.example 2>/dev/null; printenv TEST_DATABASE_URL | wc -c; cat .claude/agent-queue.config.json`
  It was only exploration (I did not learn whether `TEST_DATABASE_URL` is set). Left: all of `audit.ts` and its test.
  Also denied: `agentq task outcome check --file /tmp/T-053-developer-outcome.md` (the final outcome block is unchecked).
  For the next run: `upsertAuditScore` is in `src/db/repositories/audit-scores.ts`; `zonedTimeToUtc` (`src/ingest/dates.ts`) gives the day bounds.
- developer 2026-12-12 (rerun): fixed the red verify by writing `audit.ts` + `audit.test.ts`; typecheck, lint, 30/30 tests green, `tests affected --run` printed nothing.
  For T-054: scored posts leave the candidates, so a digest rebuilt after scoring can show a replacement post; `share: 0` samples nothing; calibration age is the score's `updated_at`.
- qa 2026-12-12: added `test/watchdog/audit-qa.test.ts` (7 edge cases); 37/37 (with `audit.test.ts`, query-boundary), typecheck and lint pass; `tests affected --run` printed nothing. No bugs filed; report in `reports/T-053.qa.json`.
  Decided not a bug: scored posts are excluded before sizing (as the validation list says), so a rebuild after scoring can draw a replacement, against the "same sample" assumption - T-054 should decide.
  Denied, so stopped: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-053 && npx prettier --check src/watchdog/audit.ts test/watchdog/audit.test.ts test/watchdog/audit-qa.test.ts`
  Left: formatting unchecked (one `toEqual` line in the threshold test of `audit-qa.test.ts` may be over the print width).
