---
id: T-061
title: Add the daily-runner end-to-end acceptance tests on 3 fixture pages - full run, re-run, crash after review, lock, failing page, dry-run, catch-up
status: todo
deps: [T-059, T-060]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/runner/daily-e2e.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-10T17:03:48.101Z
complexity: L
tier: heavy
domains: []
touches:
  - test/runner/daily-e2e.test.ts
  - test/fixtures/runner/e2e/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-061 · Add the daily-runner end-to-end acceptance tests on 3 fixture pages - full run, re-run, crash after review, lock, failing page, dry-run, catch-up

Area: daily-runner
Depends on: T-059, T-060
File: `test/runner/daily-e2e.test.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
The requirement's acceptance criteria are about the real modules working together under `runDaily`: nothing is
scheduled twice, a crash resumes with exactly the missing posts, and a dry run never writes to Meta. Unit tests with
fake stages (T-060) cannot show that; this task proves it with the real stage code and fake edges.

## Orchestration analysis
1. End goal: one test file runs `runDaily` + `createDefaultStages` against the test DB with fake fetch, scripted
   fake LLM, fake Meta and a fake analytics collector, and covers every acceptance case of the requirement.
2. Subtasks: (a) fixture config for 3 pages; (b) fixture news site + route table; (c) scripted LLM replies (triage,
   brief, writer, reviewer); (d) fake Meta graph / publisher, managed pages, empty comment lists; (e) the harness
   that builds deps (one `now`, temp lock path, temp `cwd`); (f) the cases.
3. Dependencies between subtasks: (a)-(d) independent; (e) after them; (f) last.
4. What can run independently or in parallel: parallel with T-062 and T-063 (no shared files).
5. Expertise and tools: the fixtures and scripts of T-044 (`test/fixtures/pipeline/run/**`) and T-028/T-029
   (`test/fixtures/ingest/**`) as models - copy what is needed into `test/fixtures/runner/e2e/`, never edit theirs;
   `FakeLlmGateway`, `SequentialBatchGateway`, `createMetaPublisher` with the T-013 graph fake + `dbPostStore(db)`
   (preferred, so idempotency is the real one) or a recording `MetaPublisher`; `acquireRunLock` with a temp path;
   vitest with `withTestDb()`.
6. Validation (`describe.skipIf(!hasTestDb())`; pages `alpha-news` (2 posts/day), `beta-tech` (1), `gamma-sport`
   (1), all `autoPublish: true`; `now` = 05:30 local on day D unless stated):
   - **full run**: report `ok: true`; 4 publish calls with 4 distinct idempotency keys and slot times on D, each
     after `now`; `run.daily.start`, one `run.stage` per stage outcome and one `run.daily.end` in `events`; the fake
     analytics collector was called once with `now`; the digest file for D-1 exists under the temp `cwd`.
   - **re-run** (same `now` + 10 min): 0 publish calls, 0 writer/reviewer/brief LLM calls, no new `posts` rows,
     report `ok: true`.
   - **crash after the review stage**: first run with a publisher that throws `new Error('simulated crash')` on
     alpha's first publish -> alpha has accepted drafts with reviews and images and no `posts` row; beta and gamma
     are scheduled. Second run with a working publisher -> exactly alpha's 2 missing posts are published (2 calls,
     alpha's keys), 0 calls for beta/gamma, 0 writer/reviewer LLM calls (reviews reused). Total distinct keys over
     both runs = 4.
   - **one page throwing**: an `impl.runPipelineForPage` wrapper that throws for `beta-tech` and delegates otherwise
     -> alpha and gamma are scheduled, beta's pipeline outcome `failed`, `run.daily.end.ok === false`.
   - **lock**: run 1 blocks inside its watchdog stage (a deferred promise); run 2 with the same lock path rejects with
     `RunLockHeldError` and writes no event and calls no stage; after run 1 finishes, run 3 succeeds.
   - **dry-run**: 0 write requests reached the Meta graph fake (no POST at all) and `meta()` was never called; the
     real batch gateway spy got 0 `submitBatch`; drafts exist with briefs `awaiting-approval`; no page was paused
     even with a seeded scheduling-failure trip condition.
   - **catch-up**: `now` = 14:00 local on D with alpha's windows 07:00-09:00 and 18:00-21:00 -> only the 18:00-21:00
     slot is published; no publish call has `at <= now`; the fake analytics collector receives `now` (the overdue
     collection is the collector's job, see the context pack contract).
   - **global pause**: `AGENTS_PAUSE=1` -> 0 publish calls and 0 brief/writer/reviewer LLM calls; ingest and digest
     still ran.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/runner/daily-e2e.test.ts`; `agentq task tests affected --run`.

## Contract
- Test-only task: no file under `src/` changes. If a case fails because of a bug in `src/**`, write the failing
  case, the verbatim error and the suspected file in the Handoff log (or a bug file) instead of changing `src/`.
- Fixture content (news text, page names) is invented and Vietnamese-looking; no real outlet's text.
- Assumption (planner): "crash after the review stage" is simulated by a publisher that throws a plain `Error` on the
  first publish, after briefs, drafts, reviews and images are stored. Why: the review results are then in the DB and
  only scheduling is missing, which is exactly the state a process crash at that point leaves; killing a child
  process would make the test slow and flaky. Alternatives: spawn the CLI and kill it.

## Work
- [ ] Write the fixtures under `test/fixtures/runner/e2e/` and the harness at the top of the test file.
- [ ] Write the eight cases.
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/runner/daily-e2e.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Edit anything under `src/` or another area's fixtures.
- Touch the network, a real model or a real Meta call.
- Weaken a case to make it pass; a red case with a clear Handoff log entry is the correct result when `src/` has a bug.

## Handoff log
- planner 2026-12-11: carries the acceptance criteria of requirement 07 with the real stage modules. Assumption:
  the crash is simulated by a throwing publisher after review.
