---
id: B-T028-2
parent: T-028
title: test/db/query-boundary.test.ts fails because src/cli/commands/doctor.ts builds a sql query outside src/db
severity: high
status: fixed
found_by: qa
verify:
  - npx vitest run test/db/query-boundary.test.ts
touches: [src/cli/commands/doctor.ts, src/db/**]
rounds: 0
owner: null
updated: null
---

# B-T028-2 · query-boundary guard fails on src/cli/commands/doctor.ts

## Summary
T-028's verify line includes `test/db/query-boundary.test.ts`, which fails on `src/cli/commands/doctor.ts` (a ``sql`select 1` `` outside the allowed directories), so the task cannot pass its done condition.

## Environment
- Commit: ec3fdef (T-028 changes staged on top)
- Worktree / branch: .claude/worktrees/T-028, agent/T-028
- Commands run: `npx vitest run test/ingest/run.test.ts test/ingest/triage-pending.test.ts test/db/query-boundary.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. `npx vitest run test/db/query-boundary.test.ts`

## Expected
No file outside `src/db/`, `src/analytics/`, `src/watchdog/` builds queries; the test passes.

## Actual
`src/cli/commands/doctor.ts` (line 4 `import { sql } from 'kysely'`, line 97 ``sql`select 1` ``) is reported. `src/ingest/**` has no violation; the file is not part of the T-028 diff (T-009 code), but the task's own verify depends on this test.

## Evidence
```
 FAIL  test/db/query-boundary.test.ts > query boundary > finds no query code outside the allowed modules in src
AssertionError: expected [ 'src/cli/commands/doctor.ts' ] to deeply equal []

- Expected
+ Received
+ [
+   "src/cli/commands/doctor.ts",
+ ]

 ❯ test/db/query-boundary.test.ts:53:42
```

## Suspected code
src/cli/commands/doctor.ts:97. Move the ping into a helper under `src/db/` (e.g. `pingDb(db)`) and call it from doctor.ts. Do not loosen the guard's allow-list without a human decision.

## Repro test
test/db/query-boundary.test.ts (existing test; do not edit it to make it pass).

## Handoff log
- fixer: root cause: doctor.ts (T-009) ran ``sql`select 1` `` itself, which the guard forbids outside src/db, src/analytics, src/watchdog. Repro failed before the change.
- Changed: added `pingDb(db)` to `src/db/connection.ts` (the same `select 1`); `src/cli/commands/doctor.ts` now imports it and calls `withTimeout(pingDb(db))`, and no longer imports `sql` from kysely. Behaviour (timeout, error code reporting) is unchanged. The guard's allow-list and the guard test are untouched.
- Ran green: `test/db/query-boundary.test.ts`, `test/cli` (6 files, 38 tests), `npm run typecheck`, `npm run lint`, the parent's vitest line (3 files, 34 tests), `agentq task tests affected --run` (no output, nothing failed).
- Left to the verifier: nothing beyond the parent's own verify lines, all of which I ran.
