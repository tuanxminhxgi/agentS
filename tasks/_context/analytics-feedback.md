# Context pack: analytics-feedback

Tasks: T-068 (seam: `analytics` config block, page `analytics.objective`, shared analytics types, playbook document
schema), T-069 (migration 0005 + post-metrics / page-snapshots / playbooks repositories), T-070 (post attributes +
DB playbook provider), T-074 (pipeline wiring: attributes on briefs, latest playbook in the brief prompt, experiment
arms applied; first numbered T-071, renumbered by the queue), T-072 (metrics collector: +24h / +7d post insights,
daily page snapshots, deleted posts), T-073 (aggregation per attribute, experiment comparison, markdown report),
T-075 (weekly analyst + the runner's `AnalyticsCollector`), T-076 (`analytics:collect`, `analytics:report`,
`playbook:show`, `run:daily` default, `src/analytics/index.ts`), T-077 (docs + full check). T-071 is an unrelated
root-fix task. Requirement: `requirements/05-analytics-feedback.md`.

## Project conventions (fixed by requirements 01-07 - do not re-decide)

- Node.js >= 22, npm only, ESM, TypeScript `strict` + `noUncheckedIndexedAccess`, `NodeNext` imports with `.js`
  suffix, no build step (`npm run cli -- <command>` = `tsx src/cli/main.ts <command>`). Tests: vitest,
  `test/**/*.test.ts` mirroring `src/`, fixtures under `test/fixtures/analytics/<area>/`. **No test touches the
  network, a real model or a real Meta call.** No new npm dependency in this requirement.
- `npm run check` = typecheck + lint + test. ESLint (`eslint.config.js`): `@anthropic-ai/sdk` only in `src/llm/**`;
  `pg` only in `src/db/**`, `test/helpers/**`.
- **Query boundary** (`test/db/query-boundary.test.ts`): `.selectFrom(` `.insertInto(` `.updateTable(` `.deleteFrom(`
  `` sql` `` only under `src/db/`, `src/analytics/`, `src/watchdog/`. This requirement still puts its queries in
  page-scoped repositories under `src/db/repositories/` (every function takes `pageId`); nothing here needs a
  cross-page read, because collection, aggregation and the analyst all run per page.
- Ids: `src/core/ids.ts` `PageId`, `RunId`, `asPageId`, `newRunId`. bigint ids come back from the DB as `string`.
- Logger: `src/core/logger.ts` `withContext(logger, { pageId, runId, stage })`. Secrets: `readSecret(name, env?)`.
- Config: `loadConfig(dir)` -> `{ app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }` (type
  `LoadedConfig`); `app.timezone` default `Asia/Ho_Chi_Minh`. zod v4 strict objects; nested object defaults use
  `.prefault({})` (`.default({})` skips the inner defaults). `src/core/config/app-schema.ts` helper `intIn(min, max, fallback)`.
- LLM (`tasks/_context/foundation-llm.md`): `LlmGateway.generate<T>(StructuredRequest<T>)` with `role`, `schemaName`,
  `schema` (zod), `cachedPrefix`, `system`, `user`, `context: { pageId, runId, stage }`; errors `LlmRefusalError`,
  `LlmMaxTokensError`, `LlmParseError`, `LlmApiError { retryable }` (all `LlmError`). `FakeLlmGateway`
  (`src/llm/fake.ts`): `reply(schemaName, script)`, `requests` (captured prompts). `modelForRole(app.llm, role)`;
  the role name `analyst` is already listed in `config/app.yaml` (`llm.models`). Never hard-code a model id.
- DB: `Db`, `createDb`; `test/helpers/db.ts` `hasTestDb()` / `withTestDb()`; DB test files use
  `describe.skipIf(!hasTestDb())`. Migrations: plain SQL `src/db/migrations/NNNN_<name>.sql`, never schema-qualified.
  Existing by then: `0001_init`, `0002_ingest` (T-021), `0003_pipeline` (T-034), `0004_watchdog` (T-048). This
  requirement adds `0005_analytics`.
- CLI style (T-018/T-045/T-055/T-062): `create<Area>Commands(deps?)` with injectable `openDb`, `llm`, `meta`, `now`;
  `--config-dir <path>` (default `<cwd>/config`), `--json`; exit 0 ok / 1 runtime / 2 bad arguments; the DB is
  destroyed at the end; a missing `DATABASE_URL` -> exit 2 naming the variable, never a value. Registry
  `src/cli/commands/index.ts`, chain T-009 -> T-018 -> T-029 -> T-045 -> T-055 -> T-062 -> T-063 -> **T-076**.

## What earlier requirements already give you (read the files, do not rebuild)

| need | where (task) | shape |
|---|---|---|
| post / page insights | `src/meta/insights.ts` (T-016) | `getPostInsights(deps, fbPostId, metrics?) -> { fbPostId, metrics: Record<string, number \| Record<string, number>>, unsupported: string[], fetchedAt }`; `getPageInsights(deps, fbPageId, { since, until }, metrics?) -> { fbPageId, series: Record<string, { endTime: Date; value }[]>, unsupported }`. A rejected metric name lands in `unsupported`, never a throw. |
| post status | `src/meta/status.ts` (T-016) | `getPostStatus(deps, fbPostId) -> { status: 'scheduled' \| 'published' \| 'failed' \| 'deleted', publishedAt, permalink, ... }` - a Graph 100/33 error means `deleted` (no throw). |
| bound reader | `src/meta/client.ts` (T-018) | `MetaClient.reader: MetaReader { getPostStatus; refreshPostStatus; getPostInsights; getPageInsights; listComments }` (deps already applied); `createMetaClient({ config: app.meta, env })` needs `META_SYSTEM_USER_TOKEN`. |
| metric names | `app.meta.insights` (T-012) | `postMetrics: [post_media_view, post_clicks, post_reactions_by_type_total]`, `pageMetrics: [page_media_view, page_post_engagements, page_follows]` |
| posts | `src/db/repositories/posts.ts` (T-015) | `PostStatus = 'pending' \| 'scheduled' \| 'published' \| 'failed' \| 'deleted'`; `PostRow { id, pageId, draftId, idempotencyKey, fbPostId, scheduledAt, status, permalink, createdAt, updatedAt }`; `updatePostRemoteStatus(db, pageId, fbPostId, { status, permalink }): Promise<boolean>` |
| post_metrics | `0001_init.sql` | `id`, `page_id`, `post_id bigint references posts`, `"window" text` (quoted: reserved word), `metrics jsonb`, `collected_at`; unique `(post_id, "window")`. Watchdog (T-050) and digest (T-054) already read it: `metrics` = `PostInsights.metrics`, window values `'24h'` / `'7d'`. **Keep that shape.** |
| briefs / drafts | T-034 | `briefs.attributes jsonb not null default '{}'` (exists, written at planning); `drafts.caption`; `posts.draft_id -> drafts.brief_id -> briefs` |
| playbook port | `src/pipeline/types.ts` (T-033) | `Playbook { version: string \| null; timelyShare; formats; hookStyles; imageTemplates; experiments: { name; arms }[]; notes: string[] }`, `PlaybookProvider { latest(pageId): Promise<Playbook \| null> }`; constants `POST_FORMATS`, `HOOK_STYLES`, `IMAGE_TEMPLATES` |
| profile playbook | `src/pipeline/playbook.ts` (T-035) | `profilePlaybook(profile): Playbook` (version null, experiments [], notes []), `profilePlaybookProvider(profiles)` - "requirement 05 replaces it" |
| picker | `src/pipeline/pick.ts` (T-035) | `SlotPick { slot; article; mustStateDate; publishedYear; format; hookStyle; imageTemplate; experimentArm }`; format / hook / template rotate by slot number; the arm of the playbook's experiment alternates by slot key |
| brief prompt | `src/pipeline/brief-prompt.ts`, `brief.ts` (T-036) | `briefPrefix(profile)` = `cachedPrefix` (byte-identical across one page's slots); `buildBrief(deps, profile, pick, opts)`; role `planner`, schemaName `post_brief`, stage `pipeline.brief` |
| page run | `src/pipeline/run.ts` (T-044) | `PipelineDeps.playbooks?: PlaybookProvider`; `runPipelineForPage(deps, pageId, { date })` |
| runner port | `src/runner/types.ts` (T-057) | `AnalyticsCollectContext { db; app; profiles; pageKeys: PageId[] \| null; runId; now: Date; dryRun; logger? }`, `AnalyticsCollector { collect(ctx): Promise<{ collected; overdue; skipped; note? }> }`. Contract: collect **every** due window not collected yet however late, report how many were overdue, never call a Meta write endpoint. |
| runner wiring | `src/runner/stages.ts` (T-059), `src/cli/commands/run-daily.ts` (T-062) | `DefaultStageDeps.analytics?: AnalyticsCollector \| null`; `createRunDailyCommands({ analytics?: (app, db, io) => AnalyticsCollector \| null })` - default returns null; **T-076 replaces that default**. |
| comments | `comment_moderation` (T-048) | holds raw comment `message` text - the analyst must never read this table |

## `analytics` config block (T-068; `app-schema.ts` + `config/app.yaml`; strict, `.prefault({})` everywhere)

| key | default | bounds / notes |
|---|---|---|
| `analytics.objective` | `reach` | `reach` \| `engagement-rate` \| `follower-growth` (Q-010); a page profile may override it |
| `analytics.metrics.reach` | `post_media_view` | `/^[a-z0-9_]+$/`, a post metric |
| `analytics.metrics.engagement` | `[post_clicks, post_reactions_by_type_total]` | non-empty; object values are summed |
| `analytics.metrics.followers` | `page_follows` | a page metric (daily series) |
| `analytics.collect.windows` | `['24h', '7d']` | non-empty subset of `METRIC_WINDOWS`, no duplicates |
| `analytics.collect.overdueAfterHours` | 6 | 1..168; a window collected this long after it was due counts as overdue |
| `analytics.collect.maxPostAgeDays` | 30 | 8..365; older posts are not collected any more (counted `skipped`) |
| `analytics.collect.maxPostsPerPage` | 200 | 1..5000 per run |
| `analytics.collect.snapshotBackfillDays` | 7 | 1..90; missing daily page snapshots filled at most this far back |
| `analytics.aggregate.window` | `7d` | one of `METRIC_WINDOWS` |
| `analytics.aggregate.lookbackDays` | 28 | 7..365 |
| `analytics.aggregate.minSamples` | 5 | 2..1000; below this an attribute value / arm is shown as "not enough data" |
| `analytics.analyst.enabled` | true | |
| `analytics.analyst.intervalDays` | 7 | 1..30 ("weekly") |
| `analytics.analyst.minPosts` | 10 | 1..1000 posts with metrics in the lookback; fewer -> no new playbook |
| `analytics.analyst.maxExperiments` | 2 | 0..5 |

Page profile: optional `analytics: { objective?: Objective }` (`page-schema.ts`, strict). Effective objective =
`profile.analytics?.objective ?? app.analytics.objective` (`objectiveFor`, T-070).

## Shared types - `src/analytics/types.ts` (T-068 writes it; later tasks import, never redefine)

```ts
export const METRIC_WINDOWS = ['24h', '7d'] as const;
export type MetricWindow = (typeof METRIC_WINDOWS)[number];
export const WINDOW_HOURS: Readonly<Record<MetricWindow, number>> = { '24h': 24, '7d': 168 };
export const OBJECTIVES = ['reach', 'engagement-rate', 'follower-growth'] as const;
export type Objective = (typeof OBJECTIVES)[number];
export const HOUR_BUCKETS = ['night', 'morning', 'midday', 'afternoon', 'evening', 'late'] as const;   // 0-5, 6-10, 11-13, 14-17, 18-21, 22-23 local
export type HourBucket = (typeof HOUR_BUCKETS)[number];
export const LENGTH_BUCKETS = ['short', 'medium', 'long'] as const;                                     // caption chars < 500, 500-999, >= 1000
export type LengthBucket = (typeof LENGTH_BUCKETS)[number];
export const ATTRIBUTE_KEYS = ['format', 'hookStyle', 'hourBucket', 'lengthBucket', 'imageTemplate', 'timeliness', 'experimentArm'] as const;
export type AttributeKey = (typeof ATTRIBUTE_KEYS)[number];
export const EXPERIMENT_ATTRIBUTES = ['format', 'hookStyle', 'imageTemplate'] as const;
export type ExperimentAttribute = (typeof EXPERIMENT_ATTRIBUTES)[number];

/** Stored in briefs.attributes at planning time (T-074). lengthBucket is NOT here: it is derived from the accepted caption. */
export interface PostAttributes {
  v: 1; format: PostFormat; hookStyle: HookStyle; hourBucket: HourBucket; imageTemplate: ImageTemplateId;
  timeliness: Timeliness; experiment: string | null; experimentArm: string | null; playbookVersion: number | null;
}
/** One published post with what aggregation needs (T-069 reads it, T-073 computes on it). */
export interface PostFact {
  postId: string; scheduledAt: Date; status: string; attributes: PostAttributes | null; captionChars: number | null;
  metrics: Record<string, number | Record<string, number>> | null;
}
export interface AttributeStat { key: AttributeKey; value: string; n: number; meanObjective: number | null; medianObjective: number | null; meanReach: number | null; meanEngagementRate: number | null; enough: boolean }
export interface ArmStat { arm: string; n: number; meanObjective: number | null; medianObjective: number | null; liftVsFirst: number | null }
export interface ExperimentComparison { name: string; attribute: ExperimentAttribute; arms: ArmStat[]; enough: boolean; leader: string | null }
export interface PageAggregates {
  pageId: PageId; objective: Objective; objectiveUsed: 'reach' | 'engagement-rate'; window: MetricWindow;
  since: Date; until: Date; posts: { total: number; withMetrics: number; deleted: number };
  followers: { latest: number | null; change7d: number | null; change28d: number | null };
  attributes: AttributeStat[]; experiments: ExperimentComparison[]; playbookVersion: number | null;
}
export interface PageCollectReport {
  pageId: PageId; collected: number; overdue: number; deleted: number; errors: number; skipped: number;
  snapshots: number; unsupported: string[];
}
export const ANALYTICS_EVENTS = { collect: 'analytics.collect', playbook: 'analytics.playbook' } as const;
```

## Playbook document - `src/analytics/playbook-schema.ts` (T-068)

`PlaybookDocumentSchema` (zod, strict at every level) - what the analyst returns and what `playbooks.content` holds:
`{ summary: string 1..500; doMore: string[] 0..5 (each 1..200); doLess: string[] 0..5 (each 1..200);
timelyShare: number 0..1 | null; formats: PostFormat[] 1.. | null; hookStyles: HookStyle[] 1.. | null;
imageTemplates: ImageTemplateId[] 1.. | null; experiments: { name: /^[a-z0-9-]{1,40}$/; attribute:
ExperimentAttribute; arms: string[] 2..3, distinct; hypothesis: string 1..200 }[] 0..5 }`.
`null` = keep the profile's value. **It has no field for banned topics, grounding, dating, guards, review threshold,
autoPublish or posting windows**, and strictness rejects any extra key - that is how "a playbook change never
touches safety rules" is enforced in code. `export type PlaybookDocument = z.infer<...>`.

## DB changes (T-069, `src/db/migrations/0005_analytics.sql`; no gate - `risk.migrationPaths` is empty)

- `page_snapshots`: `id bigint identity pk`, `page_id text not null references pages`, `snapshot_date date not null`
  (local date in `app.timezone`), `metrics jsonb not null` (metric -> number or object, that day's value),
  `unsupported text[] not null default '{}'`, `collected_at timestamptz not null default now()`; unique
  `(page_id, snapshot_date)`.
- `playbooks`: `id bigint identity pk`, `page_id text not null references pages`, `version int not null check
  (version >= 1)`, `content jsonb not null`, `model text not null`, `prompt_version text not null`, `run_id text null`,
  `based_on jsonb not null default '{}'`, `created_at timestamptz not null default now()`; unique `(page_id, version)`.
  Rows are never updated or deleted (a version is immutable).
- `post_metrics`, `posts`, `briefs` unchanged. Both new tables join `PAGE_OWNED_TABLES` in `src/db/schema.ts`.

## Behaviour rules (all tasks)

- **Due windows.** A post is collectable when `fb_post_id` is set, `status in ('scheduled','published')`,
  `scheduled_at` is set and within `maxPostAgeDays`. Window `w` is due at `scheduled_at + WINDOW_HOURS[w]`; due and no
  `post_metrics` row -> collect it, however late (catch-up). Overdue = `now - dueAt >= overdueAfterHours`.
- **Deleted remotely.** Before insights, a post still marked `scheduled` gets `getPostStatus`; any insights call
  that throws a not-found style `MetaError` also gets `getPostStatus`. `deleted` -> `updatePostRemoteStatus(...,
  { status: 'deleted' })`, count `deleted`, no metrics row, no throw. Other per-post `MetaError`s -> count `errors`,
  continue with the next post. An auth error (`MetaAuthError`) stops that page's collection (the next page still runs).
- **Read only.** The collector and the analyst never call a Meta write endpoint. Dry-run: count due work only - no
  Meta call, no LLM call, no DB write.
- **Analyst input = aggregates only.** The analyst prompt is built from `PageAggregates` + the current playbook + the
  profile's allowed lists (formats, hook styles, image templates) and name/niche. Never captions, article text,
  comment text, or any row of `comment_moderation`. Prompt version `ANALYST_PROMPT_VERSION = 'analyst-v1'`, role
  `analyst`, schemaName `page_playbook`, stage `analytics.analyst`.
- **Playbook use (T-070/T-074).** The provider merges the latest DB version over `profilePlaybook(profile)`: a list
  is used only if it is a non-empty subset of the profile's allowed values (else the profile's list); an experiment
  whose arms are not all allowed values of its attribute is dropped. `notes` = `doMore` lines prefixed `Làm nhiều
  hơn: ` and `doLess` lines prefixed `Làm ít hơn: `. `version` = the DB version as a string. No row -> exactly
  `profilePlaybook(profile)` (behaviour of requirement 04 unchanged).
- **Brief prompt.** The latest playbook goes into the page's `cachedPrefix` after the page block and after the
  safety rules, in a section that says the notes are suggestions that never override banned topics, grounding or
  dating rules. Without a playbook the prefix is byte-identical to T-036's.
- No caption, article or comment text in events, logs or CLI output of this requirement.

## Dark launch

No development flag: `server/src/dev-flags.mjs` does not exist in this project (same as requirements 04, 06, 07).
T-068..T-070, T-072, T-073 and T-075 merge as library code with their own tests. T-074 changes live pipeline code,
but with no `playbooks` row its output equals today's (only `briefs.attributes` gets filled). The feature becomes
reachable when T-076
registers the CLI commands and plugs the collector into `run:daily`.

## Already known - do not search again

- `src/analytics/index.ts` is T-001's placeholder (`export {};`); only T-076 replaces it.
- `docs/` does not exist yet at planning time; T-064 creates `docs/daily-runner.md`. T-077 adds `docs/analytics.md`.
- Engagement rate = sum of the engagement metrics (object values summed) / reach; reach 0 or missing -> no rate.
- Follower growth is page-level (daily `page_follows` from `page_snapshots`); it cannot be attributed to one post, so
  per-attribute and per-arm comparisons fall back to `reach` when the objective is `follower-growth`
  (`objectiveUsed`), and the report shows follower change separately.
