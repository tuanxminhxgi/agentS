---
id: T-067
title: "Fix at the root: owner-intervention — owner-intervention:hand-edit:task:other"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-11T00:11:06.482Z
complexity: M
touches:
followup-of: []
diagnosis: pending
pattern: auto
context: null
---

# T-067 · Fix at the root: owner-intervention — owner-intervention:hand-edit:task:other

File: 

## Goal
Supervisor incidents I-003, I-020, I-021 (3 times, category `owner-intervention`) had the same signature: "owner-intervention:hand-edit:task:other". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `owner-intervention — owner-intervention:hand-edit:task:other`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **I-003** · T-010 · escalate-human (measured) · hand-edit T-010 after under 1 min
- **I-020** · T-028 · escalate-human (measured) · hand-edit T-028 after under 1 min
- **I-021** · T-030 · escalate-human (measured) · hand-edit T-030 after under 1 min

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
