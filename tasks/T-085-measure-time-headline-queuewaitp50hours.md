---
id: T-085
title: "Measure: time - headline:queueWaitP50Hours"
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

# T-085 · Measure: time - headline:queueWaitP50Hours

File: 

## Goal
The time budget raised finding `TB-e088acfb` on row `headline:queueWaitP50Hours`. No lever of the catalog covers this row. Add the missing measurement that shows where its time goes.

Recurrence key: `time:headline:queueWaitP50Hours`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`logs/agent-queue/improve/time-profile.jsonl:1`): The cause cannot be confirmed from the material available. The engine source (engine/scripts/*, including cli.mjs and the time-budget step) is not in this checkout, so I could not read the rule that raised TB-e088acfb. What the recorded profile does show is that queueWaitP50Hours is 9.56h against a threshold of 2, over 27 done tasks. In the same profile the `waits` list is empty (`"waits":[]`), and the idle-slot headline is 37.8h while tasks were ready. The queue therefore records that tasks waited, but not why. The reasons could be a lock, the serial lane, a human gate (money or migrations), a stopped conductor, or the worker budget. No lever of the catalog maps to a `headline` row, so the finding falls back to `measure`. This matches the empty `waits` breakdown, which is the likely reason this key recurs. The code location below is only where the number is recorded. It is not a confirmed code location for the fault, and I have not guessed an engine file.

**Evidence (verbatim):**

- `logs/agent-queue/improve/time-profile.jsonl`

```text
"headline":{"queueWaitP50Hours":9.559839444444444,"queueWaitP90Hours":19.228578333333335,"leadTimeP50Hours":0.08500305555555555,"prevLeadTimeP50Hours":null,"firstVerifyPassRate":1,"verifyRunsPerTask":1,"idleSlotHoursWhileReady":37
```

- `logs/agent-queue/improve/time-profile.jsonl`

```text
"waits":[]},"headline":{"queueWaitP50Hours":9.559839444444444
```

**Reproduction:** `A unit test of the time-budget step's headline rule (engine source not present in this checkout, so the file name is unknown). It would feed a profile with queueWaitP50Hours=9.56 and an empty `waits` list.` — asserts: The profile must carry a per-task wait breakdown (ready-since, picked-at and the blocking reason: lock, serial lane, human gate, stopped conductor, slot limit). The headline finding must name a lever for that breakdown. Today `waits` is `[]` and the finding is raised with lever `measure` and no breakdown.

**Proposed contract:** The time profile should split queueWait into intervals per task. Each interval should have a reason (waiting for a human gate, serial lane or lock, no free slot, conductor not running). The headline rule should then point at a lever for the dominant reason instead of the generic `measure`. Whether the threshold of 2h is right for tasks that wait on a human gate should be decided separately. The engine source must be available to the investigator to confirm the exact code location.

Investigator: 2026-12-11, sonnet, $0.11

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-e088acfb`
- Rule: `headline`
- Value: 9.5598
- Threshold: 2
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
- Created by the time-budget step (T-1347) for finding TB-e088acfb. Planner: fill in the analysis and `verify:`.
