---
id: T-093
title: "Fix at the root: owner-intervention — owner-intervention:manual-ok:task:needs-human"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T08:28:39.458Z
complexity: M
touches:
followup-of: []
diagnosis: rejected
pattern: auto
context: null
blocked-on: []
revise-for: [Q-017]
---

# T-093 · Fix at the root: owner-intervention — owner-intervention:manual-ok:task:needs-human

File: 

## Goal
Supervisor incidents I-082, I-101, I-126 (3 times, category `owner-intervention`) had the same signature: "owner-intervention:manual-ok:task:needs-human". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `owner-intervention — owner-intervention:manual-ok:task:needs-human`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **I-082** · T-011 · escalate-human (measured) · manual-ok T-011 after 27 min
- **I-101** · T-019 · escalate-human (measured) · manual-ok T-019 after 11 min
- **I-126** · T-040 · escalate-human (measured) · manual-ok T-040 after 18 min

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
