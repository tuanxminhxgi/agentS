# Context pack: watchdog

Tasks: T-047 (seam: `watchdog` config block, shared types, `.gitignore`), T-048 (migration 0004 + comment-moderation
and audit-score repositories), T-049 (breaker evaluation + trip action), T-050 (signal collection from the DB),
T-051 (comment moderation), T-052 (`runWatchdog` orchestration), T-053 (audit sample + owner scores + calibration),
T-054 (daily digest), T-055 (CLI: `watchdog:run`, `digest:build`, `page:pause`, `page:resume`, `audit:score`),
T-056 (docs + full check). Requirement: `requirements/06-watchdog-digest.md`.

## Project conventions (fixed by requirements 01-04 - do not re-decide)

- Node.js >= 22, npm only, ESM, TypeScript `strict` + `noUncheckedIndexedAccess`, `NodeNext` imports with `.js`
  suffix, no build step (`tsx`). Tests: vitest, `test/**/*.test.ts` mirroring `src/`, fixtures under
  `test/fixtures/watchdog/<area>/`. **No test touches the network, a real model or a real Meta call.**
- `npm run check` = typecheck + lint + test. ESLint: `@anthropic-ai/sdk` only in `src/llm/**`; `pg` only in
  `src/db/**`, `test/helpers/**`. No new npm dependency in this requirement.
- **Query boundary** (`test/db/query-boundary.test.ts`): `.selectFrom(` `.insertInto(` `.updateTable(` `.deleteFrom(`
  `` sql` `` are allowed under `src/db/`, `src/analytics/`, **`src/watchdog/`**. The watchdog is one of the two
  modules allowed to read across pages (admin/report queries). Writes to page-owned tables still go through
  repositories in `src/db/repositories/` (page-scoped, `pageId` required).
- Ids: `src/core/ids.ts` `PageId`, `RunId`, `asPageId`, `newRunId`. bigint ids come back from the DB as `string`.
- Logger: `withContext(logger, { pageId, runId, stage })`. Config: `loadConfig(dir)` ->
  `{ app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }`; `app.timezone` default `Asia/Ho_Chi_Minh`.
  zod v4: nested object defaults use `.prefault({})` (`.default({})` skips inner defaults). Strict objects.
- DB: `Db`, `createDb`; `test/helpers/db.ts` `hasTestDb()` / `withTestDb()`; DB test files use
  `describe.skipIf(!hasTestDb())`. Migrations: plain SQL `src/db/migrations/NNNN_<name>.sql`, never schema-qualified.
  Existing: `0001_init`, `0002_ingest` (T-021), `0003_pipeline` (T-034). This requirement adds `0004_watchdog`.
- Repositories already there: `pages.ts` (`listPages`, `getPage`, `upsertPage`), `page-state.ts`
  (`getPageState(db, pageId) -> { paused, reason, updatedAt }`, `setPaused(db, pageId, reason)` (non-empty reason),
  `resumePage(db, pageId)`), `events.ts` (`appendEvent(db, { pageId, runId, type, stage, payload })`,
  `listEvents(db, pageId, { type?, since?, limit? })`, `listGlobalEvents(db, opts)` - default limit 100, newest
  first), `posts.ts` (T-015), `briefs.ts` / `drafts.ts` / `reviews.ts` (T-034), `scope.ts` (`selectForPage`).
- CLI style (T-018/T-029/T-045): `create<Area>Commands(deps?)` with injectable `openDb`, `llm`, `now`;
  `--config-dir`, `--json`; exit codes 0 ok / 1 runtime / 2 bad arguments; DB destroyed at the end; registry
  `src/cli/commands/index.ts` (registry chain T-009 -> T-018 -> T-029 -> T-045 -> T-055).

## Tables this requirement reads (columns that matter)

- `posts`: `id`, `page_id`, `draft_id` (null for `meta:post-test` posts), `fb_post_id`, `scheduled_at`,
  `status` (`pending | scheduled | published | failed | deleted`; `failed` = still unpublished after
  `meta.status.publishGraceMinutes`, set by T-016's `refreshPostStatus`), `permalink`, `created_at`, `updated_at`.
- `post_metrics`: `post_id`, `page_id`, `window text`, `metrics jsonb`, `collected_at`; unique `(post_id, window)`.
  Requirement 05 (not planned yet) fills it. **Assumption (planner, all tasks):** `metrics` is T-016's
  `PostInsights.metrics` object (metric name -> number or `{k: number}`) and the +24h row has `window = '24h'`.
  The reach metric name and window come from config (`watchdog.breakers.reach.metric` / `.metricsWindow`). Until
  requirement 05 writes rows, the reach breaker reports `insufficient-data` and the digest's best/worst is empty.
- `reviews`: `draft_id`, `score numeric(4,2)` (0..10), `passed boolean`, `issues`, `created_at`.
  `drafts`: `id`, `brief_id`, `status` (`pending-review | guard-failed | rejected | accepted`), `created_at`.
- `events`: `pipeline.slot` (T-044, one per final slot outcome; built by `slotProvenance` in
  `src/pipeline/provenance.ts` - read that file for the exact field names of the outcome/decision and the
  publish-error `kind` (`auth | permission | restricted | rate-limit | transient | publish-in-progress | ...`, from
  `ScheduleResult` of T-043)); `llm.usage` (T-007/T-010: payload `{ role, model, outcome, stopReason, inputTokens,
  outputTokens, cacheCreationInputTokens, cacheReadInputTokens, batchId?, customId? }`).
- `page_state`: `paused`, `reason`, `updated_at`.

## `watchdog` config block (T-047; `app-schema.ts` + `config/app.yaml`; strict, `.prefault({})` everywhere)

| key | default | bounds / notes |
|---|---|---|
| `breakers.reach.metric` | `post_media_view` | non-empty string |
| `breakers.reach.metricsWindow` | `24h` | non-empty string (the `post_metrics.window` value) |
| `breakers.reach.recentHours` | 72 | 12..336, posts whose `scheduled_at` is in this window form "recent" |
| `breakers.reach.baselineDays` | 28 | 7..180, older posts before the recent window form the baseline |
| `breakers.reach.minRecentPosts` | 3 | 1..50 |
| `breakers.reach.minBaselinePosts` | 10 | 3..500 |
| `breakers.reach.dropRatio` | 0.3 | 0.01..0.99; trip when median(recent) < median(baseline) * dropRatio |
| `breakers.graph.windowHours` | 24 | 1..168 |
| `breakers.graph.tripKinds` | `[auth, permission, restricted]` | Meta error kinds that trip at the first occurrence |
| `breakers.negativeComments.windowHours` | 24 | 1..168 |
| `breakers.negativeComments.baselineDays` | 14 | 1..90 |
| `breakers.negativeComments.minComments` | 20 | 1..10000 (recent classified comments needed) |
| `breakers.negativeComments.minShare` | 0.5 | 0..1 |
| `breakers.negativeComments.factor` | 3 | 1..20; trip when share >= max(minShare, baselineShare * factor) |
| `breakers.scheduling.windowHours` | 24 | 1..168 |
| `breakers.scheduling.maxFailures` | 3 | 1..100; trip when failures >= maxFailures |
| `global.windowHours` | 24 | 1..168 |
| `global.baselineDays` | 14 | 1..90 |
| `global.reviewRejection` / `global.guardFailure` | `{ factor: 2, minDelta: 0.2, minSamples: 20, maxRateWithoutBaseline: 0.7 }` | factor 1..20, minDelta 0..1, minSamples 1..10000, maxRate 0..1 |
| `moderation.enabled` | true | |
| `moderation.lookbackDays` | 3 | 1..30, posts published this recently are checked |
| `moderation.batchSize` | 50 | 1..200 comments per LLM call |
| `moderation.maxCommentsPerPage` | 500 | 1..5000 per run |
| `moderation.maxHideAttempts` | 3 | 1..10 |
| `digest.outputDir` | `reports/digest` | relative to the repo root; git-ignored (comment text inside) |
| `digest.auditSampleShare` | 0.05 | 0..1 |
| `digest.bestWorstCount` | 3 | 0..20 |
| `digest.hiddenCommentsListed` | 20 | 0..200 |
| `digest.calibrationDays` | 30 | 1..365 |
| `digest.prices` | `{}` | model id -> `{ inputPerMTok, outputPerMTok, cacheWritePerMTok, cacheReadPerMTok }` (USD, >= 0) |

Global rate rule (both rates): with `baseline.total >= minSamples`, trip when `recent.total >= minSamples` and
`rate(recent) >= max(rate(baseline) * factor, rate(baseline) + minDelta)`; with a smaller baseline, trip when
`recent.total >= minSamples` and `rate(recent) >= maxRateWithoutBaseline`. `rate = failed / total`.

## Shared types - `src/watchdog/types.ts` (T-047 writes it; later tasks import, never redefine)

```ts
export const PAGE_BREAKERS = ['reach-drop', 'graph-access', 'negative-comments', 'scheduling-failures'] as const;
export const GLOBAL_BREAKERS = ['review-rejection-rate', 'guard-failure-rate', 'meta-auth'] as const;
export type PageBreakerId = (typeof PAGE_BREAKERS)[number];
export type GlobalBreakerId = (typeof GLOBAL_BREAKERS)[number];
export type BreakerId = PageBreakerId | GlobalBreakerId;
export interface Trip { breaker: BreakerId; reason: string; observed: number; threshold: number; details: Record<string, unknown> }
export interface BreakerCheck { breaker: BreakerId; status: 'ok' | 'tripped' | 'insufficient-data'; note: string; trip?: Trip }
export type ManagedStatus = 'ok' | 'missing' | 'cannot-publish' | 'unknown';
export interface RateSample { failed: number; total: number }
export interface PageSignals {
  pageId: PageId; now: Date; recentSince: Date;            // recentSince = max(now - window, last resume)
  reach: { recent: number[]; baseline: number[] };
  graph: { accessErrors: { kind: string; at: Date }[]; managed: ManagedStatus };
  comments: { recent: RateSample; baseline: RateSample };   // failed = negative sentiment or abusive
  scheduling: { failures: { source: 'publish-error' | 'post-failed'; at: Date; kind: string | null }[] };
}
export interface GlobalSignals { now: Date; recentSince: Date; reviews: { recent: RateSample; baseline: RateSample }; guards: { recent: RateSample; baseline: RateSample } }
export const COMMENT_CATEGORIES = ['spam-scam', 'abusive', 'normal'] as const;
export const COMMENT_SENTIMENTS = ['negative', 'neutral', 'positive'] as const;
export const MODERATION_ACTIONS = ['none', 'pending-hide', 'hidden', 'hide-failed'] as const;
export type CommentCategory = (typeof COMMENT_CATEGORIES)[number];
export type CommentSentiment = (typeof COMMENT_SENTIMENTS)[number];
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];
export interface ModerationSummary { pageId: PageId; postsChecked: number; commentsClassified: number; hidden: number; hideFailed: number; skipped: number }
export interface PageWatchReport { pageId: PageId; checks: BreakerCheck[]; newlyPaused: boolean; alreadyPaused: boolean; moderation: ModerationSummary | null; error?: string }
export interface WatchdogReport { runId: RunId; startedAt: Date; dryRun: boolean; pages: PageWatchReport[]; global: { checks: BreakerCheck[]; pausedPages: PageId[] } }
export const GLOBAL_REASON_PREFIX = 'global:';
export const WATCHDOG_EVENTS = { trip: 'watchdog.trip', run: 'watchdog.run', commentHidden: 'watchdog.comment-hidden', globalResume: 'watchdog.global-resume', pagePaused: 'page.paused', pageResumed: 'page.resumed' } as const;
```

## DB changes (T-048, `src/db/migrations/0004_watchdog.sql`; no gate - `risk.migrationPaths` is empty)

- `comment_moderation`: `id bigint identity pk`, `page_id text not null references pages`, `post_id bigint null
  references posts`, `fb_post_id text not null`, `fb_comment_id text not null`, `message text not null`,
  `category text not null check in COMMENT_CATEGORIES`, `sentiment text not null check in COMMENT_SENTIMENTS`,
  `action text not null default 'none' check in MODERATION_ACTIONS`, `hide_attempts int not null default 0`,
  `last_error text null`, `model text not null`, `prompt_version text not null`, `comment_created_at timestamptz not
  null`, `classified_at timestamptz not null default now()`, `hidden_at timestamptz null`, `updated_at`;
  unique `(page_id, fb_comment_id)`; index `(page_id, classified_at)`. No author name or id is stored.
- `audit_scores`: `id`, `page_id`, `post_id bigint not null unique references posts`, `score smallint not null check
  (score between 1 and 5)`, `note text null`, `created_at`, `updated_at`; index `page_id`.
- Both tables join `PAGE_OWNED_TABLES` in `src/db/schema.ts`.

## Behaviour rules (all tasks)

- **A breaker only pauses.** Nothing in `src/watchdog/**` calls `resumePage`; only the CLI's `page:resume` does.
- Trip action: `setPaused(db, pageId, reason)` + event `watchdog.trip` (`payload: { breaker, reason, observed,
  threshold, details, global }`) - only when the page was not paused already; an already-paused page keeps its
  original reason. Reason text: `<breaker>: <one line with the numbers>`; global trips prefix `global:`.
- After a resume, only data after the resume counts for "recent" windows (`recentSince`), so a resumed page is not
  re-paused by the same old data. Page: `page_state.updated_at` of a non-paused page. Global: the newest
  `watchdog.global-resume` event.
- Comments are **untrusted data**: they reach the model only inside `dataBlock('comments', ...)`
  (`src/pipeline/untrusted.ts`, T-033), never in `system` / `cachedPrefix`. Each comment gets a short ref (`c1`..);
  the model answers by ref; unknown refs are ignored, missing refs are left unclassified (retried next run).
- Moderation receives only `listComments` and `hideComment` - never a publisher, a Meta client or `unhideComment`.
  Only `spam-scam` is hidden. Every classified comment is stored with its text, category, sentiment and action.
- Events and logs never contain comment text or captions (ids, categories and counts only); the text lives in
  `comment_moderation` and in the git-ignored digest.
- LLM role `moderator`, `MODERATION_PROMPT_VERSION = 'moderation-v1'`. Never hard-code a model id.
- Digest: markdown, deterministic for the same data and `generatedAt`; untrusted text (comments) is escaped
  (no raw `<`, `|`, `[`, backticks or newlines inside a table/list item) and cut to 80 characters.

## Dark launch

No development flag (`server/src/dev-flags.mjs` does not exist here). `src/watchdog/**` has no entry point until
T-055 registers the CLI commands; T-047..T-054 merge as unreferenced library code with their own tests.

## Already known - do not search again

- `src/watchdog/index.ts` is T-001's placeholder (`export {};`); only T-055 replaces it.
- `MetaModerator { hideComment(fbPageId, commentId); unhideComment(...) }`, `listComments(deps, fbPostId, { since?,
  limit? }) -> PostComment { id, message, createdAt, author: { id, name } | null, isHidden, likeCount, replyCount }`
  (T-017, `src/meta/comments.ts`). `MetaReader.listComments` is the bound version (T-018).
- `ManagedPage { fbPageId, name, tasks, canPublish }` (T-014); `MetaClient.pages.list()` returns them (T-018).
  `MetaAuthError` (code 190) from `src/meta/errors.ts` (T-012).
- `isGloballyPaused(app, env)` (T-043) is the pipeline's switch; the watchdog runs even when it is set.
- Requirement 07 (`run:daily`) will call `runWatchdog` and `buildDigest`; do not build it.
