---
id: T-084
title: "Measure: time - headline:idleSlotHoursWhileReady"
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
diagnosis: accepted
pattern: auto
context: null
---

# T-084 · Measure: time - headline:idleSlotHoursWhileReady

File: 

## Goal
The time budget raised finding `TB-f90bd206` on row `headline:idleSlotHoursWhileReady`. No lever of the catalog covers this row. Add the missing measurement that shows where its time goes.

Recurrence key: `time:headline:idleSlotHoursWhileReady`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`tasks/T-084-measure-time-headline-idleslothourswhileready.md:26`): The logs do not show a cause, and I could not find the engine code that produces this row. The row is a headline metric, not a failure. The time-profile record reports idleSlotHoursWhileReady=37.78796277777778 against a threshold of 0 and lists lever `measure`, meaning no lever covers it. Because the threshold is 0, any non-zero value raises a finding. The profile has no per-slot or per-interval breakdown of when a slot sat idle while a task was ready, so it can't show where the time went. The engine is missing from this checkout: `engine/` does not exist, `node_modules` has no agentq install, and no tracked file outside tasks/ and logs/ contains the string idleSlotHours. I could not read the code that computes the metric, the threshold of 0, or the lever catalog, so I am not naming a code location. The location below is the only tracked file that names the signature, and it is the draft task, not engine code. A real diagnosis needs the engine source (the metric computation, the threshold table, the lever catalog) or per-slot idle intervals in the time profile.

**Evidence (verbatim):**

- `logs/agent-queue/improve/fixes.jsonl`

```text
{"id":"T-084","key":"time:headline:idleSlotHoursWhileReady","baseline":{"rate":0,"count":0,"doneTasks":27,"days":14},"at":"2026-12-11T20:22:05.779Z"}
```

**Reproduction:** `Not determinable without the engine source. I'd expect a unit test of the time-budget step's headline rule that feeds a profile with idleSlotHoursWhileReady > 0.` — asserts: The finding should list a non-`measure` lever, or the profile should carry a per-slot idle breakdown. Today it raises a finding with lever `measure` and no breakdown.

**Proposed contract:** The time profile should break idleSlotHoursWhileReady down by slot and interval, with the task that was ready at the time and the reason no worker took it. Examples of reasons are a lock, a resource limit, the serial lane, a human gate, or a stopped conductor. The headline rule should name a lever for that breakdown instead of repeating `measure`. Whether the threshold of 0 is intended should be a separate decision.

Investigator: 2026-12-11, sonnet, $0.14

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-f90bd206`
- Rule: `headline`
- Value: 37.788
- Threshold: 0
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
- Created by the time-budget step (T-1347) for finding TB-f90bd206. Planner: fill in the analysis and `verify:`.
