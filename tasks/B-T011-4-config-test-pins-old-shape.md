---
id: B-T011-4
parent: T-011
title: test/core/config.test.ts pins an app config without the meta, runner and watchdog sections
severity: medium
status: open
found_by: qa
verify:
  - npx vitest run test/core/config.test.ts
touches: [test/core/config.test.ts]
rounds: 0
owner: null
updated: 2026-12-11T11:14:27.825Z
---

# B-T011-4 · config test pins the old app config shape

## Summary
The `toEqual` in `test/core/config.test.ts` lists only `timezone`, `llm`, `log` and `ingest`, so it fails on the merged schema and fails T-011's `npx vitest run`.

## Environment
- Commit: 0e6321c plus the uncommitted T-011 diff (the file is identical on `main`)
- Worktree / branch: .claude/worktrees/T-011, agent/T-011
- Commands run: `npx vitest run test/db/query-boundary.test.ts test/core/config.test.ts`
- Relevant environment variables: none needed

## Steps to reproduce
1. Run `npx vitest run test/core/config.test.ts`.

## Expected
The expected object also has `meta`, `runner` and `watchdog`, for example `meta: AppConfigSchema.parse({}).meta` and the same for the other two, as the `ingest` line already does.

## Actual
13 cases pass and `returns the typed app config and one profile per page` fails.

## Evidence
```
 FAIL  test/core/config.test.ts > loadConfig > returns the typed app config and one profile per page
AssertionError: expected { timezone: 'Asia/Ho_Chi_Minh', …(6) } to deeply equal { timezone: 'Asia/Ho_Chi_Minh', …(3) }
 ❯ test/core/config.test.ts:50:17
     48|     const { app, pages } = await loadConfig(fixture('valid'));
     49|
     50|     expect(app).toEqual({
       |                 ^
```
The received object has the extra keys `meta`, `runner` and `watchdog`.

## Suspected code
- test/core/config.test.ts:50-60 (stale lines)
- src/core/config/app-schema.ts `AppConfigSchema` (the new sections are intended, added by later seam tasks)

## Repro test
test/core/config.test.ts (existing test)

## Handoff log
- qa 2026-12-11: the product code looks right and the test is stale. `stale-test: true` is NOT set, because the template allows it only when the parent's Contract changed the behaviour, and T-011's did not (the later seam tasks did; see the T-047 handoff log). A fixer may not edit the repro test without that flag, so this is `needs-human`: to hand it to a fixer, set `stale-test: true` and `status: open`.
