---
id: T-063
title: Add schedule:install and schedule:uninstall - a systemd user timer with boot catch-up for run:daily
status: todo
deps: [T-057, T-062]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/runner/systemd.test.ts test/cli/schedule-commands.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-11T01:28:27.867Z
complexity: M
tier: standard
domains: []
touches:
  - src/runner/systemd.ts
  - src/cli/commands/schedule.ts
  - src/cli/commands/index.ts
  - test/runner/systemd.test.ts
  - test/cli/schedule-commands.test.ts
  - test/fixtures/runner/systemd/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: daily-runner
workflow: null
---

# T-063 · Add schedule:install and schedule:uninstall - a systemd user timer with boot catch-up for run:daily

Area: daily-runner
Depends on: T-057, T-062
File: `src/runner/systemd.ts`
Requirement: `requirements/07-daily-runner.md`

## Goal
The machine is not always on. A user-level systemd timer runs `run:daily` at the configured times and, when the
machine was off at that time, once after it comes back - so the owner never has to remember to run it.

## Orchestration analysis
1. End goal: `schedule:install` writes a oneshot service + a persistent timer for the current repo, validates the
   calendar, reloads and enables the timer; `schedule:uninstall` reverses it; both are tested without touching the
   real `systemctl` or the real home directory.
2. Subtasks: (a) `renderUnits` (pure); (b) `resolveNpm`; (c) `installSchedule` / `uninstallSchedule` over an
   injected `exec` and directory; (d) CLI commands + `--print`; (e) registry; (f) tests + golden unit files.
3. Dependencies between subtasks: (a), (b) before (c); (c) before (d); (e) after (d); (f) last. Against other tasks:
   registry chain - after T-062 (context pack). Reads `app.runner.schedule` from T-057.
4. What can run independently or in parallel: parallel with T-061.
5. Expertise and tools: systemd unit syntax (context pack "Already known"), `node:fs/promises`, `node:path`,
   `node:os`, an injected `exec(cmd, args) -> { code, stdout, stderr }` (default `node:child_process` `execFile`),
   vitest with a temp `XDG_CONFIG_HOME`.
6. Validation: golden unit files plus a recording `exec` and a temp `XDG_CONFIG_HOME`, never the real systemd -
   - `test/runner/systemd.test.ts`: `renderUnits({ unitName: 'agents-daily', repoDir: '/home/o/agentS', npmPath:
     '/usr/bin/npm', nodeDir: '/usr/bin', times: ['05:30', '17:00'], timezone: 'Asia/Ho_Chi_Minh' })` equals the
     golden files `test/fixtures/runner/systemd/agents-daily.service` and `.timer` byte for byte: service has
     `Type=oneshot`, `WorkingDirectory=`, `ExecStart="/usr/bin/npm" run cli -- run:daily`, `SuccessExitStatus=75`,
     `Environment=PATH=...`, `TimeoutStartSec=4h`; timer has one `OnCalendar=*-*-* 05:30:00 Asia/Ho_Chi_Minh` line per
     time, `Persistent=true`, `AccuracySec=1min`, `Unit=agents-daily.service`, `WantedBy=timers.target`. A repo path
     with a space is quoted; a `%` becomes `%%`; a relative path or a newline in a path throws.
   - `resolveNpm`: `<dirname(execPath)>/npm` when it exists, else the first `npm` on `PATH`, else an error.
   - install (temp `XDG_CONFIG_HOME`, recording `exec`): calls `systemd-analyze calendar <expr>` for each time first
     and aborts without writing when one fails; writes both files under `<XDG_CONFIG_HOME>/systemd/user/`; then
     `systemctl --user daemon-reload`, `systemctl --user enable --now agents-daily.timer`; a second install overwrites
     the files and gives the same result; `loginctl show-user <user> --property=Linger` returning `Linger=no` adds a
     hint line `loginctl enable-linger <user>` - never executed.
   - uninstall: `systemctl --user disable --now agents-daily.timer`, both files removed, `daemon-reload`; when the
     files do not exist -> `not installed`, exit 0, no `systemctl` call.
   - `test/cli/schedule-commands.test.ts`: `schedule:install --print` prints both units and runs nothing; on a
     non-Linux `platform` -> exit 1 `systemd timers are Linux only`; a failing `systemctl` -> exit 1 with its stderr's
     first line; success prints the unit paths, the next run (`systemctl --user list-timers agents-daily.timer`
     first data line) and the uninstall command; `schedule:uninstall` prints what it removed.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/runner/systemd.test.ts test/cli/schedule-commands.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/runner/systemd.ts`:
  - `export interface UnitSpec { unitName: string; repoDir: string; npmPath: string; nodeDir: string; times: string[]; timezone: string }`
  - `export function renderUnits(spec: UnitSpec): { service: string; timer: string }`
  - `export type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>`
  - `export async function resolveNpm(deps: { execPath: string; env: NodeJS.ProcessEnv; exists: (p: string) => Promise<boolean> }): Promise<string>`
  - `export function userUnitDir(env: NodeJS.ProcessEnv, homeDir: string): string`
  - `export async function installSchedule(deps: { exec: Exec; unitDir: string; user: string }, spec: UnitSpec): Promise<{ servicePath: string; timerPath: string; lingerHint: string | null }>`
  - `export async function uninstallSchedule(deps: { exec: Exec; unitDir: string }, unitName: string): Promise<{ removed: string[] }>`
- `src/cli/commands/schedule.ts`:
  - `export function createScheduleCommands(deps?: { exec?: Exec; platform?: NodeJS.Platform; homeDir?: string; user?: string; execPath?: string; exists?: (p: string) => Promise<boolean> }): Record<'schedule:install' | 'schedule:uninstall', CliCommand>`
  - `schedule:install [--print] [--config-dir <path>]`, `schedule:uninstall [--config-dir <path>]`; unit name and times
    from `app.runner.schedule`, timezone from `app.timezone`, repo dir = `io.cwd`.
  - Exit codes: 0 ok; 1 not Linux, a command failed, npm not found; 2 bad arguments.
  - `export const scheduleCommands = createScheduleCommands()`.
- `src/cli/commands/index.ts`: add the two entries from `scheduleCommands`. Nothing else changes there.
- Assumption (planner): boot catch-up = `Persistent=true` on the timer, without an extra `OnBootSec=`. Why:
  `Persistent=true` runs one missed activation when the timer starts again, which is exactly "one catch-up run";
  `OnBootSec` would add a second run after every reboot even when nothing was missed. Alternatives: `OnBootSec=5min`
  plus a "ran recently" guard in the runner.
- Assumption (planner): lingering is only suggested, never enabled by the command. Why: it changes a system-wide
  login setting on the owner's machine; that stays the owner's action. Without it the catch-up runs at the owner's
  first login after boot. Alternatives: run `loginctl enable-linger` during install.

## Work
- [ ] Write `systemd.ts` and the golden unit files.
- [ ] Write `src/cli/commands/schedule.ts` and register it.
- [ ] Write both tests; run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/runner/systemd.test.ts test/cli/schedule-commands.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Run the real `systemctl`, `systemd-analyze` or `loginctl`, or write outside a temp dir, in any test.
- Install a system-level unit, use `sudo`, or enable lingering.
- Put secrets into the unit files (`main` loads `.env` itself from the working directory).

## Handoff log
- planner 2026-12-11: scheduling helper of requirement 07; registry chain after T-062. Assumptions:
  `Persistent=true` is the boot catch-up; lingering only suggested.
