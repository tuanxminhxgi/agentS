# Context pack: daily-runner

Tasks: T-057 (seam: `runner` config block + shared runner types), T-058 (single-instance lock + bounded pool),
T-059 (stage adapters over the real modules, dry-run safety), T-060 (`runDaily` orchestration), T-061 (end-to-end
acceptance tests on 3 fixture pages), T-062 (`run:daily` CLI + `src/runner/index.ts`), T-063 (`schedule:install` /
`schedule:uninstall`, systemd user timer), T-064 (docs + full check). Requirement: `requirements/07-daily-runner.md`.

## Project conventions (fixed by requirements 01-06 - do not re-decide)

- Node.js >= 22, npm only, ESM, TypeScript `strict` + `noUncheckedIndexedAccess`, `NodeNext` imports with `.js`
  suffix, no build step (`npm run cli -- <command>` = `tsx src/cli/main.ts <command>`). Tests: vitest,
  `test/**/*.test.ts` mirroring `src/`, fixtures under `test/fixtures/runner/<area>/`. **No test touches the network,
  a real model, a real Meta call or the real `systemctl`.** No new npm dependency in this requirement.
- `npm run check` = typecheck + lint + test. ESLint: `@anthropic-ai/sdk` only in `src/llm/**`; `pg` only in
  `src/db/**`, `test/helpers/**`.
- **Query boundary** (`test/db/query-boundary.test.ts`): query-builder calls only under `src/db/`, `src/analytics/`,
  `src/watchdog/`. `src/runner/**` uses repository functions only.
- Ids: `src/core/ids.ts` `PageId`, `RunId`, `asPageId`, `newRunId`. Logger: `src/core/logger.ts` `Logger`,
  `withContext(logger, { pageId, runId, stage })`. Secrets: `src/core/secrets.ts` `SECRET_ENV_NAMES`,
  `readSecret(name, env?)`, `secretValues(env?)` (non-empty secret values - use them to scrub error text before it
  goes into an event).
- Config: `loadConfig(dir)` -> `{ app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }` (type
  `LoadedConfig`); `app.timezone` default `Asia/Ho_Chi_Minh`; zod v4 strict objects, nested defaults with
  `.prefault({})`. `localDate(at, timezone)` is exported by `src/pipeline/slots.ts` (T-035) - reuse it.
- DB: `Db`, `createDb`; `test/helpers/db.ts` `hasTestDb()` / `withTestDb()`; DB test files use
  `describe.skipIf(!hasTestDb())`. No migration in this requirement (the `events` table is enough).
- Repositories (T-005): `getPageState(db, pageId) -> { paused, reason, updatedAt }`;
  `appendEvent(db, { pageId: PageId | null, runId, type, stage, payload })`;
  `listGlobalEvents(db, { type?, since?, limit? })` (page_id null rows, newest first, default limit 100).
- CLI (T-001): `CliCommand = { summary; run(args, io): Promise<number> }`, `CliIo = { out, err, env, cwd }`, registry
  `src/cli/commands/index.ts`. Style of T-045/T-055: `create<Area>Commands(deps?)` with injectable factories and
  `now`; `--config-dir`, `--json`; exit 0 ok / 1 runtime / 2 bad arguments; the DB is destroyed at the end; a missing
  `DATABASE_URL` -> exit 2 naming the variable, never a value. Registry chain:
  T-009 -> T-018 -> T-029 -> T-045 -> T-055 -> **T-062 -> T-063**.

## The stage functions the runner calls (all already idempotent - re-running them is the resume mechanism)

| stage | function (task) | idempotency that makes a re-run safe |
|---|---|---|
| watchdog | `runWatchdog(deps: WatchdogDeps, { pageKeys?, dryRun?, moderation? }) -> WatchdogReport` (T-052) | pauses only pages not paused yet; comments unique per `(page_id, fb_comment_id)`; global breaker only when `pageKeys` is absent |
| ingest | `ingestPage(deps: IngestDeps, profile, { mode: 'run' }) -> IngestReport` (T-028) | URL/text dedupe; seen URLs skipped |
| pipeline | `runPipelineForPage(deps: PipelineDeps, pageId, { date }) -> PipelineReport` (T-044) | brief unique per `(page_id, slot_key)`; accepted drafts/reviews reused; publish idempotency key `pipeline:<page>:<slot>`; re-run = 0 LLM + 0 Meta calls for finished slots; `waiting-batch` resumes next run |
| analytics | **port** `AnalyticsCollector` (requirement 05 is not planned yet) | contract below |
| digest | `buildDigest(db, { app, profiles, now })` (default date = yesterday) -> `renderDigest(data)` -> `writeDigest(dir, date, md)` (T-054) | overwrites `<dir>/<date>.md`, byte-identical for the same data |

- `WatchdogDeps { db; app; profiles; llm; runId; now: () => Date; managedPages?; listComments?; moderator?; logger? }`.
  Without `listComments` + `moderator`, moderation is skipped.
- `IngestDeps { db; fetcher: PageFetcher; llm: LlmGateway | null; app; runId; logger?; now? }`. One fetcher
  (`createPoliteFetcher({ config: app.ingest, ... })`, T-022) is shared by all pages - it serialises per host.
- `PipelineDeps { db; llm; batch: LlmBatchGateway; publisher: MetaPublisher; app; profiles; runId; env; now;
  playbooks?; stock?; ai?; logger?; sleep? }`. `PipelineReport.counts: Record<SlotOutcome, number>` with
  `SlotOutcome = 'scheduled' | 'awaiting-approval' | 'dropped' | 'no-article' | 'paused' | 'waiting-batch' | 'publish-error'`.
  Global pause -> every slot `paused`, no LLM call. `planDaySlots` only yields future slots (no back-dating) and
  `scheduleSlot` drops a slot whose window is over (`slot-missed`) - catch-up needs nothing extra from the runner
  except passing the run's `date` (today in `app.timezone`) and the real `now`.
- `isGloballyPaused(app, env) -> { paused, reason }` (T-043, `src/pipeline/pause.ts`): `pipeline.paused` or
  `AGENTS_PAUSE=1`.
- LLM (T-010): `createLlmGateway`, `createLlmBatchGateway(app, { db, env, logger })` in `src/llm/index.ts`;
  `new SequentialBatchGateway({ gateway })` runs batch items one by one through `generate` (no batch submission).
- Meta (T-018): `createMetaClient({ config: app.meta, env, logger? }) -> MetaClient { pages.list(); reader.listComments;
  publisher(store: PostStore): MetaPublisher; moderator }`; `dbPostStore(db)` (T-015). Needs
  `META_SYSTEM_USER_TOKEN`; T-045/T-055 build it lazily so a run without the token still does the DB work.
- Dry-run precedent (T-045): every page is treated as shadow (`autoPublish: false`) for the run; drafts are stored as
  `awaiting-approval`; the Meta client is never built.

## Shared runner types - `src/runner/types.ts` (T-057 writes it; later tasks import, never redefine)

```ts
export const RUN_STAGES = ['watchdog', 'ingest', 'pipeline', 'analytics', 'digest'] as const;
export type RunStage = (typeof RUN_STAGES)[number];
export const PAGE_STAGES = ['ingest', 'pipeline'] as const satisfies readonly RunStage[];
export interface StageContext { runId: RunId; runDate: string; now: () => Date; dryRun: boolean; logger?: Logger }
export interface StageResult { status: 'ok' | 'skipped'; note: string; counts: Record<string, number> }   // a failure is a throw
export interface StageOutcome { stage: RunStage; pageId: PageId | null; status: 'ok' | 'skipped' | 'failed'; note: string; counts: Record<string, number>; durationMs: number; error?: string }
export interface RunnerStages {
  watchdog(ctx: StageContext, pageKeys: PageId[] | null): Promise<StageResult>;
  ingest(ctx: StageContext, pageId: PageId): Promise<StageResult>;
  pipeline(ctx: StageContext, pageId: PageId): Promise<StageResult>;
  analytics(ctx: StageContext, pageKeys: PageId[] | null): Promise<StageResult>;
  digest(ctx: StageContext): Promise<StageResult>;
}
export interface AnalyticsCollectContext { db: Db; app: AppConfig; profiles: LoadedConfig['pages']; pageKeys: PageId[] | null; runId: RunId; now: Date; dryRun: boolean; logger?: Logger }
export interface AnalyticsCollector { collect(ctx: AnalyticsCollectContext): Promise<{ collected: number; overdue: number; skipped: number; note?: string }> }
export interface PageRunResult { pageId: PageId; stages: StageOutcome[]; ok: boolean }
export interface DailyRunReport {
  runId: RunId; runDate: string; startedAt: Date; finishedAt: Date; dryRun: boolean; pageKeys: PageId[];
  globalPause: { paused: boolean; reason: string | null };
  previousUnfinished: { runId: string; lastStage: RunStage | null; startedAt: Date } | null;
  global: StageOutcome[]; pages: PageRunResult[]; ok: boolean;
}
export const RUNNER_EVENTS = { start: 'run.daily.start', stage: 'run.stage', end: 'run.daily.end' } as const;
export const LOCK_HELD_EXIT_CODE = 75;   // EX_TEMPFAIL; the systemd service lists it in SuccessExitStatus
```

`AnalyticsCollector` contract (requirement 05 implements it): collect **every** metric window that is due at `now`
and not collected yet, however late (that is the "collects overdue metrics" catch-up), report how many were overdue;
never call a Meta write endpoint. Until requirement 05 wires it, the analytics stage returns `skipped` with the note
`analytics collector not wired (requirement 05)`.

## `runner` config block (T-057; `app-schema.ts` + `config/app.yaml`; strict, `.prefault({})`)

| key | default | bounds / notes |
|---|---|---|
| `runner.concurrency` | 4 | 1..16, pages processed at the same time |
| `runner.lockFile` | `null` | absolute or repo-relative path; `null` = `$XDG_RUNTIME_DIR` (else `os.tmpdir()`) + `/agents-run-daily-<first 8 hex of sha1(repo path)>.lock` |
| `runner.schedule.times` | `['05:30']` | 1..6 entries, `HH:MM`, interpreted in `app.timezone` |
| `runner.schedule.unitName` | `agents-daily` | `^[a-z][a-z0-9-]{0,39}$` |

## Run order (T-060)

lock -> `run.daily.start` event -> **watchdog** (global) -> pages in key order through a pool of
`runner.concurrency`: **ingest** -> page paused? / global pause? -> **pipeline** -> **analytics** (global) ->
**digest** (global) -> `run.daily.end` event -> release lock (in `finally`). Each stage outcome is appended as a
`run.stage` event the moment it finishes, so a crash leaves a trail. Every stage is wrapped: a throw becomes a
`failed` outcome and the run continues (one failing page or stage never stops the others).

## Events written by the runner (no caption, article or comment text; error text scrubbed of secret values, first line, max 300 chars)

- `run.daily.start` (`page_id` null, `stage` `runner`): `{ runDate, dryRun, pageKeys, pid }`.
- `run.stage` (`page_id` = the page for page stages, null otherwise; `stage` = the stage name): `{ runDate, stage,
  status, note, counts, durationMs, error? }`.
- `run.daily.end` (`page_id` null): the run summary `{ runDate, dryRun, ok, durationMs, pages: { total, ok, failed },
  stages: { <stage>: { ok, skipped, failed } }, failedPages: PageId[], globalPause }`.

## Dark launch

No development flag (`server/src/dev-flags.mjs` does not exist in this project - same as requirements 04 and 06).
`src/runner/**` has no entry point until T-062 registers `run:daily`; T-057..T-061 merge as unreferenced library code
with their own tests.

## Already known - do not search again

- `src/runner/` does not exist yet (T-001 made no placeholder there); `src/runner/index.ts` is created by T-062.
- systemd user units live in `${XDG_CONFIG_HOME:-~/.config}/systemd/user/`. `Persistent=true` in a timer runs a
  missed activation once when the timer starts again (after boot + user login, or at boot with lingering enabled).
  `OnCalendar` accepts a trailing time-zone name (`*-*-* 05:30:00 Asia/Ho_Chi_Minh`); `systemd-analyze calendar
  '<expr>'` validates an expression. `%` must be written `%%` inside unit files.
- Requirement 05 (`analytics-feedback`, priority low) is not planned. Do not build any of it here.
