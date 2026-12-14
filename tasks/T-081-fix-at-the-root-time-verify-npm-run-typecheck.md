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
diagnosis: accepted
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

## Diagnosis

**Root cause** (`.claude/agent-queue.config.json:1`): No cause can be established. The records for time:verify:npm run typecheck are empty (0 records, no tasks, no logs named), and the engine sources (engine/scripts/*) are not tracked in this repository, so the rule that classifies a verify command as 'time' waste could not be read or probed. The only typecheck line found in the logs is a passing run (T-028, 5645ms), which shows no stop or waste. Missing: the records or logs that triggered the signature (probably a verify log with a slow or timed-out `npm run typecheck`), and the engine code that computes the 'time:' category and its threshold. Do not build T-081 on this diagnosis; re-run the investigation once the records are populated and the engine is present.

**Evidence (verbatim):**

- `logs/agent-queue/T-028/verifier.log`

```text
✓ npm run typecheck  (5645ms)
```

**Reproduction:** `none: not determinable without the records and engine source` — asserts: Once a log shows a typecheck run flagged as time waste, assert that the engine's time classifier does not flag a verify command whose duration is below its threshold. This is unconfirmed.

**Proposed contract:** Do not create a root-fix task from a signature with zero records. The self-improvement loop should require at least one record and a readable log before asking for a diagnosis.

Investigator: 2026-12-11, sonnet, $0.09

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
