---
id: B-T011-2
parent: T-011
title: The README quick start commands fail at npm run db:migrate when run in order
severity: medium
status: open
found_by: qa
verify:
  - npx vitest run test/docs/quick-start.test.ts
touches: [README.md]
rounds: 0
owner: null
updated: null
---

# B-T011-2 · README quick start fails at db:migrate

## Summary
The quick start code block never puts `DATABASE_URL` into the shell, and `npm run db:migrate` does not read `.env`.

## Environment
- Commit: 0e6321c plus the uncommitted T-011 diff
- Worktree / branch: .claude/worktrees/T-011, agent/T-011
- Commands run: `npx vitest run test/docs/quick-start.test.ts`
- Relevant environment variables: `DATABASE_URL` unset in the shell (the normal state of a fresh clone)

## Steps to reproduce
1. On a fresh clone, run the README quick start block line by line.
2. `npm run db:migrate` is the fourth command.

## Expected
Every command of the block works when run in order. For example, add `set -a; . ./.env; set +a` to the block before `npm run db:migrate`. Change the README only.

## Actual
`src/db/migrate.ts` stops with `missing environment variable DATABASE_URL`. The fix is only mentioned in a paragraph below the block.

## Evidence
```
 FAIL  test/docs/quick-start.test.ts > README quick start > puts DATABASE_URL in the shell before npm run db:migrate
AssertionError: expected 'cp .env.example .env\ndocker compose …' to match /set -a|\bexport\b|…/\.env|DATABASE_URL=

- Expected:
/set -a|\bexport\b|--env-file|(^|[;&|]\s*)(\.|source) \.\/\.env|DATABASE_URL=/m

+ Received:
"cp .env.example .env
docker compose up -d db
npm ci
npm run db:migrate"
```
The same test first runs `src/db/migrate.ts` without `DATABASE_URL`, and that premise passes: stderr contains `missing environment variable DATABASE_URL`.

## Suspected code
- README.md:22-28
- src/db/migrate.ts `main()` (reads `process.env.DATABASE_URL` only)

## Repro test
test/docs/quick-start.test.ts

## Handoff log
- qa 2026-12-11: filed.
