---
id: B-T058-1
parent: T-058
title: Concurrent recovery of a dead lock can leave two callers both holding the run lock
severity: high
status: fixed
found_by: qa
verify:
  - npx vitest run test/runner/lock.race.test.ts
touches: ["src/runner/lock.ts"]
rounds: 0
owner: null
updated: null
---

# B-T058-1 · Concurrent recovery of a dead lock can leave two callers both holding the run lock

## Summary
When several callers recover the same dead lock at the same time, `acquireRunLock` sometimes resolves for more than one of them, which breaks "exactly one holder per lock file".

## Environment
- Commit: bc2d4c5 (working tree with T-058 staged changes)
- Worktree / branch: .claude/worktrees/T-058, agent/T-058
- Commands run: `npx vitest run test/runner/lock.race.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Write a lock file whose pid is dead (`isAlive: (p) => p !== 99999`) on host `host-a`.
2. Call `acquireRunLock` 24 times concurrently with distinct pids and the same hostname.
3. Count how many promises resolve. Repeat for 3000 rounds (`test/runner/lock.race.test.ts`).

## Expected
Exactly one promise resolves in every round; the others reject with `RunLockHeldError`.

## Actual
In some rounds 2 callers resolve, so two runs would believe they hold the single-instance lock (double LLM spend, racing on the same slots). The failure is probabilistic: it showed up in 2 of 3 runs of a 1000-round version and in a 3000-round run it listed 7 rounds with 2 winners.

## Evidence
```
AssertionError: expected [ 2, 2, 2, 2, 2, 2, 2 ] to deeply equal []
 Tests  1 failed (1)
```
Earlier 1000-round runs: `expected [ 2 ] to deeply equal []` and `expected [ 2, 2 ] to deeply equal []`.

## Suspected code
`src/runner/lock.ts`, `acquireRunLock` + `removeStale` (the rename-aside / check / `link` restore path). A caller B that judged the OLD file stale can, after caller A has already replaced it with a fresh lock, rename A's fresh lock aside. While it is aside, a third caller C creates its own lock with `wx`. B then sees the content differs, tries to restore with `link`, gets `EEXIST`, and drops A's lock. A and C both think they hold it. The handoff log already names this as a known limit. A fix needs recovery that never makes a live lock disappear, for example taking a second short-lived guard file (`wx`) around the "judge stale, remove, create" sequence, or writing the new lock to a temp file and atomically replacing the stale one only if it is still the same inode/content.

## Repro test
`test/runner/lock.race.test.ts` (must not be edited to make it pass).

## Handoff log
- qa 2026-12-12: filed with a failing, probabilistic stress repro (3000 rounds x 24 callers; it failed in the one run of the 3000-round file, and in 2 of 3 runs of an earlier 1000-round version).
- fixer 2026-12-12: root cause: `removeStale` renamed the lock aside before knowing it was still the stale one, so a fresh lock could vanish for a moment; a third caller then created its own with `wx` and the restore (`link`) hit `EEXIST`.
- Changed `src/runner/lock.ts`: removed rename-aside/restore. Recovery now takes a short-lived guard file `<lock>.recover` (`wx`), re-judges the lock under the guard, and only then unlinks it. A fresh lock is never removed: while the file exists nobody can create one, and only the guard holder removes. The caller then retries the normal `wx` create. A guard left by a crash is removed after 30 s; a guard busy for 5 s gives `RunLockHeldError(null)`. Known limit: two waiters clearing the same crashed guard at once could in theory remove a fresh guard.
- Verified: `lock.race.test.ts` passes 4 of 4 runs (about 11 s each); `lock.test.ts`, `pool.test.ts` and `lock.qa.test.ts` pass (21 tests); typecheck and lint exit 0; `agentq task tests affected --run` printed nothing (exit status not visible to me). No whole-suite line was run.
- Denied (not run): `agentq task outcome check --file /tmp/B-T058-1-final.md`.
