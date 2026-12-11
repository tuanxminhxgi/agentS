---
id: Q-011
title: "How should the developer get the installed Claude CLI's flag names, which the task requires before writing claude-code.…"
status: closed
blocks: [T-010]
source: worker
updated: 2026-12-11T11:24:08.223Z
---

## Question
How should the developer get the installed Claude CLI's flag names, which the task requires before writing claude-code.ts?

## Options
- A: Reopen the task and have the developer run `claude --help` on its own, without `claude --version`.
- B: You run `claude --help`, save the output to logs/claude-help.txt in this worktree, then reopen the task.
- C: Reopen and let the developer use flag names from memory, marked unverified; you check them before first use.

## Recommendation
A. The task only needs the help text, and the denial named only the version command.

## Answer
A. The task only needs the help text, and the denial named only the version command.

(decided by autopilot, 2026-12-11: the question's own recommendation — review it in the pull request and change it if it is wrong)
