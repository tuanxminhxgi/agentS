---
id: Q-002
title: Which Postgres should the queue's verify runs use (TEST_DATABASE_URL)?
status: closed
blocks: []
updated: 2026-12-10T16:14:39.944Z
---

## Question
`.claude/agent-queue.config.json` treats every verify line that contains `vitest` as needing a test database,
using the `TEST_DATABASE_URL` variable. That variable is not set on this machine right now. Until it is, every
task in requirement 01 still runs, but its verify reports `skipped` and the task stops in needs-human instead of
done. T-004, T-005, T-007 and T-009 also need a real Postgres for their DB tests: migrations, page scoping,
usage events and `doctor`.

Setting an environment variable for the conductor, and keeping a Postgres running, happen on the owner's machine.
The planner cannot do either.

## Options
- A: Use the Docker Compose Postgres from T-001 (`docker compose up -d db`). Create a database `agents_test`
  (or reuse `agents`) and export
  `TEST_DATABASE_URL=postgres://agents:agents@127.0.0.1:5432/agents_test` in the shell that runs the conductor.
  Alternatively, put it in a git-ignored `.env.test` and set `testDb.envFile: ".env.test"` in the queue config.
- B: Point `TEST_DATABASE_URL` at a Postgres 16+ that is already installed locally.
- C: Leave it unset. DB-backed tasks end in needs-human, and the owner confirms them by hand.

## Recommendation
A, preferably through `testDb.envFile: ".env.test"`, so the setting survives new shells. It needs no other
install, and it matches the dev setup that the docs (T-011) will describe. The test helper (T-004) creates and
drops its own schema per test file, so the dev data stays separate.

## Answer
Create a new postgres for this one , you can call like "AGENTS_TEST_DATABASE_URL"
