---
id: B-T035-3
parent: T-035
title: On a spring-forward day two pages can get slots at the same instant
severity: low
status: fixed
found_by: qa
verify:
  - npx vitest run test/pipeline/slots-dst.qa.test.ts
touches: [src/pipeline/slots.ts]
rounds: 0
owner: null
updated: null
---

# B-T035-3 · Collision and gap checks use wall minutes, which are not unique instants in a DST gap

## Summary
Collisions are resolved on local wall-clock minutes, but a minute inside a DST gap converts to the same UTC instant as a minute after it, so two slots can share an instant. This needs a time zone with DST; `Asia/Ho_Chi_Minh` has none.

## Environment
- Commit: 3e48677 plus the uncommitted T-035 changes
- Worktree / branch: .claude/worktrees/T-035, agent/T-035
- Commands run: `npx vitest run test/pipeline`
- Relevant environment variables: none

## Steps to reproduce
1. Time zone `America/New_York`, date 2026-03-08.
2. Page `a` with window 02:30-02:31, page `b` with window 03:30-03:31, one post each.
3. Compare the two `at` values.

## Expected
No two pages share a minute: the nonexistent wall minute is not used, or the collision is detected on the UTC instant.

## Actual
Both slots are the same instant.

## Evidence
```
 FAIL  test/pipeline/slots-dst.qa.test.ts > planDaySlots on a spring-forward day > never gives two pages the same instant
AssertionError: expected 1 to be 2 // Object.is equality

- Expected
+ Received

- 2
+ 1

 ❯ test/pipeline/slots-dst.qa.test.ts:36:33
```

## Suspected code
`src/pipeline/slots.ts`, `planDaySlots`: `taken`, `before` and `after` are wall minutes. From reading the code, not tested: the loop at `src/pipeline/slots.ts:80` may also put a gap time before the gap in zones east of UTC, contrary to the docstring of `zonedMinuteToUtc`.

## Repro test
`test/pipeline/slots-dst.qa.test.ts`

## Handoff log
- fixer 2026-12-12: root cause: `planDaySlots` used wall minutes that a DST gap skips; they convert to the same instant as later minutes. Fix (`src/pipeline/slots.ts`): a skipped minute is never used (new `onClock` check in `fits`); such a slot moves inside its window and gap, or is dropped.
- Also `zonedMinuteToUtc` returned a time before the gap east of UTC; it now lands after it. Checked for Europe/Berlin and Australia/Lord_Howe with a temporary probe in `slots.test.ts`, then removed (no permanent test).
- Repro, typecheck, lint, `slots.test.ts` + `pick.test.ts` pass; `agentq task tests affected --run` printed nothing.
- Not changed (from reading the code, untested): `minGapMinutes` is measured in wall minutes, so across a spring-forward gap two slots of one page can be closer in real time.
- Denied command (needs approval, not retried): `agentq task outcome check --file /tmp/B-T035-3-outcome.md` - the outcome block was not machine-checked.
