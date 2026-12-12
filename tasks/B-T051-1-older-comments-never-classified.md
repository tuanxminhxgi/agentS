---
id: B-T051-1
parent: T-051
title: Comments older than the newest maxCommentsPerPage on a post are never classified
severity: medium
status: fixing
found_by: qa
verify:
  - npx vitest run test/watchdog/moderation-qa-backlog.test.ts
touches:
  - src/watchdog/moderation.ts
rounds: 0
owner: null
updated: null
---

# B-T051-1 · Comments older than the newest maxCommentsPerPage on a post are never classified

## Summary
`moderatePage` passes `maxCommentsPerPage` to `listComments` as the read limit, so a post's older comments stay
unclassified (and scams among them visible) while the newest ones fill that limit, even when those are already
classified or hidden.

## Environment
- Commit: 0cc355f plus the uncommitted T-051 changes
- Worktree / branch: `.claude/worktrees/T-051`, `agent/T-051`
- Commands run: `npx vitest run test/watchdog/moderation-qa-backlog.test.ts test/watchdog/moderation-qa-edges.test.ts`
- Relevant environment variables: `TEST_DATABASE_URL` (set; without it the repro is skipped, not run)

## Steps to reproduce
1. One recent post holds 5 comments; `moderation.maxCommentsPerPage` is 3.
2. Run `moderatePage` with the real `listComments` over a fake Graph client.
3. Run `moderatePage` again.

## Expected
The second run classifies the 2 remaining comments ("classifies every new comment on the page's recent posts").

## Actual
The second run reads the same 3 newest comments, drops them as already classified and classifies 0. The 2 older
ones are not reached by later runs either while the newer ones remain. With the default of 500 this needs a post
with more than 500 comments, e.g. a spam flood: hidden comments still count against the read limit.

## Evidence
```
 FAIL  test/watchdog/moderation-qa-backlog.test.ts > moderatePage with more comments than one run takes > classifies the older comments in a later run
AssertionError: expected +0 to be 2 // Object.is equality

- Expected
+ Received

- 2
+ 0

 ❯ test/watchdog/moderation-qa-backlog.test.ts:85:39
```

## Suspected code
`src/watchdog/moderation.ts`, `newComments`: `deps.listComments(fbPostId, { since, limit: maxCommentsPerPage })`.
The cap on comments classified per run is already applied separately (`found.size >= maxCommentsPerPage`).
The reader also has its own default limit of 500 (`src/meta/comments.ts`), so omitting `limit` is not enough.
The test "classifies no more than maxCommentsPerPage" in `test/watchdog/moderation.test.ts` passes because its
fake reader ignores `limit`.

## Repro test
`test/watchdog/moderation-qa-backlog.test.ts`

## Handoff log
- qa 2026-12-12: filed with a failing repro.
- fixer 2026-12-12: root cause: `newComments` used `maxCommentsPerPage`, the per-run classification cap, as the read limit too.
  Changed `src/watchdog/moderation.ts`: reads every comment since the lookback start (`limit: Number.MAX_SAFE_INTEGER`, as omitting it means 500); known ids are looked up 10,000 at a time (Postgres parameter limit). The classification cap is unchanged.
  Cost: each run now pages through all of a recent post's comments in the window (one Graph request per 100).
  Repro (failed before, passes now), typecheck, lint and the 35 named tests pass; `agentq task tests affected --run` exited 0 with no output.
  Denied (needs approval), not retried, so the outcome block is unchecked: `agentq task outcome check --file /tmp/B-T051-1-outcome.md`
