---
id: T-079
title: "Fix at the root: held-too-long — draft-held:task:verify-gap"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-11T11:23:36.233Z
complexity: M
touches:
followup-of: []
diagnosis: pending
pattern: auto
context: null
---

# T-079 · Fix at the root: held-too-long — draft-held:task:verify-gap

File: 

## Goal
Supervisor incidents I-009, I-038, I-039, I-040, I-041 (5 times, category `held-too-long`) had the same signature: "draft-held:task:verify-gap". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `held-too-long — draft-held:task:verify-gap`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **I-009** · T-024 · escalate-human (measured) · draft-held T-024 for 7h26m (verify-gap), 0 task(s) behind
- **I-038** · T-065 · escalate-human (measured) · draft-held T-065 for 11h42m (verify-gap), 0 task(s) behind
- **I-039** · T-066 · escalate-human (measured) · draft-held T-066 for 11h42m (verify-gap), 0 task(s) behind
- **I-040** · T-067 · escalate-human (measured) · draft-held T-067 for 11h12m (verify-gap), 0 task(s) behind
- **I-041** · T-071 · escalate-human (measured) · draft-held T-071 for 9h59m (verify-gap), 0 task(s) behind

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
