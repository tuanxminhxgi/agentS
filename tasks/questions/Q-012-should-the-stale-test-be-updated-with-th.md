---
id: Q-012
title: "Should the stale test be updated, with the marker set so a fixer can edit it?"
status: closed
blocks: [B-T011-4]
source: fixer
updated: 2026-12-11T20:05:12.220Z
---

## Question
Should the stale test be updated, with the marker set so a fixer can edit it?

## Options
- A: Set test-defect: true (or stale-test: true with status: open) on B-T011-4 so a fixer updates the expected object to include meta, runner and watchdog.
- B: Update test/core/config.test.ts directly by a human, adding those three sections as the ingest line does.

## Recommendation
A, so the change goes through the normal fixer path.

## Answer
A, so the change goes through the normal fixer path.
