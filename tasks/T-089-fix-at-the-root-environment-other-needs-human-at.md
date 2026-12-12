---
id: T-089
title: "Fix at the root: environment-other — needs human attempt budget exhausted sessions never reached the model check the"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T00:54:47.237Z
complexity: M
touches:
followup-of: []
diagnosis: accepted
pattern: auto
context: null
---

# T-089 · Fix at the root: environment-other — needs human attempt budget exhausted sessions never reached the model check the

File: 

## Goal
Supervisor incidents I-058, I-071, I-076 (3 times, category `environment-other`) had the same signature: "needs human attempt budget exhausted sessions never reached the model check the". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `environment-other — needs human attempt budget exhausted sessions never reached the model check the`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`.claude/agent-queue.config.json:303`): Each of the 21 sessions died on the account's weekly limit before reaching the model (all-zero usage, no cost). The engine counts these as `emptySessions`. Its safety net, `ladderState` in attempts.js, is `emptySessions >= maxSessions + sessions`. With 21 empty, 1 real and maxSessions 20, that is 21 >= 21, so the task is exhausted. Only a `task.env-resumed` event moves `resetAt` and restarts this count. A human `approve` does not write that event, and neither does the limit reset. The ledger shows 7 approve → release → claim → gate cycles. Each ended in under 0.2 s with `attempts.exhausted sessions=1`, and no agent was started. The 21 empty sessions were also spaced 17 minutes apart, which burned the budget while the limit was still active. The engine source is not in this repo. I read it only in a transform cache, so `location` points at the cap that trips (`attempts.maxSessions`) and not at the engine code.

**Evidence (verbatim):**

- `logs/agent-queue/T-018/developer.log`

```text
You've hit your weekly limit · resets 3am (Asia/Ho_Chi_Minh)
```

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-11T19:21:08.747Z release T-018: slot 1: worker exited with code 1: You've hit your weekly limit · resets 3am (Asia/Ho_Chi_Minh) during phase developing — back to todo, worktree kept
```

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-11T19:38:13.717Z T-018 → needs-human: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) · worktree kept at .claude/worktrees/T-018 · commit fa381fb
```

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-12T00:52:35.226Z T-018 → needs-human: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) · worktree kept at .claude/worktrees/T-018 · commit fef52f8
```

**Reproduction:** `ladderState unit test (attempts test file in the engine): events with 1 real developer session, then 21 developer sessions whose agent.end has all-zero usage and no cost, then a human approve (task.transition event=approve) with no task.env-resumed` — asserts: `ladderState(events, 'T-018', {attempts:{maxSessions:20,maxCostUsd:10}}).exhausted` is false after the human approve. Today it is true, with the reason 'attempt budget exhausted (21 sessions never reached the model…)'. That is why the claim gates again at once.

**Proposed contract:** Sessions that never reached the model because of a provider limit must not exhaust the budget. A human approve, or a later limit reset, must restart the empty-session count the way `task.env-resumed` does, so the task runs again. Provider-limit failures should also use a backoff that waits for the 'resets 3am' time, not retry every 17 minutes. The exhaustion message should say that the usage limit, not the task, caused it.

Investigator: 2026-12-12, sonnet, $0.19

## Evidence (verbatim)
- **I-058** · T-018 · escalate-human (high) · Every session hit the account's weekly usage limit, so none reached the model. This is not a code defect. Only a human can raise attempts.maxSessions or maxCostUsd, or wait for the limit to reset. Th…
- **I-071** · T-018 · escalate-human (high) · All 21 sessions died on the account's weekly usage limit, not on a code defect. The attempt budget ran out, and raising attempts.maxSessions or attempts.maxCostUsd is a human decision. The worktree i…
- **I-076** · T-018 · escalate-human (high) · Every attempt died on the account's weekly usage limit before reaching the model, so this is not a code defect. A retry or replan cannot fix it. A human needs to wait for the limit to reset or raise …

## Orchestration analysis
1. End goal:
2. Subtasks:
3. Dependencies between subtasks:
4. Independent / parallel:
5. Expertise / tools:
6. Validation:
7. Done condition (same commands as verify):

## Handoff log
- Created by the conductor (A-095 follow-ups) from . Planner: fill in the analysis and `verify:`.
