---
id: B-T011-3
parent: T-011
title: doctor runs a sql query outside src/db, so the query-boundary test fails
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/db/query-boundary.test.ts
touches: [src/cli/commands/doctor.ts, src/db/**, docs/foundation.md]
rounds: 0
owner: null
updated: null
---

# B-T011-3 · doctor runs a sql query outside src/db

## Summary
`src/cli/commands/doctor.ts` runs `sql\`select 1\``, which breaks the module rule and fails T-011's `npx vitest run`.

## Environment
- Commit: 0e6321c plus the uncommitted T-011 diff (the file is identical on `main`)
- Worktree / branch: .claude/worktrees/T-011, agent/T-011
- Commands run: `npx vitest run test/db/query-boundary.test.ts test/core/config.test.ts`
- Relevant environment variables: none needed

## Steps to reproduce
1. Run `npx vitest run test/db/query-boundary.test.ts`.

## Expected
No query code outside `src/db/`, `src/analytics/` and `src/watchdog/`. Move the ping into `src/db/` and call it from doctor, keeping its timeout and error-code handling. Then remove the "Known violation" paragraph from `docs/foundation.md`.

## Actual
The test reports `src/cli/commands/doctor.ts`.

## Evidence
```
 FAIL  test/db/query-boundary.test.ts > query boundary > finds no query code outside the allowed modules in src
AssertionError: expected [ 'src/cli/commands/doctor.ts' ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "src/cli/commands/doctor.ts",
+ ]

 ❯ test/db/query-boundary.test.ts:53:42
```

## Suspected code
- src/cli/commands/doctor.ts: `await withTimeout(sql\`select 1\`.execute(db));` in `checkDatabase`
- docs/foundation.md:141

## Repro test
test/db/query-boundary.test.ts (existing test, do not edit)

## Handoff log
- qa 2026-12-11: filed. Product code from T-009, found by the integrating run of T-011.
- fixer 2026-12-12: root cause: `checkDatabase` in `src/cli/commands/doctor.ts` ran `sql\`select 1\`` itself, outside `src/db/`, so the query-boundary test flagged the file. Repro confirmed red before the change.
- fixer: added `ping(db)` in `src/db/connection.ts` (runs `select 1`); doctor now calls `withTimeout(ping(db))`, keeping the 5 s timeout and the error-code handling. Removed the `kysely` import from doctor.
- fixer: removed the "Known violation" paragraph from `docs/foundation.md`. No test file edited.
- fixer checks: `test/db/query-boundary.test.ts` 10/10 pass; `npm run typecheck` and `npm run lint` exit 0; `test/cli` 5 files / 28 tests pass; the four parent greps exit 0; `agentq task tests affected --run` printed nothing.
- Left to the verifier: the whole `npx vitest run` (it still contains B-T011-4's stale config test, which is outside this bug) and the DB-backed tests.
- Denied: `agentq task outcome check --file /tmp/B-T011-3-fixer-final.md` was refused ("requires approval"). Outcome check not run; the conductor must run it on that file.
