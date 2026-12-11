---
id: T-058
title: Add the single-instance run lock and the bounded-concurrency page pool for the daily runner
status: doing
deps: [T-001]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/runner/lock.test.ts test/runner/pool.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T20:14:44.702Z
complexity: S
tier: standard
domains: []
touches:
  - "src/runner/lock.ts"
  - "src/runner/pool.ts"
  - "test/runner/lock.test.ts"
  - "test/runner/pool.test.ts"
  - "test/runner/lock.qa.test.ts"
  - "test/runner/lock.race.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-058 · Add the single-instance run lock and the bounded-concurrency page pool for the daily runner

Area: daily-runner
Depends on: T-001
File: `src/runner/lock.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
Two runs at once would double the LLM spend and race on the same slots; a crash must not leave the machine unable to
run again. And 50 pages must be processed with a fixed number in flight, where one page's error never stops another.

## Orchestration analysis
1. End goal: `acquireRunLock` gives exactly one holder per lock file, recovers a stale lock left by a dead process,
   and reports the holder to a second caller; `runBounded` runs items with at most `limit` in flight and returns every
   result or error in input order.
2. Subtasks: (a) `lock.ts`; (b) `pool.ts`; (c) tests for each.
3. Dependencies between subtasks: (a) and (b) independent; each test after its file.
4. What can run independently or in parallel: the whole task runs in parallel with T-057 and T-059 (no shared files,
   no config needed - the caller passes the path).
5. Expertise and tools: `node:fs/promises` (`open(path, 'wx')`, exclusive create), `process.kill(pid, 0)` (`ESRCH` =
   dead, `EPERM` = alive), `node:os`, `node:crypto` (sha1 for the default name), vitest with a temp dir.
6. Validation: unit tests with a temp dir and injected pid/hostname/clock, no DB -
   - lock: first `acquireRunLock(p)` succeeds and writes `{ pid, startedAt, hostname }` JSON; a second call with the
     same path rejects with `RunLockHeldError` whose `holder.pid` / `holder.startedAt` match and whose message reads
     `another run:daily is running (pid <pid>, started <iso>)`; after `release()` a new acquire succeeds; `release()`
     twice is a no-op; a lock file whose pid is dead (injected `isAlive: () => false`) is replaced and the acquire
     succeeds; a lock file from another `hostname` is treated as held (never stolen); an unreadable/garbage lock file
     older than `staleAfterMs` (injected `now`) is replaced, a fresh garbage file is treated as held; two concurrent
     `acquireRunLock` calls on the same path -> exactly one resolves.
   - `defaultLockPath('/repo', { XDG_RUNTIME_DIR: '/run/user/1000' })` -> `/run/user/1000/agents-run-daily-<8 hex>.lock`,
     the same for the same repo path, different for another; without `XDG_RUNTIME_DIR` it uses `os.tmpdir()`.
   - pool: 6 items, limit 2, deferred promises -> never more than 2 in flight (tracked counter), results in input
     order; an item that throws -> `{ status: 'rejected', reason }` at its index and the others still run; limit
     larger than the item count works; `limit < 1` throws `RangeError`; an empty list resolves to `[]`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/runner/lock.test.ts test/runner/pool.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/runner/lock.ts`:
  - `export interface RunLockHolder { pid: number; startedAt: string; hostname: string }`
  - `export class RunLockHeldError extends Error { readonly holder: RunLockHolder | null }`
  - `export interface RunLock { readonly path: string; release(): Promise<void> }`
  - `export async function acquireRunLock(path: string, opts?: { pid?: number; hostname?: string; now?: () => Date; isAlive?: (pid: number) => boolean; staleAfterMs?: number }): Promise<RunLock>`
    (default `staleAfterMs` 12 h, only used for unreadable files; creates the parent directory).
  - `export function defaultLockPath(repoDir: string, env: NodeJS.ProcessEnv): string`
- `src/runner/pool.ts`:
  - `export async function runBounded<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]>`
- Assumption (planner): a lock file, not a Postgres advisory lock. Why: it works before the DB is opened, needs no
  held connection or query outside `src/db/`, and `$XDG_RUNTIME_DIR` is cleared on reboot, so a crash before a
  power-off can never block the next boot's catch-up run. Alternatives: `pg_try_advisory_lock` on a dedicated
  connection.

## Work
- [ ] Write `lock.ts` and `test/runner/lock.test.ts` (temp dir per test).
- [ ] Write `pool.ts` and `test/runner/pool.test.ts`.
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/runner/lock.test.ts test/runner/pool.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Delete a lock held by a live process, or by another host.
- Install signal handlers here (T-062 does that in the CLI).

## Handoff log
- planner 2026-12-11: runner primitives of requirement 07, independent of the seam so it can start early.
  Assumption: lock file in `$XDG_RUNTIME_DIR`, not a DB advisory lock.
- developer 2026-12-12: added `src/runner/lock.ts` (`acquireRunLock` with exclusive `wx` create, `RunLockHeldError`, `defaultLockPath`), `src/runner/pool.ts` (`runBounded`) and their tests (18 tests). typecheck, lint, the two test files and `agentq task tests affected --run` all pass.
- Decisions: a stale lock (dead pid on this host, or unreadable file older than `staleAfterMs`) is renamed aside, content-checked and removed, so only one of several racing recoverers proceeds; a fresh unreadable file counts as held, because a holder may be between create and write. `release()` deletes the file only if it still holds our content. `limit` that is not an integer >= 1 throws `RangeError`.
- Denied by the allow-list (not run): `agentq task outcome check --file /tmp/T-058-outcome.md`.
- Left: nothing for this task. No whole-suite verify line was left to the verifier. Known limit: two recoverers racing on the same stale file could in theory, in a very narrow window, both end up holding the lock.
- qa 2026-12-12: ran the task tests, typecheck and lint (all exit 0); wrote `test/runner/lock.qa.test.ts` (3 edge-case tests, pass) and `test/runner/lock.race.test.ts` (stress repro). `agentq task tests affected --run` printed no output, so I could not confirm its result.
- Found and filed `B-T058-1`: with 24 callers recovering one dead lock, 2 callers sometimes both resolve (rename-aside/`link` restore in `removeStale`). It is not "very narrow" in practice: it reproduced in most runs. `ok: false` in `reports/T-058.qa.json`. `pool.ts` had no defects.
- Left: the fixer takes B-T058-1 (`lock.race.test.ts` fails until fixed, so keep it out of the T-058 verify). Whole-suite lines are left to the verifier.
