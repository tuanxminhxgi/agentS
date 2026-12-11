---
id: T-015
title: Add scheduled and immediate photo publishing with schedule-window validation and an idempotent posts repository
status: doing
deps: [T-005, T-013]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/meta/schedule.test.ts test/meta/publish.test.ts test/db/posts-repository.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T11:03:21.343Z
complexity: L
tier: heavy
prefer-agent: null
domains: []
risk: medium
touches:
  - src/meta/schedule.ts
  - src/meta/publish.ts
  - src/db/repositories/posts.ts
  - test/meta/schedule.test.ts
  - test/meta/publish.test.ts
  - test/db/posts-repository.test.ts
  - test/fixtures/meta/publish/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-015 · Add scheduled and immediate photo publishing with schedule-window validation and an idempotent posts repository

Area: meta-graph
Depends on: T-005, T-013
File: `src/meta/publish.ts`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
The system posts to ~50 pages with nobody watching, using Facebook's own scheduler so the local machine can be off
at posting time. A crash, a retry or a rerun of the daily job must never publish the same post twice, and a time
Facebook will refuse must be caught before any call. This task is the only code path in the project that creates
Facebook posts.

## Orchestration analysis
1. End goal: `publishPhotoPost()` validates the time window and the image, claims the idempotency key in `posts`,
   uploads the photo unpublished, creates the scheduled (or immediate) feed post, and records the result; the same
   key twice makes one remote post.
2. Subtasks: (a) `schedule.ts` (window check, unix seconds); (b) `src/db/repositories/posts.ts` (claim, mark,
   lookups, status update for T-016); (c) `publish.ts` (`PostStore` port, DB adapter, the publish flow, events);
   (d) fixtures; (e) three tests.
3. Dependencies between subtasks: (a) and (b) are independent; (c) needs both; (e) last.
4. What can run independently or in parallel: runs in parallel with T-014 and T-017 (it takes a
   `PageTokenProvider`, tests use a fake one). T-016 needs the posts repository from here.
5. Expertise and tools: Graph photo + feed endpoints (context pack), multipart `FormData` with a `Blob`, Kysely
   `insertInto ... onConflict(doNothing)`, PostgreSQL unique constraints, failure-mode reasoning about ambiguous writes.
6. Validation: a pure schedule test, a repository test on the test DB, and a publish test on the graph fake that
   counts remote calls per scenario.
   - schedule test (pure, injected `now`): `at` before `now + minLeadMinutes + safetyMarginSeconds` and after
     `now + maxLeadDays` throw `MetaScheduleWindowError` naming both bounds in ISO; the edges are accepted;
     `toUnixSeconds` floors; a `Date` that is invalid is rejected.
   - posts repository test (test DB): `claimPost` twice with the same key returns `created: true` then
     `created: false` with the same row; the same key under another page throws; `markPostRemote` sets
     `fb_post_id`/`status`/`updated_at`; `resetFailedPost` only works on `failed`; `getPostByFbId` is page-scoped.
   - publish test (graph fake + in-memory `PostStore`; the idempotency case also with the DB adapter when the
     test DB is set): scheduled mode makes exactly `POST /{page}/photos` (multipart, `published=false`,
     `temporary=true`) then `POST /{page}/feed` (`published=false`, `scheduled_publish_time` = unix seconds,
     `attached_media` with the photo id, `message` = caption) and returns `status: 'scheduled'`; immediate mode
     sends `published=true` and no time; the second call with the same key makes **zero** calls and returns
     `reused: true`; a key left `pending` throws `MetaPublishInProgressError` with zero calls; a 190 on upload
     marks the row `failed` and a later call with the same key retries; a 500 on `/feed` makes one `/feed` call,
     leaves the row `pending` and records `meta.post.uncertain`; a 613 on `/feed` is retried; a 500 on upload is
     retried; an out-of-window time, a missing file, a GIF and a file over `photo.maxBytes` throw before any
     claim or call; events `meta.post.scheduled` / `meta.post.failed` carry page id, key and error kind but no
     caption text and no token.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/meta/schedule.test.ts test/meta/publish.test.ts test/db/posts-repository.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/meta/schedule.ts`:
  - `export function assertSchedulable(at: Date, now: Date, cfg: MetaConfig['schedule']): void` (throws `MetaScheduleWindowError`)
  - `export function schedulableWindow(now: Date, cfg): { earliest: Date; latest: Date }`
  - `export function toUnixSeconds(d: Date): number`
- `src/db/repositories/posts.ts` (page-scoped, built on `selectForPage`):
  - `export type PostStatus = 'pending' | 'scheduled' | 'published' | 'failed' | 'deleted'`
  - `export interface PostRow { id: string; pageId: PageId; draftId: string | null; idempotencyKey: string; fbPostId: string | null; scheduledAt: Date | null; status: PostStatus; permalink: string | null; createdAt: Date; updatedAt: Date }`
  - `claimPost(db, pageId, p: { idempotencyKey: string; draftId: string | null; scheduledAt: Date | null }): Promise<{ row: PostRow; created: boolean }>`
    (`insert ... on conflict (idempotency_key) do nothing`, then read; a row of another page -> `Error('idempotency key belongs to another page')`)
  - `markPostRemote(db, pageId, id, p: { fbPostId: string; status: 'scheduled' | 'published'; permalink?: string | null }): Promise<void>`
  - `markPostFailed(db, pageId, id): Promise<void>`; `resetFailedPost(db, pageId, id): Promise<boolean>` (`failed` -> `pending`)
  - `getPostByKey(db, pageId, key)`, `getPostByFbId(db, pageId, fbPostId)`: `Promise<PostRow | undefined>`
  - `updatePostRemoteStatus(db, pageId, fbPostId, p: { status: PostStatus; permalink: string | null }): Promise<boolean>` (used by T-016)
- `src/meta/publish.ts`:
  - `export interface PostStore { claim; markRemote; markFailed; resetFailed; updateRemoteStatus; recordEvent(e: NewEvent): Promise<void> }`
    (same shapes as the repository, without `db`); `export function dbPostStore(db: Db): PostStore`;
    `export function memoryPostStore(): PostStore & { rows: PostRow[]; events: NewEvent[] }` (tests and dry runs).
  - `export type PublishMode = { kind: 'scheduled'; at: Date } | { kind: 'now' }`
  - `export interface PublishRequest { pageId: PageId; fbPageId: string; idempotencyKey: string; imagePath: string; caption: string; mode: PublishMode; draftId?: string | null }`
  - `export interface PublishResult { postId: string; fbPostId: string; status: 'scheduled' | 'published'; scheduledAt: Date | null; reused: boolean }`
  - `export interface MetaPublisher { publishPhotoPost(req: PublishRequest): Promise<PublishResult> }`
  - `export function createMetaPublisher(deps: { graph: GraphClient; tokens: PageTokenProvider; store: PostStore; config: MetaConfig; now?: () => Date }): MetaPublisher`
  - Flow and failure rules: exactly as "Retry and write safety" in the context pack. Image check: the file exists,
    starts with the JPEG (`FF D8 FF`) or PNG (`89 50 4E 47`) signature, size <= `photo.maxBytes`; otherwise
    `MetaInvalidRequestError` (code null). Caption: non-empty, <= 63206 chars. Upload retry mode `'safe'`, feed
    `'rate-limit-only'`.
- Assumption (planner): two calls (unpublished photo upload, then a `/feed` post with `attached_media`) instead of
  one `/photos` call with a schedule. Why: the requirement names this flow, and it is Meta's documented way to
  schedule a post whose photo is not published on its own first. Alternatives: `POST /{page}/photos` with
  `published=false` + `scheduled_publish_time` + `caption` in one call.
- Assumption (planner): an ambiguous `/feed` failure leaves the row `pending` and blocks the key. Why: the only way
  to rule out a double post without a reconciler; a later requirement (06 watchdog) can list stuck `pending` rows.
  Alternatives: mark `failed` and allow a retry (risks a duplicate post).
- Assumption (planner): schedule bounds 10 minutes .. 30 days plus a 120 s safety margin, all in config. Why: the
  narrower of the bounds Meta has documented for page posts; the owner's manual post-test confirms them.
  Alternatives: 75 days upper bound.

## Work
- [ ] Write `schedule.ts` and its test.
- [ ] Write `src/db/repositories/posts.ts` and `test/db/posts-repository.test.ts` (`describe.skipIf(!hasTestDb())`).
- [ ] Write `publish.ts`, fixtures `test/fixtures/meta/publish/` (photo id, feed id responses; tiny valid JPEG/PNG
      and a GIF as files or generated in the test into a temp dir), and `test/meta/publish.test.ts`.
- [ ] Run `npm run typecheck`, `npm run lint` and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/meta/schedule.test.ts test/meta/publish.test.ts test/db/posts-repository.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Add a migration or change `schema.ts`; the `posts` columns from T-004 are enough.
- Store or log the caption in events, or any token anywhere.
- Retry the `/feed` call on a transient error, or call `/feed` when the key is already claimed.
- Edit `src/meta/index.ts` or the CLI registry (T-018).

## Handoff log
- planner 2026-12-10: split from requirement 02; the only post-creating code path, so `tier: heavy`. Assumptions:
  upload-then-feed flow; ambiguous `/feed` failures stay `pending`; schedule bounds 10 min..30 days + 120 s margin
  in config. DB tests need `TEST_DATABASE_URL` (Q-002).
- developer 2026-12-11: stopped on a denied command; no code or tests written, no verify line run. Denied:
  `cat src/meta/usage.ts; sed -n 80,105p src/db/migrations/0001_init.sql; sed -n 225,264p src/core/config/app-schema.ts; sed -n 1,80p test/meta/http.test.ts; env | grep -c TEST_DATABASE_URL; cat src/core/ids.ts; cat .claude/agent-queue.config.json; cat tasks/T-015-*.md | sed -n 1,20p`
  The `env` part was only an optional check I added; the task does not need it (DB tests skip when the variable is
  unset), so a rerun that reads files with the Read tool can do the whole task. Left: everything under `## Work`.
  Also denied afterwards: `mktemp` (for the outcome-block file), so `agentq task outcome check` was not run.
- developer 2026-12-11: fixed the red verify by implementing the task (30 tests pass, DB ones included). Beyond the Contract: `resetFailed` takes an optional `{ scheduledAt }` so a retry stores its new time; immediate mode records `meta.post.published`.
  Note for callers: validation runs before the claim, so rerunning an already published key with a now-past time throws `MetaScheduleWindowError` (no call, no duplicate) instead of returning `reused`.
  Denied after all verify lines had passed: `agentq task outcome check --file logs/T-015-outcome.md`. Stopped there; `logs/T-015-outcome.md` is a leftover of mine, not part of the task, and can be deleted.
- qa 2026-12-11: added `test/meta/publish.edge.test.ts` (concurrency, `/feed` failure classes, input bounds); 48 tests pass with none skipped, typecheck and lint exit 0, `tests affected --run` exited 0 with no output. No bugs filed; report in `reports/T-015.qa.json`.
  Decided not a bug: a rerun of a published key with a past time throws `MetaScheduleWindowError` (contract validates before the claim, no call made) - T-018 or later callers should expect it.
  Left: the verifier's run; `logs/T-015-outcome.md` is still staged and is outside `touches` - drop it before merge.
