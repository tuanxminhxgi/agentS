---
id: T-078
title: "Fix at the root: unknown — draft held for h m verify gap task s behind"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-11T10:56:16.278Z
complexity: M
touches:
followup-of: []
diagnosis: pending
pattern: auto
context: null
---

# T-078 · Fix at the root: unknown — draft held for h m verify gap task s behind

File: 

## Goal
Supervisor incidents I-032, I-033, I-034 (3 times, category `unknown`) had the same signature: "draft held for h m verify gap task s behind". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `unknown — draft held for h m verify gap task s behind`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **I-032** · T-024 · escalate-human (medium) · T-024 is a draft with no verify or touches. Its file asks for an owner-granted developer npm install/ci permission; the config now grants only npm view. Owner: grant it and add touches and a verify c…
- **I-033** · T-066 · escalate-human (low) · T-066 is a draft with no verify commands or touches, and no listed action can plan it. The task file's accepted diagnosis puts the fix in agent-tools (engine/templates/agent-developer.md), outside th…
- **I-034** · T-065 · escalate-human (medium) · T-065 is a draft with no `verify:` or `touches`. Its Diagnosis puts the code fix and test in agent-tools, outside this repo, which may be why none was added (inference). Fix `analysisGaps` there and …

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
