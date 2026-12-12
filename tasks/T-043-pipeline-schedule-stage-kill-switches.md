---
id: T-043
title: Add the schedule stage - global and per-page pause checked right before the Meta call, shadow mode, idempotent slot keys and owner approval
status: doing
deps: [T-005, T-015, T-034]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/schedule.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-12T06:07:34.866Z
complexity: M
tier: heavy
domains: []
touches:
  - src/pipeline/schedule.ts
  - src/pipeline/pause.ts
  - test/pipeline/schedule.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-043 · Add the schedule stage - global and per-page pause checked right before the Meta call, shadow mode, idempotent slot keys and owner approval

Area: content-pipeline
Depends on: T-005, T-015, T-034
File: `src/pipeline/schedule.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
This is the only place where the pipeline creates a Facebook post. It must stop when the owner pauses a page or
everything, keep drafts in the DB while a page is in shadow mode, and never schedule the same slot twice, even when
the daily job runs again or crashes halfway.

## Orchestration analysis
1. End goal: `scheduleSlot(...)` decides `scheduled` / `awaiting-approval` / `paused` / `dropped` / `publish-error`
   for one accepted slot and calls `MetaPublisher.publishPhotoPost` at most once per slot key; `approveSlot(...)`
   does the same for an owner-approved shadow draft.
2. Subtasks: (a) `pause.ts` (`isGloballyPaused`); (b) slot-time check and the in-window shift; (c) `scheduleSlot`;
   (d) `approveSlot`; (e) tests.
3. Dependencies between subtasks: (a), (b) before (c); (d) reuses (c); (e) last.
4. What can run independently or in parallel: parallel with T-035..T-042. T-044 and T-045 call it.
5. Expertise and tools: T-015's publisher and its idempotency rules, `assertSchedulable` / `schedulableWindow`,
   `getPageState`, vitest with `withTestDb()` and a recording fake `MetaPublisher`.
6. Validation (test DB, one page, an `accepted` brief with an accepted draft that has `image_path` and `caption`):
   - `autoPublish: true` -> exactly one `publishPhotoPost` with key `pipeline:<page>:<slotKey>`, `mode.at` = slot time,
     `fbPageId` from the profile, the draft's caption and image; brief `scheduled`. Called again -> no second Meta
     call (brief already `scheduled`); with the brief status reset by hand -> the publisher's `reused: true` path.
   - **shadow**: `autoPublish: false` -> no Meta call, brief `awaiting-approval`.
   - **pause**: `page_state.paused = true` -> no Meta call, outcome `paused`, brief stays `accepted`;
     `pipeline.paused: true` -> same; env `AGENTS_PAUSE=1` -> same; `AGENTS_PAUSE=0` / unset -> not paused. The pause
     state is read after every earlier step, immediately before the call (a fake `getPageState` that flips to paused
     between two calls stops the second).
   - slot time too soon but its window still open -> moved to the earliest schedulable minute (+ up to 5 min seeded
     jitter) and stored on the brief; window over -> brief `dropped` (`slot-missed`), no Meta call.
   - `MetaRateLimitError` / `MetaTransientError` / `MetaPublishInProgressError` -> `publish-error`, brief stays
     `accepted` (next run retries); `MetaAuthError` / `MetaPermissionError` -> `publish-error` with `kind`, same.
   - a draft without `image_path` or `caption` -> `Error` (programming error).
   - `approveSlot` on an `awaiting-approval` brief -> scheduled even though `autoPublish` is false; pauses still apply;
     on a brief in any other status -> typed `NotAwaitingApprovalError`; `at` given -> used instead of the slot time.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/schedule.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/pipeline/pause.ts`: `export function isGloballyPaused(app: AppConfig, env: NodeJS.ProcessEnv): { paused: boolean; reason: string | null }`
  (`pipeline.paused` or `AGENTS_PAUSE === '1'`).
- `src/pipeline/schedule.ts`:
  - `export function slotIdempotencyKey(pageId: PageId, slotKey: string): string` -> `pipeline:<pageId>:<slotKey>`
  - `export interface ScheduleDeps { db: Db; publisher: MetaPublisher; app: AppConfig; env: NodeJS.ProcessEnv; now: () => Date; logger?: Logger; pageState?: typeof getPageState }`
  - `export type ScheduleResult = { outcome: 'scheduled'; fbPostId: string; at: Date; idempotencyKey: string; reused: boolean } | { outcome: 'awaiting-approval' } | { outcome: 'paused'; reason: string } | { outcome: 'dropped'; reason: 'slot-missed' } | { outcome: 'publish-error'; kind: string; message: string }`
  - `export async function scheduleSlot(deps: ScheduleDeps, profile, brief: BriefRow, draft: DraftRow): Promise<ScheduleResult>`
  - `export class NotAwaitingApprovalError extends Error {}`
  - `export async function approveSlot(deps: ScheduleDeps, profile, briefId: string, opts?: { at?: Date }): Promise<ScheduleResult>`
- Order inside `scheduleSlot`: status check -> shadow check -> slot time -> global pause -> page pause -> Meta call.
- Assumption (planner): a slot whose time has passed is moved to the earliest allowed minute only while its posting
  window is still open, otherwise dropped. Why: never back-date and never post outside the page's windows; long batch
  waits should not waste a good draft. Alternatives: always drop a missed slot; move it to the next window.
- Assumption (planner): global pause via `pipeline.paused` in `config/app.yaml` or `AGENTS_PAUSE=1`. Why: the env
  switch works without editing files during an incident. Alternatives: a DB flag.

## Work
- [ ] Write `pause.ts` and `schedule.ts`.
- [ ] Write `test/pipeline/schedule.test.ts` (`describe.skipIf(!hasTestDb())` for DB cases).
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/schedule.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Call Meta from anywhere else in `src/pipeline`, or with `mode: { kind: 'now' }`.
- Change `src/meta/**` or the posts repository (T-015).
- Log or store the caption in events.

## Handoff log
- planner 2026-12-10: split from requirement 04; the only post-creating step of the pipeline, so `tier: heavy`.
  Carries the shadow-mode and pause acceptance at unit level (T-044 repeats them end to end). Assumptions: missed
  slots move inside their window or drop; `AGENTS_PAUSE=1` env switch.
- developer 2026-12-12: added `pause.ts`, `schedule.ts`, `schedule.test.ts`; typecheck, lint, the test (with the test DB) and affected tests pass.
  Crash safety: a post Meta already has, or may have (`posts` row not `failed`), is never moved or dropped; after its time it is recorded from the row, or
  reported `publish-in-progress`. An owner `at` Meta cannot take -> `publish-error` `schedule-window`, not moved. A `scheduled` brief without a post row throws.
  For T-045: approving after the window closed without `--at` drops the slot (per contract). Left open: moved slots ignore `minGapMinutes` and the
  no-shared-minute rule, so after a long wait two slots can land minutes apart or together.
  Denied command: `agentq task outcome check --file logs/T-043-outcome.md` (needs approval), so the outcome block is unchecked; that file is scratch, not part of the change.
- qa 2026-12-12: added `test/pipeline/schedule.qa.test.ts` (retry, lost answer, concurrent runs, interrupted approval, pauses and statuses on approval); it and `schedule.test.ts` pass 51/51 with the test DB.
  typecheck and lint exit 0; `agentq task tests affected --run` exits 0 but prints nothing. No bugs filed; verdict in `reports/T-043.qa.json`.
  Left: verifier runs the `verify:` lines. `logs/T-043-outcome.md` is staged although the note above calls it scratch; check before commit. Slot spacing after a move is not in this contract (see report).
