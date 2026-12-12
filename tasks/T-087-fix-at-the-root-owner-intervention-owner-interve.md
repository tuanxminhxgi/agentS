---
id: T-087
title: "Fix at the root: owner-intervention — owner-intervention:approve:task:task-stopped"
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

# T-087 · Fix at the root: owner-intervention — owner-intervention:approve:task:task-stopped

File: 

## Goal
A person had to settle T-018 by hand (`approve`, first time for this signature). Why it was blocked: T-018 hit the weekly Claude usage limit. Over about 6 hours, 21 worker sessions exited with code 1 'You've hit your weekly limit' and never reached the model. Each was released back to todo and still counted against attempts.maxSessions (20). The budget ran out, so T-018 went to needs-human, and the limit reset at 3am. Each of the three dashboard approvals only re-ran the same 'attempt budget exhausted' check, because the session count was not reset. The supervisor diagnosed environment-limit and proposed release, but S-062 stayed a proposal for the same reason.

Fix the cause so the queue settles or avoids this itself; the diagnosis below came from the first occurrence.

Recurrence key: `owner-intervention — owner-intervention:approve:task:task-stopped`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`.claude/agent-queue.config.json:303`): Sessions that die on the provider usage limit ('You've hit your weekly limit', exit 1, never reached the model) are counted as attempts. The conductor released T-018 back to todo about every 17 minutes, so 21 limit hits used up attempts.maxSessions=20 without doing any work. The exhausted state then blocks approve and supervisor release, even after the limit resets. The counting code is in the external engine at /opt/Agent Queue Dev/resources/engine, which I cannot read, so the location below is only where the budget is defined in this repo. The fix belongs in the engine's attempt counter.

**Evidence (verbatim):**

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-11T13:18:56.227Z release T-018: slot 1: worker exited with code 1: You've hit your weekly limit · resets 3am (Asia/Ho_Chi_Minh) during phase reviewing — back to todo, worktree kept
```

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-11T19:38:13.717Z T-018 → needs-human: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) · worktree kept at .claude/worktrees/T-018 · commit fa381fb
```

- `logs/agent-queue/T-018/worker.log`

```text
2026-12-12T00:45:33.206Z T-018 → needs-human: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) · worktree kept at .claude/worktrees/T-018 · commit acffb34
```

- `logs/agent-queue/conductor-2026-12-11.out`

```text
supervisor: S-062 stays a proposal — attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit)
```

**Reproduction:** `Engine attempt-budget test (the engine is outside this repo): release a task 21 times with the worker output 'You've hit your weekly limit · resets 3am', with attempts.maxSessions=20.` — asserts: The task stays todo or held until the limit reset, not needs-human with 'attempt budget exhausted'. Usage-limit releases don't add to the session count. A human approve, or a supervisor release after the reset, clears the exhausted state and starts a new attempt.

**Proposed contract:** Don't count sessions that ended on a provider usage limit toward attempts.maxSessions or maxCostUsd. Hold the task until the reset time the limit message gives, then retry. When a human approves, or the supervisor releases a task diagnosed as environment-limit, reset the session count so the task isn't sent straight back to needs-human.

Investigator: 2026-12-12, sonnet, $0.18

## Evidence (verbatim)
- **I-068** · T-018 · approve T-018 after 5.1 h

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
