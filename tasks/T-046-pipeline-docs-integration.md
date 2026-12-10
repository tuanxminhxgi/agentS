---
id: T-046
title: Add the content pipeline docs and run the full check for requirement 04
status: todo
deps: [T-030, T-033, T-034, T-035, T-036, T-037, T-038, T-039, T-040, T-042, T-043, T-044, T-045]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run
  - grep -q "review:approve" docs/pipeline.md
  - grep -q "autoPublish" docs/pipeline.md
  - grep -q "AGENTS_PAUSE" docs/pipeline.md
  - grep -q "Ảnh minh họa" docs/pipeline.md
  - grep -q "docs/pipeline.md" README.md
  - agentq task tests affected --run
manual:
  - "With a test page in shadow mode (`autoPublish: false`), run `npm run cli -- pipeline:run --page <test-page-key>` on enough days to collect 20 drafts, read all 20 with `review:show`, and rate each (accurate, on-niche, readable Vietnamese, credit line present, year stated for old news). Turn `autoPublish` on for that page only if the ratings are acceptable."
  - "Open 3 rendered PNGs from that run: Vietnamese diacritics correct, text inside the card, page handle visible."
owner: null
updated: 2026-12-10T16:41:55.985Z
complexity: S
tier: light
domains: []
touches:
  - docs/pipeline.md
  - README.md
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-046 · Add the content pipeline docs and run the full check for requirement 04

Area: content-pipeline
Depends on: T-030, T-033, T-034, T-035, T-036, T-037, T-038, T-039, T-040, T-042, T-043, T-044, T-045
File: `docs/pipeline.md`
Requirement: `requirements/04-content-pipeline.md`

## Goal
The owner runs 50 pages and needs one place that explains how a day of posts is planned, written, checked,
illustrated and scheduled, how to use shadow mode and the review queue, and how to stop everything. This task also
runs the whole suite once requirement 04 is complete (`npm run check` acceptance criterion).

## Orchestration analysis
1. End goal: `docs/pipeline.md` exists and is linked from the README; typecheck, lint and the full test suite pass.
2. Subtasks: (a) read the merged code (`src/pipeline/**`, `src/cli/commands/pipeline.ts`, the `pipeline` config
   block and the page `content` block, `0003_pipeline.sql`); (b) write the doc; (c) README link; (d) full check.
3. Dependencies between subtasks: (a) -> (b) -> (c); (d) last.
4. What can run independently or in parallel: T-041 (its docs line is added by T-041's own handoff or a later docs
   pass; the doc describes the `image.stock.provider` setting either way). `README.md` is also edited by T-011,
   T-019 and T-030; this task comes after T-030.
5. Expertise and tools: reading TypeScript, technical writing, the queue's full-suite run.
6. Validation: the greps in verify prove the key sections exist; `npx vitest run` is the full suite (integrating
   last task of the requirement). The manual checks are the requirement's "owner reads 20 shadow drafts" criterion
   and a visual check of real renders.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`; `npx vitest run`; the five
   `grep -q` lines; `agentq task tests affected --run`.

## Contract
- `docs/pipeline.md` sections: Overview (the stages: slots -> article pick -> brief -> write -> guards -> review ->
  rewrite -> image -> schedule, and the slot lifecycle) · Page `content` settings (every key with default, formats,
  hook styles, A/B arms) · Grounding and safety (facts only from the article, the credit line, old news states its
  year, sensitivity skip, untrusted-data handling, model roles `planner` / `writer` / `reviewer` and Q-004) · Guards
  (each rule) · Review (threshold, rewrites, drop reasons; Q-007) · Images (templates, backgrounds, stock attribution,
  AI label `Ảnh minh họa được tạo bằng AI.` and why AI images are never re-encoded; Q-008) · Shadow mode and the
  review queue (`autoPublish`, `review:list`, `review:show`, `review:approve`) · Stopping (`AGENTS_PAUSE=1`, per-page
  pause, `paused` config) · Commands (`pipeline:run` options, output, exit codes, `--dry-run`) · The `pipeline`
  config block (every key with default) · Provenance (the `pipeline.slot` event fields) · Troubleshooting (each
  drop reason, `waiting-batch`).
- `README.md`: one line in the docs list linking `docs/pipeline.md`. Nothing else changes there.

## Work
- [ ] Read the merged code listed in subtask (a); document what the code does, not what the task files planned.
- [ ] Write `docs/pipeline.md`; add the README link.
- [ ] Run every verify line.

## Done when (each item checkable by a command)
- [ ] `npx vitest run` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] the five `grep -q` lines exit 0

## Do not
- Change code; a mismatch between code and the planned contract goes in the Handoff log (or a bug file).
- Put real page ids, captions from real pages or secrets in the docs.

## Handoff log
- planner 2026-12-10: final docs + integration task of requirement 04; carries `npm run check` and the manual
  "owner reads 20 shadow-mode drafts" criterion. T-041 is not a dependency so the docs do not wait for the stock
  photo key; the doc covers the setting either way.
