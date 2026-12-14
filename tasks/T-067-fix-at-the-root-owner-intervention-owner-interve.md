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
diagnosis: accepted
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

## Diagnosis

**Root cause** (`.claude/agents/planner.md:39`): Every record is either an edit the queue itself made necessary or the planner's own edit, so none of them is an owner taking over. The engine promotes planner-written drafts from draft to todo ('ready') while the planner job that wrote them is still running. Planner sync also renumbers task ids when they collide, but it does not rewrite the ids that other tasks list in deps. T-030 went to todo at 16:22:40.923, before the planner's planner.wrote 'created' at 16:23:45. After that, the planner rules (planner.md:125) forbid editing todo tasks. So the broken deps of T-028 (still pointing at T-024, missing T-027) and of T-030 (pointing at leftover stubs T-031 and T-032) could only be fixed by a person through Q-006. The detector then recorded the edit the planner had asked for as an unprompted hand-edit (settled: none). T-010 is the same race: the planner edited verify: after the early promotion, and its edit was counted as a human one. The engine source (engine/scripts/) is not in this repository, so the location below is the contract the engine breaks, not the promotion code itself.

**Evidence (verbatim):**

- `logs/agent-queue/planner/20261210T230746-5.log`

```text
**What went wrong:** while I was writing the tasks, the queue created its own T-024 (a fix for the developer's install permissions, unrelated to ingestion). It renumbered my colliding tasks and moved several to `todo`. It changed the task ids but not the ids they mention, and I'm not allowed to edit `todo` tasks. As a result:
```

- `logs/agent-queue/planner/20261210T230746-5.log`

```text
Sync renumbered my two stubs (to T-031 and T-032) and also rewrote T-030's deps to point at them. I'll check the damage.
```

- `logs/agent-queue/events.jsonl`

```text
{"schemaVersion":1,"ts":"2026-12-10T16:22:40.923Z","type":"task.transition","runId":"run-mxhq9ofp-4591ceda","agentId":"agt-mxhr3j9b-2300496b","taskId":"T-030","from":"draft","to":"todo","event":"ready"}
```

- `logs/agent-queue/events.jsonl`

```text
{"schemaVersion":1,"ts":"2026-12-10T16:23:45.144Z","type":"planner.wrote","runId":"run-mxhq9ofp-4591ceda","agentId":"agt-mxhr3j9b-2300496b","kind":"planner","role":"planner","taskId":"T-030","writeKind":"created"}
```

- `logs/agent-queue/events.jsonl`

```text
{"schemaVersion":1,"ts":"2026-12-10T16:53:50.352Z","type":"owner.intervened","runId":"run-mxhsi8c4-62baefdc","agentId":"agt-mxhsi8c4-9d013d25","kind":"hand-edit","id":"T-028","waitedMs":13288,"settled":null,"signature":"owner-intervention:hand-edit:task:other"}
```

- `logs/agent-queue/events.jsonl`

```text
{"schemaVersion":1,"ts":"2026-12-10T16:07:46.331Z","type":"planner.wrote","runId":"run-mxhq9ofp-4591ceda","agentId":"agt-mxhqzx31-bd76d243","kind":"planner","role":"planner","taskId":"T-010","writeKind":"rewritten"}
```

**Reproduction:** `planner-sync promotion and renumbering (engine test, not written or run)` — asserts: First case: while a planner job for a requirement is active, a draft it wrote that meets the ready conditions stays draft until the job ends and its final planner sync runs. Second case: when sync renumbers a colliding task from T-024 to T-028, every deps entry in other task files that pointed at the old id is rewritten to the new id. Third case: an edit to a todo task's deps that answers an open planner question (Q-006 names T-028 and T-030) is not recorded as owner.intervened hand-edit. All three fail today.

**Proposed contract:** The engine promotes a planner's drafts to todo only after that planner job has ended and its final sync has passed. When sync renumbers a task, it rewrites every reference to the old id in deps and other id fields in the same step. A todo-task edit that a planner question requested is credited to that question, not recorded as an unprompted owner hand-edit.

Investigator: 2026-12-11, opus, $0.48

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
