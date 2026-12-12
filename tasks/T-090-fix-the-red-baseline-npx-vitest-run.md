---
id: T-090
title: "Fix the red baseline: npx vitest run"
status: cancelled
deps: []
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T02:31:47.268Z
complexity: M
touches:
followup-of: []
baseline-fingerprint: dd935f1bd7c9
pattern: auto
context: null
---

# T-090 · Fix the red baseline: npx vitest run

File: 

## Goal
`npx vitest run` is red on HEAD without any open task's change, with the failure quoted below. A bug fix whose own reproduction test was green could not make the parent task's verify green because of it, so the parent stopped instead of burning fixer rounds. Fix the root cause so the command is green on HEAD; the parent is released by a person once this task is `done`.

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
```

[1m[30m[46m RUN [49m[39m[22m [36mv5.1.2 [39m[90m/home/martin/Desktop/project/agentS/.claude/worktrees/T-019[39m

 [32m✓[39m test/llm/events-usage-recorder.test.ts [2m([22m[2m2 tests[22m[2m)[22m[33m 372[2mms[22m[39m
 [32m✓[39m test/db/repositories.test.ts [2m([22m[2m7 tests[22m[2m)[22m[33m 511[2mms[22m[39m
 [32m✓[39m test/db/ingest-repositories.test.ts [2m([22m[2m9 tests[22m[2m)[22m[33m 612[2mms[22m[39m
 [32m✓[39m test/watchdog/trip.test.ts [2m([22m[2m8 tests[22m[2m)[22m[33m 611[2mms[22m[39m
 [32m✓[39m test/watchdog/breakers-trip.edge.test.ts [2m([22m[2m20 tests[22m[2m)[22m[33m 580[2mms[22m[39m
words=452 variants=434
copy=4
other=32
leadOnly=3
within3=21 within4=81 within6=264 within8=398
min=2 max=11
 [32m✓[39m test/ingest/zz-measure.test.ts [2m([22m[2m1 test[22m[2m)[22m[33m 895[2mms[22m[39m
   [33m[2m✓[22m[39m measures distances[33m 894[2mms[22m[39m
 [32m✓[39m test/meta/status.test.ts [2m([2
…(truncated 12931 chars)…
database server [2m(2)[22m
     [33m[2m✓[22m[39m returns a database FAIL when the server accepts the connection but never answers[33m 7036[2mms[22m[39m
```

## Orchestration analysis
1. End goal:
2. Subtasks:
3. Dependencies between subtasks:
4. Independent / parallel:
5. Expertise / tools:
6. Validation:
7. Done condition (same commands as verify):

## Handoff log
- Created by the conductor (T-404) for the red baseline `npx vitest run` (fingerprint dd935f1bd7c9). Planner: fill in the analysis, `touches:` and `verify:`.
- 2026-12-12 conductor: cancelled — baseline green on HEAD 96596bd6
