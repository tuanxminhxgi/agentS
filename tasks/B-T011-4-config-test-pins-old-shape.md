---
id: B-T011-4
parent: T-011
title: test/core/config.test.ts pins an app config without the meta, runner and watchdog sections
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/core/config.test.ts
touches: [test/core/config.test.ts]
rounds: 0
owner: null
updated: 2026-12-12T01:07:27.771Z
blocked-on: []
test-defect: true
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
- fixer 2026-12-12: repro confirmed red before any change: `npx vitest run test/core/config.test.ts` gives 1 failed, 13 passed; the received app config has `meta`, `runner` and `watchdog` that the expected object at test/core/config.test.ts:50-60 does not list.
- Root cause: the test is stale, not the product. `AppConfigSchema` in src/core/config/app-schema.ts defines `watchdog`, `runner` and `meta` as strict sections with defaults, and the later tasks depend on them. Removing them from the schema would break those tasks.
- Changed: nothing. Editing the test needs `stale-test: true` (or a test-defect marker) first, and the fixer may not edit it without that. No code change makes the repro green without that edit.
- Blocked on a human or QA: needs test-defect: true on B-T011-4 (or the `stale-test: true` + `status: open` route in the qa note above). Parent verify lines were not run: the change set is empty, so they would only repeat the parent's state.
- fixer 2026-12-12: denied by the permission prompt, not run: `agentq task outcome check --file /tmp/B-T011-4-final.md`. The final message is at /tmp/B-T011-4-final.md for a human or the next round to check.
- fixer blocked on a decision (Q-012): Should the stale test be updated, with the marker set so a fixer can edit it?
  - A: Set test-defect: true (or stale-test: true with status: open) on B-T011-4 so a fixer updates the expected object to include meta, runner and watchdog.
  - B: Update test/core/config.test.ts directly by a human, adding those three sections as the ingest line does.
  recommendation: A, so the change goes through the normal fixer path.
  (The repro test is stale, not the product. Its expected app config omits the meta, runner and watchdog sections that AppConfigSchema defines on purpose. Nothing was changed, since the test may not be edited without a test-defect marker.)
- Q-012 answered: A, so the change goes through the normal fixer path.
- fixer 2026-12-12 (round 3): repro still red, `npx vitest run test/core/config.test.ts` gives 1 failed, 13 passed. The received app config has `meta`, `runner` and `watchdog`; the expected object at test/core/config.test.ts:50-60 lists only timezone, llm, log and ingest. The product is right: `AppConfigSchema` defines those sections as strict, with defaults, on purpose.
- The Q-012 answer A asks for a marker, but the front-matter has neither `test-defect` nor `stale-test` (status: fixing, touches: test/core/config.test.ts). The fixer may not edit the repro test without it, so nothing was changed.
- Blocked: needs test-defect: true on B-T011-4. QA or a human sets it in the front-matter; the next round may then edit test/core/config.test.ts:50-60 to add `meta`, `runner` and `watchdog` the way the `ingest` line does.
- Not run: the parent's verify lines (typecheck, lint, full vitest, the greps, `agentq task tests affected --run`). The change set is empty, so they would only repeat the parent's state.
- fixer blocked on a decision (Q-014): Should QA or a human set test-defect: true on B-T011-4 so a fixer can add meta, runner and watchdog to the expected object in test/core/config.test.ts?
  - A: Set test-defect: true on B-T011-4 and let the next fixer round update test/core/config.test.ts:50-60.
  - B: A human edits test/core/config.test.ts:50-60 directly to add meta, runner and watchdog, as the ingest line does.
  recommendation: A, so the change goes through the normal fixer path and is recorded.
  (The repro test is stale: AppConfigSchema defines meta, runner and watchdog on purpose, and the test at lines 50-60 omits them. Nothing was changed because the bug front-matter lacks the test-defect marker that Q-012 answer A calls for. Handoff log updated in the bug file.)
- 2026-12-12T00:47:51.104Z · B-T011-4: approved (fresh fixer rounds) on dashboard by the dashboard
- 2026-12-12T00:47:51.104Z · B-T011-4: the dashboard answer of the dashboard was NOT applied — bug reopen B-T011-4 failed (exit 1): B-T011-4 waits on Q-014 — answer it in the INBOX; the answer reopens the bug
- 2026-12-12T01:06:23.269Z · B-T011-4: approved (fresh fixer rounds) on dashboard by the dashboard
- 2026-12-12T01:06:23.269Z · B-T011-4: the dashboard answer of the dashboard was NOT applied — bug reopen B-T011-4 failed (exit 1): B-T011-4 waits on Q-014 — answer it in the INBOX; the answer reopens the bug
- Q-014 answered: A (decided by autopilot, 2026-12-12: no usable recommendation, the first option — review it in the pull request and change it if it is wrong)
- Q-014 answered A: test-defect: true set (T-1043)
- fixer 2026-12-12 (round 4): root cause is the stale test, not the product: `AppConfigSchema` (src/core/config/app-schema.ts:262-265) defines `watchdog`, `runner` and `meta` as strict sections with defaults, on purpose.
- Changed (test-defect: true, the only permitted edit): test/core/config.test.ts:60-62 added `watchdog: AppConfigSchema.parse({}).watchdog`, `runner: AppConfigSchema.parse({}).runner`, `meta: AppConfigSchema.parse({}).meta` after the `ingest` line (59). No existing assertion line was changed or removed.
- Checked: `npx vitest run test/core/config.test.ts` 14/14 green (was 1 failed, 13 passed); `npm run typecheck` and `npm run lint` exit 0; the four `grep -q` lines in the parent verify pass; `agentq task tests affected --run` printed nothing, as before.
- Left to the verifier: the whole `npx vitest run` suite (role rule: fixers do not run whole suites). Not run here: the DB-backed tests and the three manual items.
- Denied (permission prompt, not retried): `agentq task outcome check --file logs/B-T011-4-final.md` (final message saved at worktree logs/B-T011-4-final.md). A human or the next round must run it.
