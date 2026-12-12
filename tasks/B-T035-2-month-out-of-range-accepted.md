---
id: B-T035-2
parent: T-035
title: zonedMinuteToUtc accepts month 00 and 13 and silently returns a time in another year
severity: low
status: fixed
found_by: qa
verify:
  - npx vitest run test/pipeline/slots-bad-month.qa.test.ts
touches: [src/pipeline/slots.ts]
rounds: 0
owner: null
updated: null
---

# B-T035-2 · Out-of-range month passes the calendar check

## Summary
The calendar-date check compares only the day of the month, so `2026-13-05` and `2026-00-05` are accepted and roll over into 2027 or 2025.

## Environment
- Commit: 3e48677 plus the uncommitted T-035 changes
- Worktree / branch: .claude/worktrees/T-035, agent/T-035
- Commands run: `npx vitest run test/pipeline`
- Relevant environment variables: none

## Steps to reproduce
1. Call `zonedMinuteToUtc('2026-13-05', 60, 'Asia/Ho_Chi_Minh')`.
2. Call it again with `'2026-00-05'`.

## Expected
`RangeError` ("not a calendar date"), as for `2026-02-30`.

## Actual
Both calls return a `Date`.

## Evidence
```
 FAIL  test/pipeline/slots-bad-month.qa.test.ts > zonedMinuteToUtc with a month that does not exist > rejects 2026-13-05
 FAIL  test/pipeline/slots-bad-month.qa.test.ts > zonedMinuteToUtc with a month that does not exist > rejects 2026-00-05
AssertionError: expected function to throw an error, but it didn't
 ❯ test/pipeline/slots-bad-month.qa.test.ts:7:66
```

## Suspected code
`src/pipeline/slots.ts:72`: also compare the month (and year) of the constructed date.

## Repro test
`test/pipeline/slots-bad-month.qa.test.ts`

## Handoff log
- fixer 2026-12-12: root cause - `zonedMinuteToUtc` compared only the day of the built date, so month 00/13 rolled into another year.
- Changed `src/pipeline/slots.ts`: the calendar check now compares month and day (month + day is enough; a two-digit month or day cannot roll over and match both). Repro test not edited.
- Repro test failed 2/2 before, passes 2/2 after. typecheck, lint, `slots.test.ts` + `pick.test.ts` (37 tests) pass; `agentq task tests affected --run` exited 0 with no output. No commit.
- Denied command (needs approval, not retried): `agentq task outcome check --file /tmp/B-T035-2-outcome.md` - the outcome block was not machine-checked.
