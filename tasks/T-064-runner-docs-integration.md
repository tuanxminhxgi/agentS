---
id: T-064
title: Document the daily runner - run:daily, dry-run, catch-up, lock, timer install and uninstall - and run the full check
status: todo
deps: [T-061, T-062, T-063]
gate: none
verify:
  - npm run check
  - grep -q "run:daily" docs/daily-runner.md
  - grep -q "schedule:install" docs/daily-runner.md
  - grep -q "schedule:uninstall" docs/daily-runner.md
  - grep -q "journalctl --user" docs/daily-runner.md
  - grep -q "enable-linger" docs/daily-runner.md
  - grep -q "AGENTS_PAUSE" docs/daily-runner.md
  - grep -q "docs/daily-runner.md" README.md
  - agentq task tests affected --run
manual:
  - "Run `npm run cli -- schedule:install`, then power the machine off across the configured run time (default 05:30) and boot it again. After logging in, `journalctl --user -u agents-daily.service` shows exactly one catch-up run with its summary line, and `npm run cli -- schedule:uninstall` removes the timer."
complexity: S
tier: light
domains: []
touches:
  - docs/daily-runner.md
  - README.md
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
owner: null
updated: 2026-12-10T17:04:59.039Z
---

# T-064 · Document the daily runner - run:daily, dry-run, catch-up, lock, timer install and uninstall - and run the full check

Area: daily-runner
Depends on: T-061, T-062, T-063
File: `docs/daily-runner.md`
Requirement: `requirements/07-daily-runner.md`

## Goal
The owner runs this system alone on a laptop. One page explains how the day runs, how to try it safely, how to
install and remove the timer, and where to look when something went wrong. This is also the integrating task of
requirement 07, so it runs the full check.

## Orchestration analysis
1. End goal: `docs/daily-runner.md` exists and is linked from `README.md`; `npm run check` is green with all of
   requirement 07 merged.
2. Subtasks: (a) the doc; (b) the README link; (c) the full check.
3. Dependencies between subtasks: (a) before (b); (c) last.
4. What can run independently or in parallel: nothing else of requirement 07 (it documents T-057..T-063).
5. Expertise and tools: reading the merged `src/runner/**` and `src/cli/commands/{run-daily,schedule}.ts`; markdown.
6. Validation: the doc covers - the stage order; `npm run cli -- run:daily [--page <key>] [--dry-run] [--json]`
   with a sample summary; what `--dry-run` guarantees (no Meta write, no batch submission, pages treated as shadow,
   watchdog reports only); re-running and resuming (every stage is idempotent; `previous run ... did not finish`);
   catch-up (only future slots, never back-dated; overdue metrics are the analytics collector's job, not wired until
   requirement 05); the lock (exit 75, where the lock file lives, what to do with a stale one); global pause
   (`pipeline.paused` / `AGENTS_PAUSE=1` skips the pipeline only); `runner.*` config keys; `schedule:install`,
   `--print`, `schedule:uninstall`, `systemctl --user list-timers`, `journalctl --user -u agents-daily.service`, and
   `loginctl enable-linger` as an optional owner action; the events written (`run.daily.start`, `run.stage`,
   `run.daily.end`). The README gets one line linking the doc.
7. Done condition (same as the verify commands): `npm run check`; the `grep -q` lines of `verify`;
   `agentq task tests affected --run`.

## Contract
- `docs/daily-runner.md`: new; English, short sections, every command copy-pasteable.
- `README.md`: one line in the existing docs list pointing to `docs/daily-runner.md`. Nothing else changes there.

## Work
- [ ] Read the merged runner code and write `docs/daily-runner.md`.
- [ ] Add the README link.
- [ ] Run `npm run check` and the greps.

## Done when (each item checkable by a command)
- [ ] `npm run check` exits 0 with `TEST_DATABASE_URL` set
- [ ] every `grep -q` line of `verify` exits 0

## Do not
- Change code or tests; a bug found while writing goes in the Handoff log or a bug file.
- Document commands or keys that do not exist in the merged code.
- Paste real tokens, URLs with credentials, or the owner's paths into the doc.

## Handoff log
- planner 2026-12-11: docs + integration task of requirement 07; carries the requirement's manual check (timer,
  reboot, one catch-up run in the journal).
