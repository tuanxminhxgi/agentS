---
id: Q-014
title: "Should QA or a human set test-defect: true on B-T011-4 so a fixer can add meta, runner and watchdog to the expected obj…"
status: open
blocks: [B-T011-4]
source: fixer
updated: 2026-12-12T00:46:55.127Z
applies: test-defect
---

## Question
Should QA or a human set test-defect: true on B-T011-4 so a fixer can add meta, runner and watchdog to the expected object in test/core/config.test.ts?

The defect is in a test the fixer may not edit.

## Options
- A: A person edits test/core/config.test.ts by hand (QA wrote the test)

## Recommendation
No option is recommended: test/core/config.test.ts is not in both the bug's and the parent's touches, so QA wrote it.

## Answer
