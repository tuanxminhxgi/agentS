---
id: B-T009-1
parent: T-009
title: doctor never returns when the database server accepts the connection but does not answer
severity: high
status: fixed
found_by: qa
verify:
  - npx vitest run test/cli/doctor.hang.test.ts
touches: [src/cli/commands/doctor.ts]
rounds: 0
owner: null
updated: null
---

# B-T009-1 · doctor hangs on a silent database server

## Summary
The 5 s timeout on the query fires, but `doctor` then waits forever in `db.destroy()`, so it never prints a result
or exits.

## Environment
- Commit: 63258bd plus the uncommitted T-009 changes
- Worktree / branch: .claude/worktrees/T-009, agent/T-009
- Commands run: `npx vitest run test/cli/doctor.hang.test.ts`
- Relevant environment variables: none (the test passes its own `DATABASE_URL`)

## Steps to reproduce
1. Start a TCP server on 127.0.0.1 that accepts connections and never sends a byte.
2. Call `runDoctor` (or `doctor`) with `DATABASE_URL` pointing at that port.
3. Wait 15 s.

## Expected
`database` FAIL (timeout), `migrations` skipped, connection closed, exit code 1. This is the check that runs before
the unattended daily run, so it has to end.

## Actual
No result after 15 s. The call returns only after the test destroys the server sockets.

## Evidence
```
 FAIL  test/cli/doctor.hang.test.ts > doctor against a silent database server > returns a database FAIL when the server accepts the connection but never answers
AssertionError: expected 'hung' not to be 'hung' // Object.is equality
 ❯ test/cli/doctor.hang.test.ts:30:26
```

## Suspected code
`src/cli/commands/doctor.ts`, `checkDatabase`: `await db?.destroy()` in `finally`. `withTimeout` abandons the query
but not the connection attempt, and the pool's end waits for that client. `src/db/connection.ts` sets no
`connectionTimeoutMillis`. This is an inference from the code; the hang itself is reproduced. A server that
connects normally and then stalls on a query may hang the same way (not tested).

## Repro test
`test/cli/doctor.hang.test.ts`

## Handoff log
- qa 2026-12-11: filed with a failing repro test.
- fixer 2026-12-11: root cause: `db.destroy()` in `checkDatabase`'s `finally` waits for the pool's client still connecting to a silent server, so it never resolves. The fix (`CLOSE_TIMEOUT_MS = 2000`, `withTimeout(db.destroy(), ...)`) was already in commit bcaac70 before this round; I did not change source.
- fixer 2026-12-11: verified causality: with the bound removed the repro fails with the bug's exact assertion (`expected 'hung' not to be 'hung'`); restored, it passes (1/1, about 7 s). The test file is unedited.
- fixer 2026-12-11: `npm run typecheck` and `npm run lint` printed no errors. `npx vitest run test/cli/doctor.test.ts` passed 6/6 (no TEST_DATABASE_URL was checked, so DB-backed cases may be skipped).
- left: `agentq task tests affected --run` printed nothing again, so it is unverified; the verifier should re-run it. Denied by the allow-list (not retried): `agentq task outcome check --file logs/B-T009-1-fixer-outcome.md` (the outcome file is in the worktree, unchecked). The bug's `status` was not edited.
