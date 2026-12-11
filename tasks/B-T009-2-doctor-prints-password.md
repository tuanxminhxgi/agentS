---
id: B-T009-2
parent: T-009
title: doctor prints the database password when it holds an unencoded slash
severity: medium
status: fixing
found_by: qa
verify:
  - npx vitest run test/cli/doctor.password.test.ts
touches: [src/cli/commands/doctor.ts]
rounds: 0
owner: null
updated: null
---

# B-T009-2 · doctor prints the password in the connection error

## Summary
With an unencoded `/` right after the user's colon in `DATABASE_URL`, the URL parser reads the user as the host and
the password as the path, and `doctor` prints that path as the database name.

## Environment
- Commit: 63258bd plus the uncommitted T-009 changes
- Worktree / branch: .claude/worktrees/T-009, agent/T-009
- Commands run: `npx vitest run test/cli/doctor.password.test.ts`
- Relevant environment variables: none (the test passes a made-up `DATABASE_URL`)

## Steps to reproduce
1. Set `DATABASE_URL=postgres://agents:/hunter2secret@127.0.0.1:1/agents`.
2. Run `doctor`.

## Expected
The password never appears (Contract: "The connection error detail never contains the URL's password"). For
example, report that the variable is not a valid URL.

## Actual
`FAIL database cannot reach agents:5432/hunter2secret@127.0.0.1:1/agents (...)`. A password that starts with digits
followed by `/` takes the same path (the digits are read as the port); by reading the code, not tested.

## Evidence
```
 FAIL  test/cli/doctor.password.test.ts > doctor password redaction > never puts the password in a check detail, even with an unencoded "/"
AssertionError: expected '[{"name":"config","status":"ok","deta…' not to contain 'hunter2secret'

Expected: "hunter2secret"
Received: "[{"name":"config","status":"ok","detail":"2 pages (alpha-news, beta-tech)"},{"name":"database","status":"fail","detail":"cannot reach agents:5432/hunter2secret@127.0.0.1:1/agents (ECONNREFUSED)"},{"name":"migrations","status":"skipped","detail":"database unreachable"}]"
```

## Suspected code
`src/cli/commands/doctor.ts`, `describeTarget`: prints `parsed.pathname` without checking that the URL was split
where intended (for example, an `@` left in the path).

## Repro test
`test/cli/doctor.password.test.ts`

## Handoff log
- qa 2026-12-11: filed with a failing repro test.
