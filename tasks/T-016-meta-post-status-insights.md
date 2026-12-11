---
id: T-016
title: Add post status and permalink reading, and post and page insights with configurable metric names
status: doing
deps: [T-015]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/meta/status.test.ts test/meta/insights.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T11:08:45.097Z
complexity: M
tier: standard
prefer-agent: null
domains: []
touches:
  - src/meta/status.ts
  - src/meta/insights.ts
  - test/meta/status.test.ts
  - test/meta/insights.test.ts
  - test/fixtures/meta/status/**
  - test/fixtures/meta/insights/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-016 · Add post status and permalink reading, and post and page insights with configurable metric names

Area: meta-graph
Depends on: T-015
File: `src/meta/insights.ts`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
After scheduling, the system must learn whether Facebook actually published each post (and its permalink), and
the analytics loop (requirement 05) needs post and page numbers. Metric names change between Graph API versions,
so a rejected name must be reported, not crash a 50-page collection run.

## Orchestration analysis
1. End goal: `getPostStatus()` classifies a post as scheduled / published / failed / deleted with its permalink,
   `refreshPostStatus()` writes that to the local `posts` row, and `getPostInsights()` / `getPageInsights()` return
   the configured metrics, listing any metric Meta rejects under `unsupported`.
2. Subtasks: (a) `status.ts`; (b) `insights.ts` (post + page, the per-metric fallback); (c) fixtures; (d) tests.
3. Dependencies between subtasks: (a) and (b) are independent; (c) before (d).
4. What can run independently or in parallel: (a) and (b) inside the task; the task runs in parallel with T-014
   and T-017. It follows T-015 only for `updatePostRemoteStatus` and `PostStore`.
5. Expertise and tools: Graph post fields and insights responses (context pack), T-013 `GraphClient` +
   `PageTokenProvider`, vitest with `graphFake` and an injected `now`.
6. Validation: two unit tests on the graph fake with an injected `now`; the local-row update also on the test DB.
   - status test: `is_published: true` -> `published` with `permalink_url` and `publishedAt` = `created_time`;
     not published with `scheduled_publish_time` in the future -> `scheduled`; not published and the time passed
     less than `publishGraceMinutes` ago -> still `scheduled`; passed longer ago -> `failed`; a 100/33 error ->
     `deleted` (no throw); a 190 -> throws `MetaAuthError`. The page id for the token is the part of the post id
     before `_`; an id without `_` throws `MetaInvalidRequestError` before any call. `refreshPostStatus` with
     `memoryPostStore` (and with the DB adapter when the test DB is set) updates status + permalink and returns
     `updated: false` when no local row exists.
   - insights test: post insights with numbers and an object value (`post_reactions_by_type_total`) are returned
     by name; the request's `metric` parameter is the configured list joined by commas; a code-100 rejection of the
     combined call falls back to one call per metric, returns the valid ones and lists the rejected ones in
     `unsupported`; a non-metric error (190, 613 after retries) still throws. Page insights pass `period=day`,
     `since`/`until` as unix seconds and return `{ endTime, value }` series per metric.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/meta/status.test.ts test/meta/insights.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/meta/status.ts`:
  - `export interface RemotePostStatus { fbPostId: string; status: 'scheduled' | 'published' | 'failed' | 'deleted'; scheduledAt: Date | null; publishedAt: Date | null; permalink: string | null }`
  - `export function pageIdOfPost(fbPostId: string): string` (throws `MetaInvalidRequestError` when malformed)
  - `export async function getPostStatus(deps: { graph: GraphClient; tokens: PageTokenProvider; config: MetaConfig; now?: () => Date }, fbPostId: string): Promise<RemotePostStatus>`
  - `export async function refreshPostStatus(deps: same & { store: Pick<PostStore, 'updateRemoteStatus'> }, pageId: PageId, fbPostId: string): Promise<RemotePostStatus & { updated: boolean }>`
    (`PostStore.updateRemoteStatus` comes from T-015 and wraps `updatePostRemoteStatus`)
- `src/meta/insights.ts`:
  - `export type MetricValue = number | Record<string, number>`
  - `export interface PostInsights { fbPostId: string; metrics: Record<string, MetricValue>; unsupported: string[]; fetchedAt: Date }`
  - `export interface PageInsights { fbPageId: string; series: Record<string, { endTime: Date; value: MetricValue }[]>; unsupported: string[] }`
  - `export async function getPostInsights(deps, fbPostId: string, metrics?: string[] /* default config.insights.postMetrics */): Promise<PostInsights>`
  - `export async function getPageInsights(deps, fbPageId: string, range: { since: Date; until: Date }, metrics?: string[]): Promise<PageInsights>`
- `export interface MetaReader` is assembled by T-018 from these functions plus T-017's `listComments`; do not
  define the facade here.
- Assumption (planner): "failed" means not published `publishGraceMinutes` after the scheduled time. Why: the Graph
  API has no explicit failed flag for scheduled posts; a post still unpublished after its slot did not go out.
  Alternatives: treat only an error response as failed.

## Work
- [ ] Write `status.ts` and `insights.ts`.
- [ ] Write fixtures under `test/fixtures/meta/status/` and `test/fixtures/meta/insights/` (fake ids only).
- [ ] Write the two tests per the analysis.
- [ ] Run `npm run typecheck`, `npm run lint` and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/meta/status.test.ts test/meta/insights.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write insights into `post_metrics` (requirement 05) or query the DB directly.
- Edit `src/meta/publish.ts`, `src/db/repositories/posts.ts` (T-015), `src/meta/index.ts` or the CLI registry (T-018).

## Handoff log
- planner 2026-12-10: split from requirement 02. Assumption: "failed" = still unpublished after the grace period.
  Rejected metric names are reported in `unsupported` so a Graph version bump does not stop collection.
- developer 2026-12-11: added `src/meta/status.ts`, `src/meta/insights.ts`, fixtures and both tests. typecheck, lint and the
  vitest line pass (27 tests); `agentq task tests affected --run` printed nothing. Decided: unpublished with no slot = `failed`;
  a reply without `is_published` or an invalid range date throws instead of recording `failed` / all-unsupported.
  Limits to check on a real page: Meta's 100/33 also covers "no permission" (would read as `deleted`, permalink cleared);
  any other code 100 (e.g. a range too wide) lists every metric in `unsupported`. Left: T-018 assembles `MetaReader`.
  Denied command: `mktemp` (only to hold the final message), so `agentq task outcome check` was not run; stopped there.
- qa 2026-12-11: added `test/meta/status-insights.edge.test.ts`; 44 tests (incl. DB), typecheck and lint pass, `tests affected --run`
  printed nothing; no bugs filed (`reports/T-016.qa.json`). Left to the verifier: the `verify:` lines as written.
  Follow-up outside this task (read in code, not tested): `publish.ts` returns `reused` with status `scheduled` for a row that has
  a `fbPostId` and a slot but is now `failed`/`deleted`, which `refreshPostStatus` can set; decide in T-018 or a new task.
