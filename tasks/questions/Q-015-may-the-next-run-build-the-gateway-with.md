---
id: Q-015
title: "May the next run build the gateway with `--setting-sources ''` and `--tools ''` unchecked, or will you allow the probe …"
status: closed
blocks: [T-010]
source: worker
updated: 2026-12-12T04:51:50.638Z
---

## Question
May the next run build the gateway with `--setting-sources ""` and `--tools ""` unchecked, or will you allow the probe `claude --setting-sources "" --tools "" --version` first?

## Options
- A: Build now with the two empty-value flags unchecked; a human or the verifier checks them on a real CLI.
- B: Allow the single command `claude --setting-sources "" --tools "" --version`, then build.
- C: Allow `agentq task outcome check` and the probe, so the next run can finish and verify in one pass.

## Recommendation
A. The tests use a fake runner, so the flags can be checked on a real CLI after the code lands.

## Answer
A. The tests use a fake runner, so the flags can be checked on a real CLI after the code lands.
