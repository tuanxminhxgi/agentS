---
id: T-088
title: "Fix at the root: owner-intervention — owner-intervention:approve:task:needs-human"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T00:47:02.784Z
complexity: M
touches:
followup-of: []
diagnosis: accepted
pattern: auto
context: null
---

# T-088 · Fix at the root: owner-intervention — owner-intervention:approve:task:needs-human

File: 

## Goal
A person had to settle T-018 by hand (`approve`, first time for this signature). Why it was blocked: T-018 was parked at needs-human by an exhausted attempt budget: 21 worker sessions hit the weekly usage limit ('resets 3am') and never reached the model, and that count was kept. Each approve moved the task to todo, but the next claim re-gated it within ~20 ms (attempts.exhausted, no session run). The approvals therefore did not unblock it, and the supervisor's 'release' was refused for the same reason.

Fix the cause so the queue settles or avoids this itself; the diagnosis below came from the first occurrence.

Recurrence key: `owner-intervention — owner-intervention:approve:task:needs-human`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`.claude/agent-queue.config.json:303`): Sessions that failed on the provider usage limit and never reached the model count against attempts.maxSessions (config value 20). The count is not cleared when the limit resets (3am ICT, before the 00:45Z approvals) or when a human approves. After approve, the claim re-checks the budget and re-gates at once. The supervisor diagnosed environment-limit with action release, and that was refused by the same budget. The code that counts and checks the budget is not in this repo, so the location is the config value that sets the threshold, not the counting code.

**Evidence (verbatim):**

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-11T19:21:08.747Z release T-018: slot 1: worker exited with code 1: You've hit your weekly limit · resets 3am (Asia/Ho_Chi_Minh) during phase developing — back to todo, worktree kept
```

- `logs/agent-queue/autopilot-unstick.jsonl`

```text
{"at":"2026-12-12T00:45:34.491Z","kind":"task","id":"T-018","step":"exhausted","ok":false,"detail":"attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit)"}
```

- `logs/agent-queue/T-018/qa.log`

```text
You've hit your weekly limit · resets 3am (Asia/Ho_Chi_Minh)
```

**Reproduction:** `A scheduler/attempts unit test (name not verifiable, since the engine tests are not in this repo): a task with 21 recorded sessions that all failed on the provider usage limit, then an owner approve after the limit window has passed.` — asserts: After the approve, the claim starts a real session. Today it re-emits attempts.exhausted and moves the task back to needs-human without running one.

**Proposed contract:** Sessions that never reached the model because of a provider limit should not count toward maxSessions or maxCostUsd. If they are still counted, a human approve (or a limit reset) should reset the budget window so the task actually runs, and a release the supervisor recommends should not be refused by the same budget.

Investigator: 2026-12-12, sonnet, $0.25

## Evidence (verbatim)
- **I-069** · T-018 · approve T-018 after under 1 min
- **I-070** · T-018 · approve T-018 after under 1 min

## Orchestration analysis
1. End goal:
2. Subtasks:
3. Dependencies between subtasks:
4. Independent / parallel:
5. Expertise / tools:
6. Validation:
7. Done condition (same commands as verify):

## Handoff log
- Created by the first-occurrence investigation of an owner intervention (the diagnosis is already in the Goal section).
