---
id: B-T012-1              # T-012 -> B-T012-1: remove only the dash; keep T (never B-012-1)
parent: T-012
title: <one sentence describing the bug>
severity: high            # critical | high | medium | low
status: open              # open | fixing | fixed | needs-human
found_by: qa              # qa | security | integrator
verify:
  - <command that runs the repro test - it FAILS when the bug is filed>
    # One plain command, `node --test <file>` or `node <helper script>`: no nested quoting. If a command needs quotes inside quotes, write a helper script under test/ or tools/ and put only its path here.
touches: []               # suspected code area (globs)
# stale-test: true        # optional, default false. Set it ONLY when the repro test is an existing test (not one you wrote) that fails solely because it pins a path or behaviour the parent's Contract changes on purpose; name the exact stale line(s) in `## Suspected code`.
# test-defect: true       # optional, default false. Set it ONLY when the defect is in a test the PARENT task wrote or changed (a race, timing or ordering fault in the test itself; the product behaves correctly). List that test file in `touches:` and name the exact lines in `## Suspected code`.
rounds: 0                 # fixer rounds so far - incremented by the harness; > 2 means needs-human
owner: null
updated: null
---

# B-T012-1 · <title>

<!-- All eight sections below are required. If one is missing or empty, `doctor` fails and the
     conductor will not hand the bug to a fixer. QA/security do NOT fix product code - they only file this. -->

## Summary
<one sentence>

## Environment
- Commit:
- Worktree / branch:
- Commands run:
- Relevant environment variables:

## Steps to reproduce
1.
2.
3.

## Expected

## Actual

## Evidence
<!-- The failing test output VERBATIM, not summarised. Traces, screenshots, logs. -->
```
```

## Suspected code
<!-- file:line if known -->

## Repro test
<!-- Path of the failing test. The fixer must NOT edit this test to make it pass. The `verify:` item is one plain command (no nested quoting): `node --test <file>` or `node <helper script>`; if a command needs quotes inside quotes, write a helper script under test/ or tools/ and put only its path in `verify:`. -->

## Handoff log
