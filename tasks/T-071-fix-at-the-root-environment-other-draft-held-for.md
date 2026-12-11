---
id: T-071
title: "Fix at the root: environment-other — draft held for h m analysis gap task s behind"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-11T01:23:38.518Z
complexity: M
touches:
followup-of: []
diagnosis: pending
pattern: auto
context: null
---

# T-071 · Fix at the root: environment-other — draft held for h m analysis gap task s behind

File: 

## Goal
Supervisor incidents I-022, I-024, I-025 (3 times, category `environment-other`) had the same signature: "draft held for h m analysis gap task s behind". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `environment-other — draft held for h m analysis gap task s behind`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **I-022** · T-034 · escalate-human (medium) · T-034 question 6 has its answer in a list below the colon. analysisGaps (../agent-tools/engine/scripts/doctor.mjs:57-58) reads only the first line, so calls it blank. Add text after that colon (task …
- **I-024** · T-036 · escalate-human (high) · Q6 is filled in, but as bullets under its label. analysisGaps (../agent-tools/engine/scripts/doctor.mjs) reads only the first line, so sees it blank. Still unfixed; T-065 records this. Fix the engine…
- **I-025** · T-037 · escalate-human (high) · False gap: T-037 answers question 6 in bullets under `6. Validation:`, but analysisGaps (agent-tools doctor.mjs:57-58) reads only that first line, so sees it as blank. Fix: add text after that colon,…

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
