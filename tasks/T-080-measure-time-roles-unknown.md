---
id: T-080
title: "Measure: time - roles:(unknown)"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T00:45:30.569Z
complexity: M
touches:
followup-of: []
diagnosis: rejected
pattern: auto
context: null
blocked-on: []
revise-for: [Q-013]
---

# T-080 · Measure: time - roles:(unknown)

File: 

## Goal
The time budget raised finding `TB-0d44b435` on row `roles:(unknown)`. No lever of the catalog covers this row. Add the missing measurement that shows where its time goes.

Recurrence key: `time:roles:(unknown)`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-0d44b435`
- Rule: `share`
- Value: 0.7046
- Threshold: 0.2
- Previous: none
- Window: 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z
- doneTasks: 27
- Lever: `measure`
- Effect: none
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
- Created by the time-budget step (T-1347) for finding TB-0d44b435. Planner: fill in the analysis and `verify:`.
