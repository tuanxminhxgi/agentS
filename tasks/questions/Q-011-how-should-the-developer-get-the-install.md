---
id: Q-011
title: "How should the developer get the installed Claude CLI's flag names, which the task requires before writing claude-code.…"
status: open
blocks: [T-010]
source: worker
updated: 2026-12-11T11:03:39.355Z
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
