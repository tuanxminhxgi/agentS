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
diagnosis: accepted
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

## Diagnosis

**Root cause** (`tasks/T-024-fix-at-the-root-owner-intervention-owner-interve.md:7`): One draft the planner cannot finish blocks every later draft. `nextWork` (engine/scripts/planner.mjs:313-335, outside this repository in agent-tools) returns the first not-ready draft by id and never sees the planner holds. `tick` (conductor/tick.mjs:159-179) then drops the planner spawn if that item is held, without trying another. T-024 sorts first, and its session exits 2 and is held as `invalid-config`. The logged planner revisions seen are for T-024, none for T-065, T-066, T-067 or T-071. Those root-fix drafts keep `verify: []`, so after the threshold each becomes `verify-gap`. The held rule is right: they never moved. Unfinished requirements also rank above draft revision, which delays drafts. Not confirmed: why T-024's arguments fail. run.log shows `roles.developer` lacking `kind`, but may be from an older run. `location` is the blocking draft; the code fix belongs in agent-tools.

**Evidence (verbatim):**

- `logs/agent-queue/conductor-2026-12-11.out`

```text
planner (claude opus): revise T-024 — verify is empty · touches is empty (and no File: line) · Orchestration analysis has blank answers to question 1, 2, 3, 4, 5, 6, 7
```

- `logs/agent-queue/conductor-2026-12-11.out`

```text
planner: "revise T-024" held — invalid-config: Planner session arguments could not be built — run `node /opt/Agent Queue Dev/resources/engine/scripts/conductor-exec.mjs claude-args planner` to see why.
```

- `logs/agent-queue/conductor-2026-12-11.out`

```text
supervisor (claude sonnet): held:draft-held:task:verify-gap:T-065:2026-12-10T23:41:04.245Z — draft-held T-065 for 11h14m (verify-gap), 0 task(s) behind
```

- `logs/agent-queue/conductor-2026-12-11.out`

```text
planner (claude opus): revise T-024 — verify is empty · touches is empty (and no File: line) · Orchestration analysis has blank answers to question 1, 2, 3, 4, 5, 6, 7 · attempt 3 of 3
```

**Reproduction:** `In agent-tools, a unit test of `tick` (conductor/tick.mjs): two not-ready drafts T-001 and T-002, no open requirement, and `plannerHeld` holding "revise T-001".` — asserts: The actions include a `spawn-planner` with work "revise T-002". Today there is no `spawn-planner` action at all. A second check: `planner next`, given the same hold, also picks T-002.

**Proposed contract:** A held planner item is skipped, not allowed to stop the lane. `nextWork` takes the set of held work labels and returns the next eligible item, and `tick` and `planner next` pick the same one. A failure that affects every planner session (a broken config) is reported once as such, not as separate held drafts.

Investigator: 2026-12-11, sonnet, $0.40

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
