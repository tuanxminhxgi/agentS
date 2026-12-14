---
id: T-086
title: "Measure: time - headline:gateCouldNotRunRate"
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

# T-086 · Measure: time - headline:gateCouldNotRunRate

File: 

## Goal
The time budget raised finding `TB-f7fb077a` on row `headline:gateCouldNotRunRate`. No lever of the catalog covers this row. Add the missing measurement that shows where its time goes.

Recurrence key: `time:headline:gateCouldNotRunRate`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`tasks/T-086-measure-time-headline-gatecouldnotrunrate.md:24`): The logs do not show a cause, and I could not find the code that produces this row. The row `headline:gateCouldNotRunRate` reads 1 against a threshold of 0.3, but it comes from a single long line in logs/agent-queue/improve/time-profile.jsonl (`"gateCouldNotRunRate":1`). That is a measured headline rate, not a log of a stop or a waste. Three things are missing. First, the repository has no `engine/` directory, so the `probe` commands cannot run and the rule that computes `headline:gateCouldNotRunRate` is not in the tree. Second, the name appears in no source file, only in the T-086 task and the improve logs. Third, there are no per-task logs under logs/agent-queue/T-086/. The fixes.jsonl baseline for this key says rate 0 and count 0 over 27 done tasks, which contradicts the profile's value of 1. That points to a mismatch between how the time profile computes the rate and how the fixes baseline does, or to a rate computed over an empty or near-empty sample. I can't confirm that without the engine code. The location below is the task file that states the finding, not a confirmed cause site. The next step is to find or restore the engine's time-budget code, then check how `gateCouldNotRunRate` is derived and which denominator it uses.

**Evidence (verbatim):**

- `logs/agent-queue/improve/fixes.jsonl`

```text
{"id":"T-086","key":"time:headline:gateCouldNotRunRate","baseline":{"rate":0,"count":0,"doneTasks":27,"days":14},"at":"2026-12-11T20:22:05.779Z"}
```

**Reproduction:** `A unit test of the engine's time-profile headline computation, which is not in this repository. Its path is unknown, so I name none.` — asserts: With 27 done tasks and 0 gate-could-not-run events in the window, `gateCouldNotRunRate` is 0 and not 1. When no gate events exist at all, the row is omitted or marked n/a and does not raise a finding against the 0.3 threshold.

**Proposed contract:** The time budget should only raise a `headline:gateCouldNotRunRate` finding when the rate is computed from real gate-run records. The time profile and the fixes baseline should agree on the value. A row with no underlying samples should not count as 1. If the rate is real, a measurement should record which gates could not run and why.

Investigator: 2026-12-11, sonnet, $0.08

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-f7fb077a`
- Rule: `headline`
- Value: 1
- Threshold: 0.3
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
- Created by the time-budget step (T-1347) for finding TB-f7fb077a. Planner: fill in the analysis and `verify:`.
