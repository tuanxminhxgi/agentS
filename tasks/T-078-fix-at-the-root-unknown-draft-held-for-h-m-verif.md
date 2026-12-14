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
diagnosis: accepted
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

## Diagnosis

**Root cause** (`tasks/T-024-fix-at-the-root-owner-intervention-owner-interve.md:7`): The engine is outside this repo (../agent-tools), so `location` is the input here that triggers it. Planner work is one slot: engine/scripts/conductor/tick.mjs:159 takes only nextWork()'s first item, and line 179 spawns nothing if that item is held. nextWork (planner.mjs:313-335) puts requirements before unready drafts, then takes the lowest id, and cannot skip held work. So T-024 (verify: [], diagnosis accepted) heads the draft queue. When 'revise T-024' is held, later drafts are never offered to the planner, and the supervisor reports each as verify-gap. The logged hold reason is invalid-config, which may also stop other planner sessions. Fixing it alone leaves the head-of-queue block for any held item. The logs do not show what delayed these drafts before the 'revise T-024' hold; a requirement held for invalid-config is one earlier instance of a hold. T-065, T-066 and T-071 may also stay unready afterwards, since their fixes belong outside this repo.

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

- `logs/agent-queue/conductor.out.log`

```text
planner: "requirement requirements/06-watchdog-digest.md" held — invalid-config: Planner session arguments could not be built — run `node /home/martin/Desktop/project/agent-tools/engine/scripts/conductor-exec.mjs claude-args planner` to see why.
```

**Reproduction:** `In agent-tools, a unit test of the conductor tick (engine/scripts/conductor/tick.mjs)` — asserts: Given two unready drafts T-024 and T-065, no open requirement, and plannerHeld containing 'revise T-024', the tick emits spawn-planner for 'revise T-065' and still reports the T-024 hold. Today it emits no spawn-planner.

**Proposed contract:** A held planner item is skipped, not waited on: the conductor takes the next eligible requirement or draft and keeps showing the held item with its cause. A failure that affects every planner session, such as arguments that cannot be built, is reported once as a lane-wide stop rather than as ageing verify-gaps on individual drafts.

Investigator: 2026-12-11, sonnet, $0.32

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
