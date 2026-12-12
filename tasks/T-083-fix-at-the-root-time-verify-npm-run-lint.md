---
id: T-083
title: "Fix at the root: time - verify:npm run lint"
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

# T-083 · Fix at the root: time - verify:npm run lint

File: 

## Goal
The time budget raised finding `TB-2539f114` on row `verify:npm run lint`. The proposed code lever is `verify-rerun-skip` (effect `skip-rerun-of-green-check`): it must improve `verify:tests affected --run` without making `headline:gateRedRate` or `headline:firstVerifyPassRate` worse.

Recurrence key: `time:verify:npm run lint`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`tasks/T-083-fix-at-the-root-time-verify-npm-run-lint.md:38`): Not a real waste; this is a false positive from the time-budget 'share' rule. The row verify:npm run lint has ms=72844 over n=27 runs (p50 2.8 s, failedShare 0). doneTasks is also 27, so lint ran once per finished task. There is no rerun of a green check, so the proposed lever verify-rerun-skip / skip-rerun-of-green-check has nothing to skip, and its target row (verify:tests affected --run) has nothing to do with lint. The 0.304 share is measured only inside the verify section. That section totals about 240 s (72844/0.3041) over a 2.5-day window, so lint is about 73 s in total. The 'share' rule (threshold 0.2) has no absolute floor and no rerun check. In a small section, one of its five rows will always cross 0.2: typecheck is at 0.59 (T-081) and lint at 0.30 (T-083). What is missing: the engine source (engine/scripts/..., time-budget / time-rows) is not in this checkout, and engine/scripts/cli.mjs does not exist. So the engine line that applies the rule cannot be cited. The location below is the draft that records the finding.

**Evidence (verbatim):**

- `logs/agent-queue/improve/time-profile.jsonl`

```text
"id":"verify:npm run lint","section":"verify","key":"npm run lint","ms":72844,"share":0.30410714136615263,"n":27,"p50Ms":2847,"p90Ms":3750.0000000000005,"costUsd":null,"failedShare":0,"cancelledShare":null,"prevMs":0,"change":null}
```

- `logs/agent-queue/events.jsonl`

```text
{"schemaVersion":1,"ts":"2026-12-11T20:19:41.499Z","type":"followup.created","runId":"run-mxivbaoa-7634c1d7","agentId":"agt-mxivbaoa-799d45be","taskId":"T-083","from":"time:verify:npm run lint","count":1,"file":"tasks/T-083-fix-at-the-root-time-verify-npm-run-lint.md"}
```

**Reproduction:** `time-budget test (engine, file not present in this checkout): 'share rule ignores small verify sections and single-run commands'` — asserts: Input: a verify section whose rows are typecheck ms 141240, lint ms 72844, vitest ms 16111, tests-affected ms 4707 and npm-ls ms 4632, each with n equal to doneTasks=27 and failedShare 0. The time-budget step should raise no 'share' finding and no verify-rerun-skip lever for the lint or typecheck rows. Today it raises TB-2539f114 (lint, share 0.3041 > 0.2) because the share is computed within the section only, with no absolute-ms floor and no check that runs-per-task is above 1.

**Proposed contract:** The 'share' rule should fire only if the row's absolute time also passes a floor. That floor can be a minimum ms per window or a share of total wall-clock time across all sections, not just within its own section. The verify-rerun-skip lever should be proposed only when the row shows reruns (n > done tasks, or repeated green runs of the same command per task). T-083 and T-081 should be recorded as false-positive in reports/resolutions.json, not fixed in code.

Investigator: 2026-12-11, opus, $0.24

## Evidence (verbatim)
- Time profile of 2026-12-09T13:38:32.200Z to 2026-12-11T20:19:41.394Z (`logs/agent-queue/improve/time-profile.jsonl`).

## Baseline
- Finding: `TB-2539f114`
- Rule: `share`
- Value: 0.3041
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
- Created by the time-budget step (T-1347) for finding TB-2539f114. Planner: fill in the analysis and `verify:`.
