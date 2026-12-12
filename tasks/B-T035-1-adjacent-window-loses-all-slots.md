---
id: B-T035-1
parent: T-035
title: A window starting soon after the previous window's last slot loses all its slots, although some still fit
severity: medium
status: fixing
found_by: qa
verify:
  - npx vitest run test/pipeline/slots-adjacent-windows.qa.test.ts
touches: [src/pipeline/slots.ts]
rounds: 0
owner: null
updated: null
---

# B-T035-1 · A window shortened by its predecessor gets no slot at all

## Summary
When the gap to the previous window's last slot leaves room for only some of a window's allocated slots, `placePage` drops all of them, so a page posts less than configured (and `postsPerDay: 4` gives fewer posts than `postsPerDay: 3`).

## Environment
- Commit: 3e48677 plus the uncommitted T-035 changes
- Worktree / branch: .claude/worktrees/T-035, agent/T-035
- Commands run: `npx vitest run test/pipeline`
- Relevant environment variables: none

## Steps to reproduce
1. One page with windows 09:00-11:00 and 11:00-12:31, `minGapMinutes: 90`, date 2026-12-12.
2. Plan with `postsPerDay: 3`, then with `postsPerDay: 4`.
3. Count the slots.

## Expected
3 slots in both cases: with 4 posts, window 2 is allocated 2, and 1 of them fits ("a window too small for the gap -> fewer slots").

## Actual
3 slots for `postsPerDay: 3`, only 2 for `postsPerDay: 4`: window 2 gets nothing.

## Evidence
```
 FAIL  test/pipeline/slots-adjacent-windows.qa.test.ts > a window shortened by the slot of the window before > still holds the slots that fit instead of none
AssertionError: expected [ { key: '2026-12-12#1', …(2) }, …(1) ] to have a length of 3 but got 2

- Expected
+ Received

- 3
+ 2

 ❯ test/pipeline/slots-adjacent-windows.qa.test.ts:39:21
```

## Suspected code
`src/pipeline/slots.ts:185-186`: `room < 0` returns for the whole window. `count` should instead be reduced to what fits from `low` to `win.last` (possibly 0). `n` is already advanced by the allocated count, so the numbers of the other slots stay as they are.

## Repro test
`test/pipeline/slots-adjacent-windows.qa.test.ts`

## Handoff log
- fixer 2026-12-12: root cause - `placePage` skipped the whole window when its allocated count did not fit after the previous window's last slot (`room < 0`).
- Changed only `src/pipeline/slots.ts`: the count is now capped to what fits from `low` to `win.last` (possibly 0). `n` still advances by the allocated count, so other slot numbers do not move; windows that already fit place as before. Dropped slots are not moved to later windows.
- Repro was red before and is green now. typecheck, lint, the slots/pick tests, the invariants QA test and `agentq task tests affected --run` pass. The B-T035-2 and B-T035-3 repro tests were not run (separate bugs).
- Denied command (needs approval, not retried): `agentq task outcome check --file /tmp/B-T035-1-outcome.md` - the outcome block was not machine-checked.
