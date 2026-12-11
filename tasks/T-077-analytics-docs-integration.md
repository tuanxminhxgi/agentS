---
id: T-077
title: Document the analytics feedback loop - metrics windows, report, playbooks, experiments and the analyst - and run the full check
status: todo
deps: [T-064, T-068, T-069, T-070, T-072, T-073, T-074, T-075, T-076]
gate: none
verify:
  - npm run check
  - grep -q "analytics:collect" docs/analytics.md
  - grep -q "analytics:report" docs/analytics.md
  - grep -q "playbook:show" docs/analytics.md
  - grep -q "objective" docs/analytics.md
  - grep -q "minSamples" docs/analytics.md
  - grep -q "docs/analytics.md" README.md
  - agentq task tests affected --run
manual:
  - "With a real page and META_SYSTEM_USER_TOKEN set, publish (or pick) a post that is more than 24 hours old, run `npm run cli -- analytics:collect --page <key>`, then `npm run cli -- analytics:report --page <key>`. The report counts the post and shows a reach that matches Meta Business Suite for that post (within Meta's own reporting delay)."
complexity: S
tier: light
domains: []
touches:
  - docs/analytics.md
  - README.md
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: analytics-feedback
workflow: null
updated: 2026-12-11T10:53:34.337Z
---

# T-077 · Document the analytics feedback loop - metrics windows, report, playbooks, experiments and the analyst - and run the full check

Area: analytics-feedback
Depends on: T-064, T-068, T-069, T-070, T-072, T-073, T-074, T-075, T-076
File: `docs/analytics.md`
Requirement: `requirements/05-analytics-feedback.md`

## Goal
The owner runs this system alone. One page explains what is measured, when, how to read the report, what a playbook
is, how experiments are compared, and how to check or override what the analyst wrote. This is also the integrating
task of requirement 05, so it runs the full check.

## Orchestration analysis
1. End goal: `docs/analytics.md` exists and is linked from `README.md`; `npm run check` is green with all of
   requirement 05 merged.
2. Subtasks: (a) the doc; (b) the README link; (c) the full check.
3. Dependencies between subtasks: (a) before (b); (c) last.
4. What can run independently or in parallel: nothing else of requirement 05 (it documents T-068..T-076, with T-074
   as the pipeline wiring). It waits for T-064 because both add a line to `README.md` and T-064 creates `docs/`.
5. Expertise and tools: reading the merged `src/analytics/**`, `src/cli/commands/analytics.ts`, the brief prompt
   change in `src/pipeline/brief-prompt.ts`; markdown.
6. Validation: the doc covers:
   - the metrics windows (`24h`, `7d`), overdue catch-up after missed runs, deleted posts, daily page snapshots;
   - the `analytics.*` config keys and the page `analytics.objective` override; the default objective is `reach`
     (Q-010 = A);
   - `npm run cli -- analytics:collect [--page <key>] [--dry-run] [--analyst]`, `analytics:report --page <key>
     [--json]`, `playbook:show --page <key> [--version n]`, with a short sample report;
   - how to read the report: sample counts, `ít dữ liệu` below `minSamples`, no significance test, and the
     follower-growth fallback to reach;
   - playbooks: versioned, written weekly from aggregates only (never comments, captions or articles), never touching
     safety rules, a playbook can only narrow the profile's lists; how experiments are applied to picks;
   - where it runs: the analytics stage of `run:daily`; dry-run makes no Meta or LLM call;
   - events `analytics.collect` and `analytics.playbook`.
   The README gets one line linking the doc.
7. Done condition (same as the verify commands): `npm run check`; the `grep -q` lines of `verify`;
   `agentq task tests affected --run`.

## Contract
- `docs/analytics.md`: new; English, short sections, every command copy-pasteable.
- `README.md`: one line in the existing docs list pointing to `docs/analytics.md`. Nothing else changes there.

## Work
- [ ] Read the merged analytics code and write `docs/analytics.md`.
- [ ] Add the README link.
- [ ] Run `npm run check` and the greps.

## Done when (each item checkable by a command)
- [ ] `npm run check` exits 0 with `TEST_DATABASE_URL` set
- [ ] every `grep -q` line of `verify` exits 0

## Do not
- Change code or tests; a bug found while writing goes in the Handoff log or a bug file.
- Document commands or keys that do not exist in the merged code.
- Paste real tokens, page ids, URLs with credentials, or the owner's paths into the doc.

## Handoff log
- planner 2026-12-11: docs + integration task of requirement 05; carries the requirement's manual check (a real
  post older than 24 h is collected and its reach shows in the report). Q-010 = A (reach) matches the defaults.
