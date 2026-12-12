---
id: T-070
title: Add post attributes (hour and length buckets, planning attributes, objective per page) and the DB playbook provider that merges the latest version over the profile
status: doing
deps: [T-035, T-068, T-069]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/analytics/attributes.test.ts test/analytics/playbook-provider.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T06:23:14.918Z
complexity: M
tier: standard
domains: []
touches:
  - src/analytics/attributes.ts
  - src/analytics/playbook-provider.ts
  - test/analytics/attributes.test.ts
  - test/analytics/playbook-provider.test.ts
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-070 · Add post attributes (hour and length buckets, planning attributes, objective per page) and the DB playbook provider that merges the latest version over the profile

Area: analytics-feedback
Depends on: T-035, T-068, T-069
File: `src/analytics/attributes.ts`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
Comparisons only work if every post carries the same attribute labels. They must be computed one way, at
planning time. The pipeline also needs a `PlaybookProvider` that returns the page's latest DB playbook. That
playbook must stay inside what the profile allows, so a playbook can steer formats and experiments but can never
widen what a page may do.

## Orchestration analysis
1. End goal: pure attribute functions shared by the pipeline (T-074) and aggregation (T-073), plus
   `dbPlaybookProvider(db, profiles)` implementing the pipeline's `PlaybookProvider`.
2. Subtasks: (a) `hourBucket`, `lengthBucket`, `objectiveFor`; (b) `planningAttributes(pick, playbook, timezone)`;
   (c) `parsePostAttributes(unknown)`; (d) `playbookFromDocument(profile, row)` (merge + clamp); (e)
   `dbPlaybookProvider`; (f) tests.
3. Dependencies between subtasks: (a) before (b); (d) before (e); tests last. Against other tasks: needs
   `profilePlaybook` (T-035), the types and schema (T-068), and `latestPlaybook` (T-069).
4. What can run independently or in parallel: parallel with T-072 (collector). T-074 and T-073 need this.
5. Expertise and tools: `Intl.DateTimeFormat` with a time zone (no fixed offset), zod v4 `safeParse`, the pipeline
   `Playbook` type, vitest with `withTestDb()` for the provider.
6. Validation:
   - buckets: in `Asia/Ho_Chi_Minh` (UTC+7) the UTC times 22:59, 23:00, 03:59, 04:00, 06:59, 07:00, 10:59, 11:00,
     14:59, 15:00 map to `night` / `morning` / `morning` / `midday` / `midday` / `afternoon` / `afternoon` /
     `evening` / `evening` / `late`. Another zone (`Europe/Berlin` across a DST change) uses its own offset.
     `lengthBucket(499)` `short`, `500` `medium`, `999` `medium`, `1000` `long`, `null` -> `null`; characters are
     counted as code points, so a Vietnamese caption with combining marks gets the same bucket as its NFC form.
   - `objectiveFor`: the profile override wins; without one the app default applies.
   - `planningAttributes`: a pick with arm `b` of experiment `hook-test` -> `experiment: 'hook-test'`,
     `experimentArm: 'b'`, `playbookVersion: 3` for playbook version `'3'`; no arm -> both null; profile playbook
     (version null) -> `playbookVersion: null`; `v: 1`. The result passes `parsePostAttributes`.
   - `parsePostAttributes`: `{}` / unknown `v` / wrong types -> `null`, never a throw.
   - **provider** (test DB): no row -> deep-equals `profilePlaybook(profile)`. v1 then v2 stored -> `latest()`
     returns v2 (`version: '2'`), with `notes` = v2's `doMore` lines prefixed `Làm nhiều hơn: ` then the `doLess`
     lines prefixed `Làm ít hơn: `. Other cases:
     - `formats: ['quote']` where the profile allows it -> used; a format outside the profile list -> the
       profile's list kept, and a `warn` is logged once.
     - `timelyShare: null` -> the profile's value.
     - An experiment on `hookStyle` with arms `['question','number']` -> kept; one with an arm the profile does
       not allow -> dropped; more than `analytics.analyst.maxExperiments` -> extra ones dropped.
     - A stored row whose content fails `PlaybookDocumentSchema` -> profile playbook plus a `warn`, never a throw.
     - Beta's `latest()` never returns alpha's playbook. An unknown page id -> `null`.
     - Each `latest()` call reads the DB again (v3 inserted between two calls -> the second returns v3).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/analytics/attributes.test.ts test/analytics/playbook-provider.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/analytics/attributes.ts`:
  - `export function hourBucket(at: Date, timezone: string): HourBucket` (local hour 0-5 night, 6-10 morning, 11-13
    midday, 14-17 afternoon, 18-21 evening, 22-23 late)
  - `export function lengthBucket(chars: number | null): LengthBucket | null` (< 500 short, < 1000 medium, else long)
  - `export function captionChars(caption: string): number` (code points of the NFC form)
  - `export function objectiveFor(app: AppConfig, profile: { analytics?: { objective?: Objective } }): Objective`
  - `export function planningAttributes(pick: { slot: { at: Date }; format; hookStyle; imageTemplate; experimentArm: string | null; article: { timeliness } }, playbook: Playbook, timezone: string): PostAttributes`
    (structural parameter type, so `src/analytics` does not import `src/pipeline/pick.ts`; `experiment` = the
    playbook experiment whose `arms` contain the arm - the first one when several do)
  - `export function parsePostAttributes(value: unknown): PostAttributes | null`
- `src/analytics/playbook-provider.ts`:
  - `export function playbookFromDocument(profile, row: { version: number; content: unknown }, opts: { maxExperiments: number; logger?: Logger }): Playbook`
  - `export function dbPlaybookProvider(db: Db, profiles: LoadedConfig['pages'], app: AppConfig, opts?: { logger?: Logger }): PlaybookProvider`
  - The pipeline `Playbook.experiments` entry is `{ name, arms }`. The experiment's `attribute` is kept on an
    extended object `{ name, arms, attribute }`, which is assignable to the pipeline type. T-074 reads it back
    through `experimentAttribute(playbook, name): ExperimentAttribute | null`, exported here.
- Assumption (planner): hour buckets 0-5 / 6-10 / 11-13 / 14-17 / 18-21 / 22-23 local; length buckets < 500 /
  500-999 / >= 1000 characters. Why: they follow Vietnamese social-media day parts and the pipeline's 300-1500
  caption range (T-033 defaults), so each bucket gets posts. Alternatives: hourly buckets (too few samples per
  bucket); word counts.
- Assumption (planner): `lengthBucket` is not stored at planning time. It is derived from the accepted caption when
  aggregating. Why: the length is only known after writing, and storing it would mean editing the review loop
  (T-042). Alternatives: a planned target length passed to the writer.
- Assumption (planner): a playbook can narrow the profile's lists but never widen them. Out-of-profile values are
  dropped, not errors. Why: the owner's profile is the boundary of what a page may do, and an analyst mistake must
  not stop the pipeline. Alternatives: reject the whole playbook.

## Work
- [ ] Write `attributes.ts` + `test/analytics/attributes.test.ts`.
- [ ] Write `playbook-provider.ts` + `test/analytics/playbook-provider.test.ts` (`describe.skipIf(!hasTestDb())` for the DB cases).
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/analytics/attributes.test.ts test/analytics/playbook-provider.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Edit `src/pipeline/**` (T-074 wires the provider in), `src/analytics/types.ts` or `playbook-schema.ts` (T-068).
- Cache playbooks across `latest()` calls.
- Write SQL here; use the T-069 repositories.

## Handoff log
- planner 2026-12-11: split from requirement 05. Assumptions: the bucket boundaries listed; length bucket derived at
  aggregation; playbooks only narrow the profile's lists.
- developer 2026-12-12: added `src/analytics/attributes.ts`, `playbook-provider.ts` and their tests. typecheck, lint and the two test files pass (47 tests, none skipped); `agentq task tests affected --run` exited 0 with no output.
  Decided: an arm that no experiment holds records `experiment` and `experimentArm` as null; an empty profile list counts as "every value" (as the picker does); one `warn` per merge lists all dropped fields and experiments.
  Denied, not retried: `printenv TEST_DATABASE_URL >/dev/null && echo DB_SET || echo DB_UNSET` (only a check that DB tests would run). Left: T-074 wires the provider in and should pass it a `logger`, otherwise warnings are not logged.
  Also denied, not retried: `agentq task outcome check --file /tmp/T-070-outcome.md`, so the final outcome block was not machine-checked.
- qa 2026-12-12: INCOMPLETE. Read the diff and related source; no defect found by reading, but no test was written or run (`ok: false` in `reports/T-070.qa.json`, no bug filed).
  Denied, so I stopped: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-070 && git diff --cached --stat && git status --short && ls node_modules | wc -l`
  Left: run `npx vitest run test/analytics/attributes.test.ts test/analytics/playbook-provider.test.ts` (with `TEST_DATABASE_URL`) and `agentq task tests affected --run`; typecheck and lint are left to the verifier.
  Edge tests still worth adding: both pages holding stored versions; invalid v2 after valid v1; `format`/`imageTemplate` experiments; `pickArticles` output passed to `planningAttributes`.
