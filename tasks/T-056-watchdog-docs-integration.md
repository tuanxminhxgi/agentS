---
id: T-056
title: Add the watchdog and digest docs and run the full check for requirement 06
status: todo
deps: [T-046, T-047, T-048, T-049, T-050, T-051, T-052, T-053, T-054, T-055]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run
  - grep -q "page:resume" docs/watchdog.md
  - grep -q "audit:score" docs/watchdog.md
  - grep -q "reports/digest" docs/watchdog.md
  - grep -q "spam-scam" docs/watchdog.md
  - grep -q "docs/watchdog.md" README.md
  - agentq task tests affected --run
manual:
  - "After a real day of posting, run `npm run cli -- watchdog:run` and `npm run cli -- digest:build`, open `reports/digest/<yesterday>.md` and read it with a timer: confirm it is readable in under 5 minutes and that every paused page shows a reason you understand."
  - "Score the sampled posts with `npm run cli -- audit:score <postId> <1-5>` and check that the next digest's calibration section shows them."
owner: null
updated: 2026-12-10T16:55:53.720Z
complexity: S
tier: light
domains: []
touches:
  - docs/watchdog.md
  - README.md
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: watchdog
workflow: null
---

# T-056 · Add the watchdog and digest docs and run the full check for requirement 06

Area: watchdog
Depends on: T-046, T-047, T-048, T-049, T-050, T-051, T-052, T-053, T-054, T-055
File: `docs/watchdog.md`
Requirement: `requirements/06-watchdog-digest.md`

## Goal
The owner must know what each breaker watches, why a page was paused, how to resume it, what the digest contains
and how to score posts. This task writes that down and runs the whole suite once requirement 06 is complete
(`npm run check` acceptance criterion), and carries the manual "readable in under 5 minutes" check.

## Orchestration analysis
1. End goal: `docs/watchdog.md` exists and is linked from the README; typecheck, lint and the full test suite pass.
2. Subtasks: (a) read the merged code (`src/watchdog/**`, `src/cli/commands/watchdog.ts`, the `watchdog` config
   block, `0004_watchdog.sql`); (b) write the doc; (c) README link; (d) full check.
3. Dependencies between subtasks: (a) -> (b) -> (c); (d) last. `README.md` is also edited by T-011, T-019, T-030 and
   T-046; this task comes after T-046.
4. What can run independently or in parallel: nothing of requirement 06 (it is the last task).
5. Expertise and tools: reading TypeScript, technical writing, the queue's full-suite run.
6. Validation: the greps prove the key sections exist; `npx vitest run` is the full suite (integrating last task).
   The manual checks are the requirement's "owner reads one real digest in under 5 minutes" criterion and an audit
   round trip.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`; `npx vitest run`; the five
   `grep -q` lines; `agentq task tests affected --run`.

## Contract
- `docs/watchdog.md` sections: Overview (breakers only pause; resuming is the owner's) · Per-page breakers (each rule,
  its config keys and defaults, the data it reads, `insufficient-data`, the resume floor) · Global breaker (rates,
  baseline rule, `meta-auth`, partial runs) · Comment moderation (categories, only `spam-scam` hidden, untrusted-data
  handling, where hidden comments are logged and how to unhide one in Meta Business Suite) · Daily digest (sections,
  `reports/digest/<date>.md`, git-ignored, `--date` = covered day, cost `n/a` and `digest.prices`) · Owner audit
  (sample, `audit:score`, calibration statistics, the lenient list) · Commands (`watchdog:run`, `digest:build`,
  `page:pause`, `page:resume` incl. `--all-global`, `audit:score`; options, output, exit codes) · Events
  (`watchdog.trip`, `watchdog.run`, `watchdog.comment-hidden`, `watchdog.global-resume`, `page.paused`,
  `page.resumed`) · Dependence on requirement 05 (`post_metrics`; reach breaker idle until it lands) · Q-009 (digest
  delivery).
- `README.md`: one line in the docs list linking `docs/watchdog.md`. Nothing else changes there.

## Work
- [ ] Read the merged code listed in subtask (a); document what the code does, not what the task files planned.
- [ ] Write `docs/watchdog.md`; add the README link.
- [ ] Run every verify line.

## Done when (each item checkable by a command)
- [ ] `npx vitest run` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] the five `grep -q` lines exit 0

## Do not
- Change code; a mismatch between code and the planned contract goes in the Handoff log (or a bug file).
- Put real page ids, real comments or secrets in the docs.

## Handoff log
- planner 2026-12-10: final docs + integration task of requirement 06; carries `npm run check` and the manual digest
  read. If Q-009 is answered with a delivery channel, that becomes a new requirement, not a change here.
