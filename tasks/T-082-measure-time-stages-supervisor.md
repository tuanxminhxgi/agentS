---
id: T-082
title: "Measure: time - stages:supervisor"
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

# T-082 · Measure: time - stages:supervisor

File: 

## Goal
The time budget raised finding `TB-26391770` on row `stages:supervisor`. No lever of the catalog covers this row. Add the missing measurement that shows where its time goes.

Recurrence key: `time:stages:supervisor`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`tasks/T-082-measure-time-stages-supervisor.md:24`): I could not find the engine code that produces this finding. `engine/` and the time-budget code are not in this repository, so the location below is the task file that describes the finding, not the cause. The recorded numbers show a false alarm, not a slow stage. Row `stages:supervisor` has share 0.4659 against a threshold of 0.2, which flags it. The share is relative to the sum of the `stages` section, and that sum is small: the supervisor stage totals 632,340 ms over 54 runs, with p50 9,117 ms and p90 20,076 ms. That is about 10.5 minutes across a 2.3-day window and 27 done tasks. The other stage rows (prepare, verify, claim) are also a few seconds each, so any one of them would pass 0.2 on share alone. No lever covers `stages:supervisor`, so it falls back to the `measure` lever and drafts a new measure task (T-082). The same fallback also produced TB-0d44b435 (`roles:(unknown)`) and the three headline findings, so it is likely to produce another measure task each window. The likely cause is that the `share` rule has no absolute-time floor and that `measure` has no check for whether the row is already measured. A supervisor model call of about 9 s per run is expected. I did not find the code that applies the rule and did not read it, so treat this as a hypothesis.

**Evidence (verbatim):**

- `logs/agent-queue/improve/time-profile.jsonl`

```text
{"id":"stages:supervisor","section":"stages","key":"supervisor","ms":632340,"share":0.46587083897861165,"n":54,"p50Ms":9117,"p90Ms":20075.7,"costUsd":null,"failedShare":0,"cancelledShare":0,"prevMs":0,"change":null}
```

- `logs/agent-queue/improve/time-profile.jsonl`

```text
{"id":"TB-26391770","row":"stages:supervisor","rule":"share","numbers":{"value":0.46587083897861165,"threshold":0.2,"prev":null},"lever":"measure","refused":null}
```

**Reproduction:** `A unit test for the time-budget finding generator, in a new file such as `engine/test/time-budget.test.mjs`. This path is a guess because the engine source is not visible to me.` — asserts: Given a profile whose `stages` section totals about 1.36e6 ms (about 23 minutes) and where `stages:supervisor` has share 0.4659, p50 9 s and p90 20 s, the generator emits no `share` finding and no `measure` draft. It also asserts that a row that already has a recorded measure task or an earlier finding for the same recurrence key does not get a second draft.

**Proposed contract:** A `share` finding needs both a share above the threshold and an absolute cost: the row's total ms must be above a floor, or its p90 above a few minutes. Rows with no lever should be recorded once as `unmeasured` instead of drafting a new measure task on every window. The recurrence key `time:stages:supervisor` should be closed as `false-positive` in `reports/resolutions.json` if the floor is not added. The fix must not weaken any `verify:` command or the quality gates.

Investigator: 2026-12-11, sonnet, $0.11

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-26391770`
- Rule: `share`
- Value: 0.4659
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
- Created by the time-budget step (T-1347) for finding TB-26391770. Planner: fill in the analysis and `verify:`.
