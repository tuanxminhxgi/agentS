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
diagnosis: pending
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
