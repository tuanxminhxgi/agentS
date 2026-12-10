---
id: T-066
title: "Fix at the root: waste:rerun-unchanged — role re run on unchanged input developer"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-10T23:41:04.245Z
complexity: M
touches:
followup-of: []
diagnosis: pending
pattern: auto
context: null
---

# T-066 · Fix at the root: waste:rerun-unchanged — role re run on unchanged input developer

File: 

## Goal
Waste records W-215c74412c, W-7229d366dd, W-375247eb34, W-8a0563d538 (4 times, category `waste:rerun-unchanged`) had the same signature: "role re run on unchanged input developer". Each is time or money the queue spent on work that did not move a task forward. A waste that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the records in `logs/agent-queue/improve/waste.jsonl` (`node engine/scripts/cli.mjs waste` lists them), fix the whole class, and add a check that fails if it returns.

Recurrence key: `waste:rerun-unchanged — role re run on unchanged input developer`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **W-215c74412c** · T-002 · 2026-12-10T17:00:01.618Z
- **W-7229d366dd** · T-003 · 2026-12-10T16:59:39.496Z
- **W-375247eb34** · T-004 · 2026-12-10T16:59:39.451Z
- **W-8a0563d538** · T-020 · 2026-12-10T17:01:56.948Z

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
