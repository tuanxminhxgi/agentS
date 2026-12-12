---
id: T-091
title: "Fix at the root: unknown — task is todo"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T05:16:17.649Z
complexity: M
touches:
followup-of: []
diagnosis: rejected
pattern: auto
context: null
blocked-on: []
revise-for: [Q-016]
---

# T-091 · Fix at the root: unknown — task is todo

File: 

## Goal
Supervisor incidents I-103, I-104, I-105 (3 times, category `unknown`) had the same signature: "task is todo". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `unknown — task is todo`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **I-103** · T-024 · escalate-human (low) · The packet shows an open answer-sync question for the owner, but it lists no recommendation. The task has no verify command and no stop event, so it can't finish by itself. A human has to answer.
- **I-104** · T-065 · escalate-human (low) · The task has no verify command and its analysis is empty. No stop event is recorded, so the packet doesn't show the cause. A human or planner must fill in the analysis and verify.
- **I-105** · T-066 · escalate-human (low) · The task has no verify command and its analysis is empty. No stop event is recorded, so the packet doesn't show the cause. A human or planner must supply the analysis and verify.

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
