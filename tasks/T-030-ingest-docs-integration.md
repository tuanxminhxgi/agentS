---
id: T-030
title: Add the news ingestion docs and run the full check for requirement 03
status: todo
deps:
  - "T-011"
  - "T-020"
  - "T-021"
  - "T-022"
  - "T-023"
  - "T-025"
  - "T-026"
  - "T-027"
  - "T-028"
  - "T-029"
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run
  - grep -q "ingest:backfill" docs/ingestion.md
  - grep -q "archiveUrl" docs/ingestion.md
  - grep -q "robots.txt" docs/ingestion.md
  - grep -q "date_unknown" docs/ingestion.md
  - grep -q "docs/ingestion.md" README.md
  - agentq task tests affected --run
manual:
  - "Add one real source the owner has chosen to a test page profile, run `npm run cli -- ingest:run --page <test-page-key>` twice: the first run inserts articles (or reports `blocked` with a robots reason), the second inserts 0. Read 3 triage summaries in the `articles` table: neutral Vietnamese, relevance plausible for the niche."
  - "Run `npm run cli -- ingest:backfill --page <test-page-key> --from <a week ago> --to <yesterday>` on a source with a sitemap: inserted articles all have a `published_at` inside the range."
owner: null
updated: 2026-12-10T16:22:40.922Z
complexity: S
tier: light
domains: []
touches:
  - docs/ingestion.md
  - README.md
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-030 · Add the news ingestion docs and run the full check for requirement 03

Area: news-ingestion
Depends on: T-011, T-020, T-021, T-022, T-023, T-025, T-026, T-027, T-028, T-029
File: `docs/ingestion.md`
Requirement: `requirements/03-news-ingestion.md`

## Goal
The owner configures sources for 50 pages by hand and needs one place that explains the source kinds, archive
mode, the politeness rules, dedupe, the triage fields and the two commands. This task also runs the whole suite
once requirement 03 is complete (`npm run check` acceptance criterion).

## Orchestration analysis
1. End goal: `docs/ingestion.md` exists and is linked from the README; typecheck, lint and the full test suite pass.
2. Subtasks: (a) read the merged code (`src/ingest/**`, `src/cli/commands/ingest.ts`, the `ingest` config block,
   `0002_ingest.sql`); (b) write the doc; (c) README link; (d) full check.
3. Dependencies between subtasks: (a) -> (b) -> (c); (d) last.
4. What can run independently or in parallel: nothing of requirement 03 (it documents all of it). `README.md` is also
   edited by T-011 and T-019; it follows T-011 (which creates the README section layout), and the touches overlap
   keeps it apart from T-019.
5. Expertise and tools: reading TypeScript, technical writing, the queue's full-suite run.
6. Validation: the greps in verify prove the key sections exist; `npx vitest run` is the full suite (integrating
   last task of the requirement). The two manual checks need real sources, which only the owner can pick (Q-005).
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`; `npx vitest run`; the five
   `grep -q` lines; `agentq task tests affected --run`.

## Contract
- `docs/ingestion.md` sections: Overview (run vs backfill, what is stored, "source text is for grounding only and
  never published verbatim") · Configuring sources (the three kinds with a YAML example each, `enabled`,
  `maxItems`, `archiveUrl` placeholders, which sources backfill uses) · Politeness (robots.txt rules including the
  5xx rule, per-host delay and `Crawl-delay`, conditional requests, user agent, back-off on 429/503) · Extraction
  (fields, date cascade, `date_unknown` and why such articles are never old news, paywalled pages skipped, images
  never taken) · Dedupe (URL normalisation, `ingest_seen`, simhash distance) · Triage (fields, the five sensitivity
  flags, untrusted-data handling, model role `triage` and Q-004) · Commands (`ingest:run`, `ingest:backfill`,
  options, output, exit codes) · The `ingest` config block (every key with default) · Troubleshooting (`blocked`
  reasons, `parseError`, triage `failed` / `deferred`).
- `README.md`: one line in the docs list linking `docs/ingestion.md`. Nothing else changes there.

## Work
- [ ] Read the merged code listed in subtask (a); document what the code does, not what the task files planned.
- [ ] Write `docs/ingestion.md`; add the README link.
- [ ] Run every verify line.

## Done when (each item checkable by a command)
- [ ] `npx vitest run` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] the five `grep -q` lines exit 0

## Do not
- Change code; a mismatch between code and the planned contract goes in the Handoff log (or a bug file).
- Put real source lists, page ids or secrets in the docs.

## Handoff log
- planner 2026-12-10: final docs + integration task of requirement 03. The manual checks need owner-chosen real
  sources (Q-005); no code task waits for that answer. Written as T-029, renumbered to T-030 because the harness
  shifted the ingestion ids while they were being written (see the id map in `tasks/_context/news-ingestion.md`).
- 2026-12-10 owner (Q-006 = B, applied as the dependency edits of option A because a session may not move a task back to draft): deps
  rewritten to the new numbering from Q-006; the superseded stubs T-031 (`T-028-ingest-cli-commands.md`) and T-032 were deleted.
