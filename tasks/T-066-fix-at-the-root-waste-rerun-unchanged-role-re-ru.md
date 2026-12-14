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
diagnosis: accepted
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

## Diagnosis

**Root cause** (`.claude/agents/developer.md:28`): The developer instructions say to stop on ANY denied command. All four first sessions reported `failed` after a denied command; the T-002, T-003 and T-020 reports show no implementation, and T-002 and T-020 name an inessential probe. The engine (agent-tools, conductor/exec/outcome.mjs:149-155, outside this repo) writes a developer `failed` as a red block in verifier.log without running verify, releases the task and resumes the developer on the same tree under the same permissions (T-002 log: `resume session ... (verify red)`). Its denied-command exception (T-1381, line 290) covers evaluators only. No verify.result event is emitted, so the waste detector sees no new input. The fix belongs in the rule: engine/templates/agent-developer.md:28 in agent-tools, copied here as .claude/agents/developer.md:28.

**Evidence (verbatim):**

- `logs/agent-queue/T-002/verifier.log`

```text
developer reported failed: Not implemented: a read-only shell command (cat/grep of pino internals) was denied, so I stopped as the permission rules require. No code written, no checks run. `agentq task outcome check` was also denied. Both commands are in the Handoff log.
```

- `logs/agent-queue/T-003/verifier.log`

```text
developer reported failed: Not implemented: an optional Bash check was denied, so I stopped as the role requires. No code was written and no verify command was run. The outcome check command was also denied. Both are recorded in the task's Handoff log.
```

- `logs/agent-queue/T-020/verifier.log`

```text
developer reported failed: T-020 is not implemented. The permission check refused `npm --version` (an optional probe I added) and then `agentq task outcome check`, and the role rules say to stop on a denial. No code or packages changed; only the Handoff log was written. `npm install` was never tried.
```

- `logs/agent-queue/T-002/developer.log`

```text
why: S, no domain inferred, generic agent → single · workflow default · parallel lane, slot 2 · reusing old worktree (no worker add) · call developer: workflow default · develop: no listed role matched — fallback · fresh session: session chaining disabled · resume session 82310fad-c3ab-489c-b8e5-66d80379a5d5 (verify red)
```

**Reproduction:** `agent-tools: a new test on engine/templates/agent-developer.md (developer denied-command rule)` — asserts: The rule does not tell the developer to stop on every denied command: after a denied optional or read-only command it notes it and carries on with allowed tools, and it stops only when the task cannot be done without that command. It still forbids widening the allow-list. Today the unconditional `note it in the handoff log and stop` fails this.

**Proposed contract:** A denied inessential command (a probe, a read, the outcome check) does not end a developer session or make it report `failed`; the developer finishes the task and leaves verification to the verifier. A denied command the task truly needs still stops the session, naming that command. The allow-list is never widened by the agent.

Investigator: 2026-12-11, sonnet, $0.38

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
