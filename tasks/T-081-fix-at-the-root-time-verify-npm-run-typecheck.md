---
id: T-081
title: "Fix at the root: time - verify:npm run typecheck"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-11T20:19:41.394Z
complexity: M
touches:
followup-of: []
diagnosis: pending
pattern: auto
context: null
---

# T-081 · Fix at the root: time - verify:npm run typecheck

File: 

## Goal
The time budget raised finding `TB-642a6087` on row `verify:npm run typecheck`. The proposed code lever is `verify-rerun-skip` (effect `skip-rerun-of-green-check`): it must improve `verify:tests affected --run` without making `headline:gateRedRate` or `headline:firstVerifyPassRate` worse.

Recurrence key: `time:verify:npm run typecheck`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-642a6087`
- Rule: `share`
- Value: 0.5896
- Threshold: 0.2
- Previous: none
- Window: 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z
- doneTasks: 27
- Lever: `verify-rerun-skip`
- Effect: `skip-rerun-of-green-check`
- The change must not loosen quality: no removing or weakening a `verify:` command, skipping or deleting tests, bypassing or shortening the full gate's test set, changing `gates.*`, changing autonomy floors, raising `attempts` budgets, or turning off notifications to the owner.

## Orchestration analysis
1. End goal:
2. Subtasks:
3. Dependencies between subtasks:
4. Independent / parallel:
5. Expertise / tools:
6. Validation:
7. Done condition (same commands as verify):

## Handoff log
- Created by the time-budget step (T-1347) for finding TB-642a6087. Planner: fill in the analysis and `verify:`.
