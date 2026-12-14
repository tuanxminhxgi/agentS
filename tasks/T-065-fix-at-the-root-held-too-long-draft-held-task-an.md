---
id: T-065
title: "Fix at the root: held-too-long — draft-held:task:analysis-gap"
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
diagnosis: accepted
pattern: auto
context: null
---

# T-065 · Fix at the root: held-too-long — draft-held:task:analysis-gap

File: 

## Goal
Supervisor incidents I-010, I-011, I-012, I-013, I-014, I-015, I-016, I-017, I-018, I-019 (10 times, category `held-too-long`) had the same signature: "draft-held:task:analysis-gap". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `held-too-long — draft-held:task:analysis-gap`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`tasks/T-034-pipeline-migration-repositories.md:59`): The draft-readiness check reads only the first physical line of each numbered analysis answer. In ../agent-tools/engine/scripts/doctor.mjs:57-59, `analysisGaps` takes the line starting `6.`, strips everything up to the first colon and calls an empty rest blank. The planner wrote question 6 as `6. Validation ...:` with the answer as an indented bullet list below, in all ten tasks T-034..T-043. So `isReady` refused filled-in drafts (planner.mjs:219-221), `planner sync` left them `draft`, and triage classed them `draft-held:task:analysis-gap` (triage/held.mjs:55). Fix: read each answer up to the next numbered item. The engine is outside this repository, so `location` points to the triggering input here; the code fix and its test belong in agent-tools.

**Evidence (verbatim):**

- `logs/agent-queue/planner/run.log`

```text
… T-034: Orchestration analysis has blank answers to question 6
```

- `logs/agent-queue/planner/run.log`

```text
… T-041: Orchestration analysis has blank answers to question 6
```

- `logs/agent-queue/planner/run.log`

```text
… T-043: Orchestration analysis has blank answers to question 6
```

- `logs/agent-queue/conductor.out.log`

```text
triage: held-too-long T-034 — incident (TR-004)
```

**Reproduction:** `In agent-tools, a unit test of `analysisGaps` (engine/scripts/doctor.mjs).` — asserts: For a body with all seven items, where item 6 is `6. Validation (test DB):` followed by indented `- ...` lines and then `7. Done condition: npm test`, the result is []. Today it is [6]. An item 6 with nothing before item 7 or the next heading must still give [6].

**Proposed contract:** An analysis answer is all the text from its number up to the next numbered item or the end of the section, including wrapped lines and nested lists. It is blank only if nothing follows the question label in that whole span.

Investigator: 2026-12-10, sonnet, $0.34

## Evidence (verbatim)
- **I-010** · T-041 · escalate-human (measured) · draft-held T-041 for 7h01m (analysis-gap), 0 task(s) behind
- **I-011** · T-034 · escalate-human (measured) · draft-held T-034 for 6h57m (analysis-gap), 19 task(s) behind
- **I-012** · T-035 · escalate-human (measured) · draft-held T-035 for 6h57m (analysis-gap), 14 task(s) behind
- **I-013** · T-036 · escalate-human (measured) · draft-held T-036 for 6h57m (analysis-gap), 13 task(s) behind
- **I-014** · T-037 · escalate-human (measured) · draft-held T-037 for 6h57m (analysis-gap), 14 task(s) behind
- **I-015** · T-038 · escalate-human (measured) · draft-held T-038 for 6h57m (analysis-gap), 14 task(s) behind
- **I-016** · T-039 · escalate-human (measured) · draft-held T-039 for 6h57m (analysis-gap), 14 task(s) behind
- **I-017** · T-040 · escalate-human (measured) · draft-held T-040 for 6h57m (analysis-gap), 14 task(s) behind
- **I-018** · T-042 · escalate-human (measured) · draft-held T-042 for 6h57m (analysis-gap), 13 task(s) behind
- **I-019** · T-043 · escalate-human (measured) · draft-held T-043 for 6h57m (analysis-gap), 14 task(s) behind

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
