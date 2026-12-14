---
id: T-024
title: "Fix at the root: owner-intervention — owner-intervention:answer-sync:question:open"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-10T16:14:33.998Z
complexity: M
touches:
followup-of: []
diagnosis: accepted
pattern: auto
context: null
---

# T-024 · Fix at the root: owner-intervention — owner-intervention:answer-sync:question:open

File: 

## Goal
A person had to settle Q-001 by hand (`answer-sync`, first time for this signature). Why it was blocked: Q-001 asked how the developer may install npm packages for T-001. The developer allow-list did not permit `npm install`, and only the owner may change that policy, so T-001 sat in needs-decision and the tasks depending on it could not start. The owner answered A. The recorded wait was about 7 min (15:51 to 15:58Z), not 16 h. Answer A also needs a config edit: `roles` is still {}, so T-001 remained in draft.

Fix the cause so the queue settles or avoids this itself; the diagnosis below came from the first occurrence.

Recurrence key: `owner-intervention — owner-intervention:answer-sync:question:open`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`.claude/agent-queue.config.json:107`): The project config leaves `roles` empty, so the developer role has no permission to run `npm install` or `npm ci`. A greenfield scaffold task that must create package-lock.json therefore cannot be done without an owner decision. Granting the permission at project setup, as an owner-approved change, would have avoided the question.

**Evidence (verbatim):**

- `logs/agent-queue/planner/20261210T224434-1.log`

```text
I split requirement 01 into 11 tasks and filed 4 questions, but nothing can start until you answer **Q-001**. Every task depends on T-001, and T-001 needs `npm install`, which the developer's allow-list refuses.
```

- `logs/agent-queue/planner/20261210T230411-3.log`

```text
**What you need to do:** in `.claude/agent-queue.config.json`, `roles` is still `{}`. Add this:
```

**Reproduction:** `Config check: developer allow-list covers dependency installation (not written or run)` — asserts: When a task's `touches` includes package-lock.json, the developer's effective bash allow-list permits `npm install` and `npm ci`. It fails today because `roles` is {}.

**Proposed contract:** Before the first task that changes dependencies is queued, the owner has either granted the developer `npm install` and `npm ci` or chosen another install route. The queue never grants this permission itself.

Investigator: 2026-12-10, sonnet, $0.17

## Evidence (verbatim)
- **I-001** · no task · answer-sync Q-001 after 16.0 h
- **I-002** · no task · answer-sync Q-003 after 16.0 h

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
