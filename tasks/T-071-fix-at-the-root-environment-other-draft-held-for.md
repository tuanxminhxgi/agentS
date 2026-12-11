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
diagnosis: accepted
pattern: auto
context: null
---

# T-071 · Fix at the root: environment-other — draft held for h m analysis gap task s behind

File: 

## Goal
Supervisor incidents I-022, I-024, I-025 (3 times, category `environment-other`) had the same signature: "draft held for h m analysis gap task s behind". Each was diagnosed and handled, but a stop that keeps coming back needs its cause fixed, not its symptom. Find the root cause from the incident records in `tasks/_incidents/`, fix the whole class, and add a check that fails if it returns.

Recurrence key: `environment-other — draft held for h m analysis gap task s behind`
Also covers: `unknown — draft held for h m analysis gap task s behind`

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Diagnosis

**Root cause** (`tasks/T-034-pipeline-migration-repositories.md:59`): This is the same cause T-065 already diagnosed. It is filed under a second category (environment-other instead of held-too-long), so the queue counted it as a new signature. The check that decides whether a draft is ready reads only the first line of each numbered analysis answer. analysisGaps in ../agent-tools/engine/scripts/doctor.mjs:57-59 takes the line that starts with `6.`, removes everything up to the first colon, and treats an empty remainder as a blank answer. The planner wrote question 6 as a label ending in a colon, for example `6. Validation (test DB, ...):`, and put the real answer in an indented bullet list below it. Every task here (T-034..T-043) does this. So isReady rejects drafts that are actually filled in, `planner sync` leaves them in `draft`, and triage flags them again as draft-held:task:analysis-gap every cycle. The supervisor spent about $0.80 on 8 escalations for a false gap. The engine is outside this repository, so `location` points to an input here that triggers the bug. The code fix belongs in agent-tools doctor.mjs analysisGaps. T-071 should be merged into T-065 and not fixed separately.

**Evidence (verbatim):**

- `logs/agent-queue/planner/run.log`

```text
… T-034: Orchestration analysis has blank answers to question 6
```

- `logs/agent-queue/planner/run.log`

```text
… T-043: Orchestration analysis has blank answers to question 6
```

- `logs/agent-queue/conductor.out.log`

```text
supervisor (claude sonnet): held:draft-held:task:analysis-gap:T-034:2026-12-10T16:43:28.000Z — draft-held T-034 for 8h39m (analysis-gap), 19 task(s) behind
```

- `logs/agent-queue/conductor.out.log`

```text
supervisor (claude sonnet): held:draft-held:task:analysis-gap:T-043:2026-12-10T16:43:28.000Z — draft-held T-043 for 8h41m (analysis-gap), 14 task(s) behind
```

**Reproduction:** `In agent-tools: a unit test of analysisGaps (engine/scripts/doctor.mjs), plus a check in the improve loop that a signature's recurrence key is not grouped by category` — asserts: Body: items 1-7 all present, with item 6 written as `6. Validation (test DB):` and followed by indented `- ...` lines before `7. Done condition: npm test`. analysisGaps must return []; today it returns [6]. Item 6 with nothing before item 7 must still return [6]. Separately: the draft-held:task:analysis-gap incidents filed as held-too-long and as environment-other must produce one root-fix task, not two (T-065 and T-071).

**Proposed contract:** An analysis answer is all the text from its number up to the next numbered item or the end of the section. That includes wrapped lines and nested lists. It counts as blank only if nothing follows the question label anywhere in that span. If incidents have the same draft-held trigger key, the improve loop should treat them as one recurring signature whatever category the supervisor gave them. While a root fix is still open, it should not draft a second one.

Investigator: 2026-12-11, opus, $0.26

## Evidence (verbatim)
- **I-022** · T-034 · escalate-human (medium) · T-034 question 6 has its answer in a list below the colon. analysisGaps (../agent-tools/engine/scripts/doctor.mjs:57-58) reads only the first line, so calls it blank. Add text after that colon (task …
- **I-024** · T-036 · escalate-human (high) · Q6 is filled in, but as bullets under its label. analysisGaps (../agent-tools/engine/scripts/doctor.mjs) reads only the first line, so sees it blank. Still unfixed; T-065 records this. Fix the engine…
- **I-025** · T-037 · escalate-human (high) · False gap: T-037 answers question 6 in bullets under `6. Validation:`, but analysisGaps (agent-tools doctor.mjs:57-58) reads only that first line, so sees it as blank. Fix: add text after that colon,…
- **I-023** · T-035 · escalate-human (low) · Cause is not in the packet. In the repo, T-035 answers question 6 in bullets below `6. Validation:`. T-065's diagnosis says the check reads only that first line and calls it blank. Put text on the `6…
- **I-028** · T-040 · escalate-human (low) · Packet omits the cause. In T-040, analysis Q6 has nothing after its colon; the answer is in bullets below. T-065 says the readiness check reads only that first line (I did not check the engine). Put …
- **I-054** · T-070 · escalate-human (low) · T-070 is a draft held with an analysis-gap reason. Its file has a full Orchestration analysis. Its deps T-068 and T-069 are todo and T-035 is draft. The packet doesn't show what the gate checks. The …
- **I-055** · T-073 · escalate-human (low) · T-073 is still a draft and the conductor reports an analysis-gap, but the packet doesn't say which part of the analysis is missing. The task file has all seven orchestration questions answered. The s…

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
