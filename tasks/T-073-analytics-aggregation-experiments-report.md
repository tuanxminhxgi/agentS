---
id: T-073
title: Add per-page aggregation by attribute, the experiment arm comparison with sample counts, and the markdown analytics report
status: doing
deps: [T-068, T-069, T-070]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/analytics/aggregate.test.ts test/analytics/report.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T06:32:30.144Z
complexity: M
tier: standard
domains: []
touches:
  - src/analytics/aggregate.ts
  - src/analytics/report.ts
  - test/analytics/aggregate.test.ts
  - test/analytics/report.test.ts
  - test/fixtures/analytics/aggregate/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
---

# T-073 · Add per-page aggregation by attribute, the experiment arm comparison with sample counts, and the markdown analytics report

Area: analytics-feedback
Depends on: T-068, T-069, T-070
File: `src/analytics/aggregate.ts`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
The owner and the weekly analyst need one honest summary per page. It should say which formats, hooks, hours,
lengths and templates do better on the page's objective, how each experiment's arms compare, and how many posts
each number rests on, so a lucky single post is not read as a trend.

## Orchestration analysis
1. End goal: `aggregatePage(db, app, profile, now)` returns a `PageAggregates`, and `renderReport(aggregates)`
   returns deterministic markdown for `analytics:report`.
2. Subtasks: (a) per-post values (reach, engagements, engagement rate, objective value); (b) pure
   `aggregateFacts(facts, opts)` by attribute; (c) pure `compareExperiments(facts, playbookExperiments, opts)`;
   (d) followers from snapshots; (e) `aggregatePage` (DB loading + the pure parts); (f) `renderReport`;
   (g) fixtures + tests.
3. Dependencies between subtasks: (a) before (b), (c); (d) independent; (e) after; (f) after the types are fixed;
   (g) last. Against other tasks: needs T-069's `listPostFacts` / `listPageSnapshots` / `latestPlaybook` and T-070's
   `lengthBucket`, `parsePostAttributes`, `objectiveFor`, `playbookFromDocument`.
4. What can run independently or in parallel: parallel with T-072 and T-074. T-075 and T-076 need this.
5. Expertise and tools: plain TypeScript statistics (mean, median - no new dependency), markdown tables, vitest
   (pure cases without a DB; one `withTestDb()` case for `aggregatePage`).
6. Validation:
   - **seeded metrics** (`test/fixtures/analytics/aggregate/facts.json`, 24 posts: 3 formats x 2 hook styles x
     buckets, two arms of `hook-test`, a few without metrics, one deleted, one without attributes):
     - `aggregateFacts` with objective `reach` gives, per `(key, value)`, the expected `n`, `meanObjective` and
       `medianObjective`, taken from fixture `expected.json`, computed by hand.
     - `enough` is false below `minSamples`.
     - Posts without metrics count in `posts.total` but in no mean. A deleted post with metrics counts. A post with
       `attributes: null` counts only in totals.
     - `lengthBucket` comes from `captionChars`.
     - Ordering is deterministic: `ATTRIBUTE_KEYS` order, then `meanObjective` desc, then value asc.
   - `engagement-rate`: object metric values are summed (`{ like: 3, love: 1 }` -> 4) and added to `post_clicks`,
     then divided by reach. Reach 0 or missing -> that post has no rate and counts in no rate mean.
   - `follower-growth` -> `objectiveUsed: 'reach'` for the comparisons. `followers.change7d` / `change28d` come
     from the snapshots (latest minus the value 7/28 days earlier; null when either side is missing).
   - **experiments**: arms `question` (n 6) / `number` (n 4) with `minSamples: 5` -> `enough: false`, `leader: null`,
     both `n` shown. With 6/6, `leader` = the arm with the higher mean and `liftVsFirst` = mean / first-arm mean - 1.
     Posts of an experiment no longer in the playbook are still compared, by `attributes.experiment` name.
     `attribute` comes from the playbook, else `hookStyle`/`format`/`imageTemplate` inferred from the arm values.
   - `aggregatePage` (test DB): it loads the window from `analytics.aggregate.window` and the range
     `[now - lookbackDays, now - WINDOW_HOURS[window]]`, so posts whose window is not due yet are left out. It sets
     `playbookVersion`, and beta's rows never appear.
   - **report**: `renderReport` of the fixture aggregates equals `test/fixtures/analytics/aggregate/report.md`
     byte for byte. It has a header with the page, objective (and "(so sánh theo reach)" when it falls back),
     window, range and post counts; follower lines; one table per attribute key (value | n | objective mean | median
     | reach mean | engagement rate) with `ít dữ liệu` marked when `!enough`; one table per experiment; and the
     playbook version. Numbers are formatted with fixed decimals and no locale dependence. There is no caption,
     article or comment text, because there is none in the input type.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/analytics/aggregate.test.ts test/analytics/report.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/analytics/aggregate.ts`:
  - `export function toPostFact(row): PostFact` (narrows T-069's row with `parsePostAttributes`)
  - `export function postValues(fact: PostFact, metrics: AnalyticsConfig['metrics']): { reach: number | null; engagements: number | null; engagementRate: number | null }`
  - `export function aggregateFacts(facts: PostFact[], opts: { objectiveUsed: 'reach' | 'engagement-rate'; metrics; minSamples: number }): AttributeStat[]`
  - `export function compareExperiments(facts: PostFact[], experiments: { name: string; arms: string[]; attribute?: ExperimentAttribute }[], opts): ExperimentComparison[]`
  - `export async function aggregatePage(db: Db, app: AppConfig, profile: PageProfile & { key: PageId }, now: Date): Promise<PageAggregates>`
- `src/analytics/report.ts`: `export function renderReport(a: PageAggregates, opts?: { generatedAt?: Date }): string`
  (Vietnamese headings, like the digest of T-054).
- Assumption (planner): the comparison shows means, medians and sample counts, with a minimum-sample rule, but no
  significance test. Why: the requirement asks for a "simple experiment comparison ... with sample counts shown".
  With 2 posts per page per day, a test would almost never be significant within weeks, and a p-value would look
  more certain than the data is. Alternatives: Welch's t-test; a Bayesian credible interval.
- Assumption (planner): aggregation uses one window (`7d` by default) and leaves out posts whose window is not due.
  Why: mixing 24 h and 7 d numbers would bias newer posts down. Alternatives: use 24 h for everything (faster, less
  complete).

## Work
- [ ] Write `aggregate.ts` (pure parts first) + `test/analytics/aggregate.test.ts`.
- [ ] Write `report.ts` + `test/analytics/report.test.ts` and the fixtures under `test/fixtures/analytics/aggregate/`.
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/analytics/aggregate.test.ts test/analytics/report.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write SQL here; use the T-069 repositories.
- Read `comment_moderation`, captions or article text.
- Edit `src/analytics/types.ts` (T-068) or `attributes.ts` / `playbook-provider.ts` (T-070).

## Handoff log
- planner 2026-12-11: split from requirement 05; carries "aggregation tests on seeded metrics". Assumptions: means,
  medians and counts without a significance test; one metrics window for comparisons.
- developer 2026-12-12: added `aggregate.ts`, `report.ts`, tests and fixtures; typecheck, lint, the 2 test files (19 pass, none skipped) and query-boundary pass; `tests affected --run` printed nothing and reported no error.
- Decided: `n` = posts with an objective value; a playbook experiment is compared on its own arms only; a tie has no leader; means are rounded to 12 digits so ties are stable; `quote` (format and hook style) is resolved from the posts.
- Left: nothing in scope. Note: config allows `lookbackDays: 7` with window `7d`, which leaves an empty range (as the Contract's range formula implies).
- Denied, all read-only extras (I went on with Read and plain commands instead of stopping): `echo "DB: ${TEST_DATABASE_URL:+set}"`, `printenv TEST_DATABASE_URL | wc -l`, `echo "exit $?"` (each at the end of a compound command).
- Also denied: `agentq task outcome check --file /tmp/T-073-final-message.md`, so the outcome block was not machine-checked.
- qa 2026-12-12: added `test/analytics/aggregate-qa.test.ts` (8 edge cases); with the 2 task files 27 pass, none skipped; typecheck and lint clean; `tests affected --run` printed nothing. Report: `reports/T-073.qa.json`.
- qa decided: ok, no bug filed. The empty range at `lookbackDays: 7` with window `7d` follows the Contract's range formula, so it is not filed as a defect.
- qa left: nothing; no whole suite was run by qa.
