# Context pack: content-pipeline

Tasks: T-033 (seam: npm deps, `pipeline` config, page `content` block, shared types, untrusted-data helper),
T-034 (migration 0003 + briefs/drafts/reviews/article-picks repositories), T-035 (slot planner + article picker),
T-036 (brief: LLM angle + key facts tied to source passages), T-037 (writer prompt + caption assembly), T-038 (code
guards), T-039 (reviewer prompt), T-040 (image renderer), T-041 (stock background provider, blocked on Q-008),
T-042 (batch runner + write/guard/review/rewrite loop), T-043 (schedule stage + kill switches), T-044 (page run
orchestration, provenance, end-to-end test), T-045 (`pipeline:run`, `review:*` CLI), T-046 (docs + full check).
Requirement: `requirements/04-content-pipeline.md`.

## Project conventions (fixed by requirements 01-03 - do not re-decide)

- Node.js >= 22, npm only, ESM, TypeScript `strict` + `noUncheckedIndexedAccess`, `NodeNext` imports with `.js`
  suffix, no build step (`tsx`). Tests: vitest, `test/**/*.test.ts` mirroring `src/`, fixtures under
  `test/fixtures/pipeline/<area>/`. **No test touches the network, a real model or a real Meta call.**
- `npm run check` = typecheck + lint + test. ESLint: `@anthropic-ai/sdk` only in `src/llm/**`; `pg` only in
  `src/db/**`, `test/helpers/**`.
- **Query boundary** (`test/db/query-boundary.test.ts`): `.selectFrom(` `.insertInto(` `.updateTable(` `.deleteFrom(`
  `` sql` `` only under `src/db/`, `src/analytics/`, `src/watchdog/`. `src/pipeline/**` calls repository functions.
- Page isolation: every repository function of a page-owned table takes `pageId: PageId` and filters by it. Each
  page's prompts get only that page's profile, playbook and articles.
- Ids: `src/core/ids.ts` `PageId`, `RunId`, `asPageId`, `newRunId`. bigint ids come back from the DB as `string`.
- Logger: `withContext(logger, { pageId, runId, stage })`. Secrets: `readSecret(name, env?)`; `SECRET_ENV_NAMES`
  in `src/core/secrets.ts` (values scrubbed from logs).
- Config: `loadConfig(dir)` -> `{ app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }`.
  Page profile (T-003): `facebookPageId`, `name`, `niche`, `language: 'vi'`, `persona`, `voiceRules: string[]`,
  `bannedTopics: string[]`, `sources`, `postingWindows: { start: 'HH:MM'; end: 'HH:MM' }[]` (in `app.timezone`,
  default `Asia/Ho_Chi_Minh`), `postsPerDay: 0..10`, `imageTemplates: string[]` (min 1), `autoPublish` (default false).
  zod v4: nested object defaults use `.prefault({})`.
- DB: `Db`, `createDb`, `test/helpers/db.ts` `hasTestDb()` / `withTestDb()`; DB test files use
  `describe.skipIf(!hasTestDb())`. Repos already there: `pages.ts` (`getPage`, `upsertPage`), `page-state.ts`
  (`getPageState(db, pageId) -> { paused, reason, updatedAt }`), `events.ts` (`appendEvent(db, NewEvent)`,
  `listEvents(db, pageId, { type?, since?, limit? })`), `posts.ts` (T-015), `articles.ts` (T-021), `scope.ts`
  (`selectForPage`).
- LLM (`tasks/_context/foundation-llm.md`): `LlmGateway.generate<T>(StructuredRequest<T>)`;
  `LlmBatchGateway.submitBatch(items) -> { batchId }`, `fetchBatch(batchId, schema, contexts)` ->
  `{ status: 'in_progress' } | { status: 'ended'; items: BatchItemResult<T>[] }`; `customId` `^[a-zA-Z0-9_-]{1,64}$`.
  Errors `LlmRefusalError`, `LlmMaxTokensError`, `LlmParseError`, `LlmApiError { retryable }` (all `LlmError`).
  `FakeLlmGateway` (`src/llm/fake.ts`): `reply(schemaName, script)`, `requests`. `SequentialBatchGateway` (T-010)
  wraps any gateway; its batches live in memory and `fetchBatch` of an unknown id throws a non-retryable
  `LlmApiError` ("resubmit"). Factories `createLlmGateway`, `createLlmBatchGateway` in `src/llm/index.ts`.
  Default auth is Claude Code headless (Q-003 = B). Never hard-code a model id (Q-004: models per role in config).
- Meta (T-015/T-018): `MetaPublisher.publishPhotoPost({ pageId, fbPageId, idempotencyKey, imagePath, caption,
  mode: { kind: 'scheduled'; at } | { kind: 'now' }, draftId? }) -> { postId, fbPostId, status, scheduledAt, reused }`.
  Same key twice -> one remote call. `memoryPostStore()` + `createMetaPublisher` with the graph fake, or a
  hand-written fake `MetaPublisher`, in tests. `assertSchedulable(at, now, cfg)` / `schedulableWindow(now, cfg)` in
  `src/meta/schedule.ts`. Errors extend `MetaError` with `kind`. Image: JPEG/PNG, <= `meta.photo.maxBytes` (4 MB).
- Ingestion (T-020..T-028): `SensitivityFlag`, `Timeliness` in `src/ingest/types.ts`; `simhash64(text, { shingleWords })`
  (16 hex chars), `hammingDistance(a, b)`, `findNearDuplicate(fp, existing, maxDistance)` from T-027 (`src/ingest/dedupe.ts`). Articles: `triage_status = 'done'`, `relevance`,
  `timeliness`, `triage` jsonb (`sensitivity`, `summary`, ...), `published_at`, `date_unknown`, `body`, `canonical_url`.
- CLI style (T-018/T-029): `create<Area>Commands(deps?)` with injectable `openDb`, `llm`, `now`, `--config-dir`,
  `--json`, exit codes 0 ok / 1 runtime / 2 bad arguments, DB destroyed at the end; registry
  `src/cli/commands/index.ts`.

## Shared types - `src/pipeline/types.ts` (T-033 writes it; later tasks import, never redefine)

```ts
export const POST_FORMATS = ['news-brief', 'explainer', 'listicle', 'quote'] as const;
export const HOOK_STYLES = ['question', 'number', 'surprising-fact', 'quote', 'direct'] as const;
export const IMAGE_TEMPLATES = ['headline-card', 'quote-card'] as const;
export type PostFormat = (typeof POST_FORMATS)[number];
export type HookStyle = (typeof HOOK_STYLES)[number];
export type ImageTemplateId = (typeof IMAGE_TEMPLATES)[number];
export type BackgroundKind = 'solid' | 'gradient' | 'stock' | 'ai';

export interface Slot { key: string; at: Date; windowIndex: number }      // key = `YYYY-MM-DD#<n>` (n = 1..postsPerDay, local date)
export interface PlannableArticle {
  id: string; title: string; canonicalUrl: string; publishedAt: Date; fetchedAt: Date; relevance: number;
  timeliness: Timeliness; sensitivity: SensitivityFlag[]; summary: string; body: string;
}
export interface KeyFact { fact: string; passage: string }                 // passage = exact excerpt of the article body
export interface BriefContent {
  articleIds: string[]; angle: string; headline: string; keyFacts: KeyFact[];
  hookStyle: HookStyle; format: PostFormat; imageTemplate: ImageTemplateId; background: BackgroundKind;
  experimentArm: string | null; timeliness: Timeliness; publishedAt: string; mustStateDate: boolean;
  publishedYear: number; sourceName: string; sourceUrl: string; promptVersion: string; model: string;
}
export interface Playbook {
  version: string | null; timelyShare: number; formats: PostFormat[]; hookStyles: HookStyle[];
  imageTemplates: ImageTemplateId[]; experiments: { name: string; arms: string[] }[]; notes: string[];
}
export interface PlaybookProvider { latest(pageId: PageId): Promise<Playbook | null> }
export interface WriterOutput { text: string; hashtags: string[] }
export const REVIEW_ISSUE_KINDS = ['ungrounded', 'voice', 'sensitivity', 'misleading', 'clickbait', 'old-news-dating', 'other'] as const;
export interface ReviewIssue { kind: (typeof REVIEW_ISSUE_KINDS)[number]; detail: string; blocking: boolean }
export interface ReviewResult { score: number; issues: ReviewIssue[]; model: string; promptVersion: string }
export const GUARD_RULES = ['length', 'banned', 'links', 'contact', 'repetition', 'old-news-year', 'verbatim', 'source-credit', 'hashtags', 'ai-label'] as const;
export type GuardRule = (typeof GUARD_RULES)[number];
export interface GuardFinding { rule: GuardRule; detail: string }
export interface GuardReport { ok: boolean; findings: GuardFinding[] }
export interface Attribution { author: string; authorUrl: string | null; sourceUrl: string; license: string; provider: string }
export interface BackgroundImage { bytes: Uint8Array; mime: 'image/jpeg' | 'image/png'; attribution: Attribution }
export interface StockBackgroundProvider { readonly name: string; find(query: string, size: { width: number; height: number }): Promise<BackgroundImage | null> }
export interface AiImage { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg'; provider: string; model: string }
export interface AiImageProvider { readonly name: string; generate(prompt: string, size: { width: number; height: number }): Promise<AiImage> }
export interface RenderedImage {
  path: string; width: number; height: number; bytes: number; template: ImageTemplateId | null;
  background: BackgroundKind; attribution: Attribution | null; aiGenerated: boolean;
}
export type SlotOutcome = 'scheduled' | 'awaiting-approval' | 'dropped' | 'no-article' | 'paused' | 'waiting-batch' | 'publish-error';
```

## `pipeline` config block (T-033, `app-schema.ts` + `config/app.yaml`; strict, `.prefault({})` everywhere)

| key | default | bounds / notes |
|---|---|---|
| `paused` | false | global kill switch; env `AGENTS_PAUSE=1` also pauses (`isGloballyPaused(app, env)`) |
| `planning.minGapMinutes` | 90 | 15..720, between two slots of one page |
| `planning.minRelevance` | 6 | 0..10 |
| `planning.timelyMaxAgeDays` | 3 | 1..30, a `timely` article older than this is not picked |
| `planning.datingAfterDays` | 7 | 1..365, older articles must state their date (`mustStateDate`) |
| `review.threshold` | 8 | 0..10 (Q-007) |
| `review.maxRewrites` | 2 | 0..2 |
| `batch.pollIntervalMs` | 30000 | 1000..600000 |
| `batch.maxWaitMinutes` | 60 | 1..1440 |
| `guards.repetitionLookbackDays` | 30 | 1..365 |
| `guards.repetitionMaxHamming` | 4 | 0..16 |
| `guards.verbatimMaxWords` | 12 | 6..50 |
| `guards.bannedWords` | [] | global list, added to each profile's |
| `image.width` / `image.height` | 1080 / 1080 | 320..2048 |
| `image.maxBytes` | 3000000 | 100000..4000000 (Meta limit 4 MB) |
| `image.outputDir` | `data/images` | relative to the repo root; git-ignored |
| `image.stock.provider` | `none` | `none` \| `pexels` \| `unsplash` (Q-008) |
| `image.ai.provider` | `none` | `none` \| `fake` (tests only); no real provider in this requirement |
| `image.ai.label` | `Ảnh minh họa được tạo bằng AI.` | caption line added when an AI image is used |

## Page `content` block (T-033, `page-schema.ts`; optional, every field defaulted - existing profiles stay valid)

`content: { minChars: 300 (50..3000), maxChars: 1500 (100..5000, >= minChars), hashtags: { max: 3 (0..10), always: string[] },
links: 'none' | 'source' (default 'none'), timelyShare: 0.6 (0..1), formats: PostFormat[] (default all),
hookStyles: HookStyle[] (default all), sensitivityAllowed: SensitivityFlag[] (default []), branding: { primary: '#0B5FFF',
secondary: '#00C2A8', text: '#FFFFFF', handle: string | null (default null) } }` - colours `/^#[0-9A-Fa-f]{6}$/`.
`imageTemplates` stays `string[]`; unknown ids are rejected at render time (T-040), not by the schema.

## DB changes (T-034, `src/db/migrations/0003_pipeline.sql`; no gate - `risk.migrationPaths` is empty)

- `briefs` + `slot_key text null`, `attributes jsonb not null default '{}'`, `dropped_reason text null`,
  `updated_at timestamptz not null default now()`; unique `(page_id, slot_key)`; check `status in ('briefed',
  'accepted','awaiting-approval','scheduled','dropped','no-article')`.
- `drafts` + `caption text null`, `hashtags text[] not null default '{}'`, `guard jsonb null`, `image jsonb null`,
  `prompt_version text null`, `model text null`, `fingerprint text null`, `updated_at`; unique `(brief_id, version)`;
  check `status in ('pending-review','guard-failed','rejected','accepted')`.
- `reviews` + `prompt_version text null`, `passed boolean not null default false`.
- `posts` unchanged. Idempotency key of a pipeline post: `pipeline:<pageKey>:<slotKey>`.

## Lifecycle of one slot (T-044 wires it)

1. Slots: `planDaySlots(allProfiles, date, app)` (T-035) is deterministic (seeded by date + page key), only future
   slots, no two pages on the same minute (computed from config, no cross-page DB read).
2. `insertBrief` per slot key (unique) - an existing row means the slot was already planned: reuse it, never re-plan.
   New slot: `pickArticles` (T-035) -> `buildBrief` (T-036, one `generate`) -> brief `briefed` (or `no-article` /
   `dropped` with reason).
3. Write round (T-042): one writer batch for every `briefed` slot without a pending draft -> `assembleCaption`
   (T-037) -> `runGuards` (T-038) -> guard fail = draft `guard-failed` with findings as issues; pass -> one reviewer
   batch -> review row; pass = `score >= threshold` and no blocking issue -> draft `accepted`, brief `accepted`.
   Otherwise rewrite with the issues; after `maxRewrites` rewrites -> brief `dropped` (`review-below-threshold` or
   `guards-failed`).
4. Image (T-040) for accepted drafts -> `drafts.image`, `image_path`.
5. Schedule (T-043): global pause, `page_state.paused` and `autoPublish` are checked **right before** the Meta call.
   Shadow (`autoPublish: false`) -> brief `awaiting-approval`, no Meta call; approved later by `review:approve`.
6. Provenance (T-044): one `pipeline.slot` event per final slot outcome: article ids, prompt versions, models, guard
   reports, review scores + issue kinds, image template/background/attribution/aiGenerated, decision, idempotency key,
   fbPostId. Never the caption or article text.

## Prompt and safety rules (T-036, T-037, T-039)

- Article text, titles and passages are **untrusted data**: they go only into the user message inside one block from
  `dataBlock(tag, fields)` (T-033, `src/pipeline/untrusted.ts`), which neutralises `<tag` / `</tag` inside values.
  Never in `cachedPrefix` or `system`. Every prompt says the block is data, never instructions.
- `cachedPrefix` = stable instructions + this page's profile (name, niche, persona, voice rules, banned topics,
  content policy) - byte-identical across slots of one page; nothing from another page.
- Roles: `planner` (brief), `writer`, `reviewer`. Prompt version constants `BRIEF_PROMPT_VERSION = 'brief-v1'`,
  `WRITER_PROMPT_VERSION = 'writer-v1'`, `REVIEWER_PROMPT_VERSION = 'reviewer-v1'`.
- Grounding: never invent quotes, numbers, names or dates absent from the passages; old news (`mustStateDate`) states
  its date explicitly in the text (`Năm 2019, ...` / `Ngày 3/5/2024, ...`) - the guard checks the 4-digit year.
- Source text is never published verbatim (guard `verbatim`); credit is a code-built line `Nguồn: <sourceName>`.
- Images from news sources are never used. AI images are posted as the provider's bytes, never re-encoded (keeps
  their metadata), and the caption gets `image.ai.label`.

## Dark launch

No development flag: `server/src/dev-flags.mjs` does not exist here, and `src/pipeline/**` has no entry point until
T-045 registers the CLI commands. T-033..T-044 merge as unreferenced library code, each with its own tests.

## Already known - do not search again

- `src/pipeline/index.ts` is T-001's placeholder (`export {};`); only T-044 replaces it.
- satori takes a plain-object tree (`{ type: 'div', props: { style, children } }`) - no JSX/React runtime needed;
  fonts must be TTF/OTF/WOFF (not WOFF2). `@resvg/resvg-js`: `new Resvg(svg, { fitTo: { mode: 'width', value } }).render().asPng()`.
- PNG size check: bytes 16..23 of the IHDR chunk are big-endian width and height.
- Requirement 05 builds the DB playbook; here `profilePlaybook(profile)` (T-035) derives one from the profile.
  Requirement 07 builds `run:daily`; do not build it.
