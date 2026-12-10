---
id: T-054
title: Add the daily digest - per-page counts, paused pages, best and worst posts, hidden comments, token cost, audit sample and calibration
status: todo
deps: [T-044, T-048, T-053]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/watchdog/digest.test.ts test/db/query-boundary.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T16:58:43.697Z
complexity: L
tier: standard
domains: []
touches:
  - src/watchdog/digest.ts
  - test/watchdog/digest.test.ts
  - test/fixtures/watchdog/digest/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-054 · Add the daily digest - per-page counts, paused pages, best and worst posts, hidden comments, token cost, audit sample and calibration

Area: watchdog
Depends on: T-044, T-048, T-053
File: `src/watchdog/digest.ts`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
The owner approves nothing per post; the digest is how they stay in control. It must say in a few minutes what was
posted, what was stopped and why, what it cost, and which posts to score - for 50 pages - without the owner opening
the database.

## Orchestration analysis
1. End goal: `buildDigest` gathers one day's data, `renderDigest` turns it into a short markdown file, `writeDigest`
   stores it at `<outputDir>/<date>.md`.
2. Subtasks: (a) day window in `app.timezone`; (b) per-page counts from `pipeline.slot` events and `posts`;
   (c) paused pages + the day's `watchdog.trip` events; (d) best/worst posts from `post_metrics`; (e) hidden
   comments; (f) `llm.usage` totals + cost; (g) audit sample + calibration (T-053); (h) render + escape; (i) write;
   (j) fixtures + tests.
3. Dependencies between subtasks: (a) before (b)-(g); (b)-(g) independent; (h) after them; (i) last; (j) after all.
4. What can run independently or in parallel: parallel with T-049..T-052.
5. Expertise and tools: Kysely aggregates over `events` jsonb, the `pipeline.slot` payload (`src/pipeline/provenance.ts`),
   the `llm.usage` payload (context pack), markdown, T-053 functions, vitest with `withTestDb()` and a temp dir.
6. Validation (test DB; 3 seeded pages for one day D plus data on D-1 and D+1 that must not appear; fixed
   `generatedAt`; prices configured for one model only):
   - the table has one row per page with activity: scheduled / published / dropped / awaiting-approval / failed counts
     match the seeds; pages with all zeros and no pause are collapsed into one `N quiet pages` line.
   - paused pages list key, reason and since; the day's trips list breaker and reason.
   - best/worst: top and bottom `bestWorstCount` posts by the configured reach metric among metrics collected on D,
     with page, local post id, value and permalink; no metrics -> `No metrics collected yet.`
   - hidden comments: count per page, then at most `hiddenCommentsListed` items with comment id, post id, category
     and an excerpt; a seeded comment text `| <img src=x> [link](http://x) \`code\`` plus a newline renders with no
     raw `<`, `|`, `[`, backtick or newline inside the item, cut to 80 characters.
   - tokens: input / output / cache tokens per role and model for D; cost for the priced model = the price table
     applied per million tokens (exact number in the test); `n/a` for the unpriced one; total shows `n/a` if any part
     is unpriced plus the priced subtotal.
   - audit sample lines include `npm run cli -- audit:score <postId> <1-5>`; the calibration section is T-053's.
   - section order: Summary, Paused pages and trips, Pages, Best and worst posts, Hidden comments, Tokens and cost,
     Posts to score, Reviewer calibration.
   - **readability**: for a seeded 50-page day (2 posts per page, 5 trips, 30 hidden comments) the file has at most
     1,500 words and 200 lines.
   - `writeDigest` writes `<dir>/<D>.md`, creates the folder, overwrites on re-run; building twice gives byte-identical output.
   - the default date is yesterday in `app.timezone` relative to `now`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/watchdog/digest.test.ts test/db/query-boundary.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/watchdog/digest.ts`:
  - `export interface DigestData { date: string; generatedAt: Date; pages: { pageId: PageId; scheduled: number; published: number; dropped: number; awaitingApproval: number; failed: number; paused: { reason: string; since: Date } | null }[]; trips: { pageId: PageId | null; breaker: string; reason: string; at: Date }[]; bestWorst: { best: PostMetricItem[]; worst: PostMetricItem[] }; hidden: { byPage: Record<string, number>; items: { pageId: PageId; commentId: string; fbPostId: string; category: string; excerpt: string }[] }; tokens: { rows: { role: string; model: string; inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; costUsd: number | null }[]; pricedTotalUsd: number; hasUnpriced: boolean }; sample: AuditSampleItem[]; calibration: CalibrationReport }`
  - `export async function buildDigest(db: Db, opts: { app: AppConfig; profiles: LoadedConfig['pages']; now: Date; date?: string; generatedAt?: Date }): Promise<DigestData>`
  - `export function renderDigest(d: DigestData): string`
  - `export async function writeDigest(dir: string, date: string, markdown: string): Promise<string>` (returns the path)
  - `export function escapeInline(text: string, max: number): string`
- Day window: 00:00-24:00 of `date` in `app.timezone`. Counts: scheduled / dropped / awaiting-approval from the
  day's `pipeline.slot` outcomes; published / failed from `posts` whose `scheduled_at` is in the day.
- Assumption (planner): `--date` names the day covered; the default is yesterday and the file is named after the
  covered day. Why: the digest is read in the morning about the day before, and the name then matches the content.
  Alternatives: name the file after the build day.
- Assumption (planner): best/worst uses metrics **collected** on the covered day. Why: +24h metrics of a post appear
  a day after it is published, so the posts of the covered day itself usually have none yet. Alternatives: posts
  published on the covered day (often empty).

## Work
- [ ] Write `digest.ts`.
- [ ] Write seed helpers under `test/fixtures/watchdog/digest/` and `test/watchdog/digest.test.ts`
      (`describe.skipIf(!hasTestDb())` for DB cases; `renderDigest` / `escapeInline` are pure).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/watchdog/digest.test.ts test/db/query-boundary.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Send the digest anywhere (push/email/chat is out of scope; see Q-009).
- Include captions, article text, tokens or keys; comment text only as escaped excerpts in the hidden-comments list.
- Change T-053's functions or the T-048 repositories.

## Handoff log
- planner 2026-12-10: split from requirement 06; carries the "digest content for a seeded day" acceptance test and a
  length bound as the automated proxy for "readable in under 5 minutes" (the manual read is on T-056). Assumptions:
  file named after the covered day; best/worst from metrics collected that day.
