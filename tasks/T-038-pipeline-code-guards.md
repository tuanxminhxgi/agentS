---
id: T-038
title: Add the code guards - length, banned words and topics, link policy, phone numbers and emails, repetition, old-news year, verbatim copy, source credit, hashtags, AI label
status: doing
deps: [T-027, T-033]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/guards.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w5
updated: 2026-12-12T06:17:27.224Z
complexity: M
tier: standard
domains: []
touches:
  - "src/pipeline/guards.ts"
  - "test/pipeline/guards.test.ts"
  - "test/fixtures/pipeline/guards/**"
  - "test/pipeline/guards-bare-domain.test.ts"
  - "test/pipeline/guards-invisible-chars.test.ts"
  - "test/pipeline/guards-phone-percent.test.ts"
  - "test/pipeline/guards-phone-separators.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-038 · Add the code guards - length, banned words and topics, link policy, phone numbers and emails, repetition, old-news year, verbatim copy, source credit, hashtags, AI label

Area: content-pipeline
Depends on: T-027, T-033
File: `src/pipeline/guards.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
Rules that can be checked exactly must not depend on an LLM's judgement. Every caption passes these deterministic
guards before the reviewer sees it and again right before scheduling, and each failure is a concrete issue the
writer can fix.

## Orchestration analysis
1. End goal: `runGuards(input)` returns a `GuardReport` listing every failed rule with a fixable detail.
2. Subtasks: (a) text normalisation helpers (NFC, Vietnamese-aware lower-casing, word tokens); (b) one function per
   rule; (c) `runGuards` aggregating; (d) tests per rule.
3. Dependencies between subtasks: (a) first; (b) rules independent; (c), (d) last.
4. What can run independently or in parallel: pure code - parallel with T-034..T-037, T-039, T-040.
5. Expertise and tools: Unicode/Vietnamese text (diacritics, `đ`), regexes for URLs/phones/emails (Vietnamese phone
   formats `0xxx xxx xxx`, `+84 ...`, with dots/spaces/dashes), simhash from T-027, vitest.
6. Validation (one passing caption fixture; for each rule at least one failing and one near-miss passing case):
   - `length`: body (caption without hashtags/credit/label lines) below `minChars` or above `maxChars`.
   - `banned`: a banned word or topic phrase from the profile or `guards.bannedWords`, case- and diacritic-aware on
     whole words (`cờ bạc` matches `Cờ Bạc`, does not match inside another word).
   - `links`: any URL / bare domain (`abc.vn`) with `links: none`; with `links: source` only the brief's source URL is allowed.
   - `contact`: phone numbers (`0912 345 678`, `+84 912.345.678`, `(028) 3822 1234`) and emails; a year (`2019`),
     a date (`3/5/2024`), a price (`1.200.000 đồng`) and a percentage are not phone numbers.
   - `repetition`: simhash of the body within `repetitionMaxHamming` of a recent caption -> fail naming that draft id;
     an exact repeat of the opening sentence of a recent caption also fails.
   - `old-news-year`: `mustStateDate` and the 4-digit `publishedYear` absent from the body -> fail; present -> pass;
     `mustStateDate: false` never fails.
   - `verbatim`: a run of more than `verbatimMaxWords` consecutive words equal to the source passages/body (after
     normalisation) -> fail quoting the first words; text inside quotation marks (“...”, "...") up to 40 words is exempt.
   - `source-credit`: the line `Nguồn: <sourceName>` missing.
   - `hashtags`: more than `hashtags.max`, a hashtag in the body, or a banned word inside a hashtag.
   - `ai-label`: `aiGenerated` and the label line missing; label present without an AI image also fails (no false labels).
   - the report lists every failing rule (no early exit), `ok` only when there is none.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/guards.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/pipeline/guards.ts`:
  - `export interface GuardInput { caption: string; body: string; hashtags: string[]; brief: Pick<BriefContent, 'mustStateDate' | 'publishedYear' | 'sourceName' | 'sourceUrl' | 'keyFacts'>; sourceText: string; policy: PageContentPolicy; bannedTopics: string[]; guards: PipelineConfig['guards']; recent: { draftId: string; caption: string; fingerprint: string | null }[]; image: { aiGenerated: boolean; aiLabel: string } }`
  - `export function runGuards(input: GuardInput): GuardReport`
  - `export function captionFingerprint(body: string): string` (`simhash64` with `shingleWords: 3`) - stored in
    `drafts.fingerprint` by T-042 so later repetition checks need no recomputation.
  - one exported function per rule (`checkLength`, `checkBanned`, ... ) returning `GuardFinding[]`.
- Assumption (planner): banned topics are matched as phrases in the text (code), and their meaning is also given to
  the reviewer (T-039). Why: code catches the exact words, the reviewer catches paraphrases. Alternatives: reviewer only.
- Assumption (planner): `verbatimMaxWords` 12 with a quotation-mark exemption. Why: catches copied sentences while
  allowing a short attributed quote. Alternatives: no exemption.

## Work
- [ ] Write `guards.ts`.
- [ ] Write fixtures (captions, a source text, recent captions) and `test/pipeline/guards.test.ts` per the analysis.
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/guards.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Call an LLM, read the DB or the network.
- Edit `src/ingest/dedupe.ts` (T-027) or `src/pipeline/types.ts` (T-033).

## Handoff log
- planner 2026-12-10: split from requirement 04; carries the acceptance "guard tests for each rule" and the year
  check of "an old article produces a post containing its year". Assumptions: phrase matching + reviewer for
  paraphrases; 12-word verbatim limit with a quote exemption.
- developer 2026-12-12: wrote `src/pipeline/guards.ts` (`runGuards`, `captionFingerprint`, one `check*` per rule, findings
  in `GUARD_RULES` order, no early exit) and `test/pipeline/guards.test.ts` (116 tests) + fixtures in `test/fixtures/pipeline/guards/`.
- Decisions: banned/length/year/verbatim/repetition look at `body`; links/contact at the caption minus the code-built
  `Nguồn:` line (a source name like `vnexpress.net` is not a link). Bare domains need a known TLD list. Phones are matched by
  shape (0-prefixed 10-11 digits, +84/0084, 1800/1900 hotlines), so years, dates, prices, percentages pass; 8-digit local numbers without area code are not caught.
  Repetition: simhash via `findNearDuplicate`; a null/malformed stored fingerprint is recomputed from the stored caption with credit/label/hashtag lines removed;
  opening-sentence repeat needs >= 3 words (avoids "Chào bạn."). Hashtag banned check splits camelCase/underscore, or matches the whole tag with spaces removed.
- Verified: vitest guards 116/116, typecheck, lint exit 0; `agentq task tests affected --run` printed nothing and did not fail. No whole suite run (verifier's).
  Left: T-042 must pass `recent` (within `repetitionLookbackDays`) and store `captionFingerprint(body)`.
- developer 2026-12-12 (self-review): fixed missed phones in brackets or joined by `/`, dotted date + number read as a phone,
  numeric ids in URLs read as phones (contact now skips http/www URLs), `.me`/`.co`/`.gle` links, and `tuý`/`túy` tone placement in banned words.
  Verified: guards 124/124, typecheck, lint exit 0. Known limit: a run like `0912 345 678 - 0987 654 321` fails but names only the first number.
  Denied (needs approval), so the outcome block is unchecked: `agentq task outcome check --file /tmp/T-038-developer-outcome.md`.
- qa 2026-12-12 (INCOMPLETE, stopped on a denial): guards test 124/124; typecheck, lint and `agentq task tests affected --run` printed no errors (exit codes not captured). No QA tests or bug files written; no whole suite run.
  Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-038 && agentq task tests affected --run; echo "exit=$?"; ls tasks | grep -i '^B-'; cat vitest.config.ts`
  Suspects from reading `guards.ts`, NOT reproduced, so not filed: (1) `checkContact` skips a whole digit run followed by `%` (`0912 345 678 - 50%`); (2) `HOTLINE` matches the year range `1900-1945`; (3) `openingSentence` cuts at `TP. `, so different openings can read as a repeat;
  (4) `youtu.be/...` passes `links: none` (`be` not in `TLDS`); (5) non-breaking spaces split a phone number; (6) `checkAiLabel` accepts the label mid-sentence, not only as its own line. Left: reproduce these and file bugs for the confirmed ones.
- qa 2026-12-12 (reproduction pass): all four reviewer findings reproduced (18/18 new cases fail); filed B-T038-1..4, one repro test each in `test/pipeline/guards-*.test.ts`; verdict in `reports/T-038.qa-repro.json`; typecheck and lint pass.
  Decided: `found_by: security` (the reviewer's role), severity medium as claimed. No product code changed. The `verify:` task list and `agentq task tests affected --run` were not rerun in this pass (left to the verifier).
  Left: fix the four bugs. Suspects (2), (3) and (6) of the earlier QA entry were outside this pass and remain unverified.
- qa 2026-12-12 (after fixer B-T038-1; INCOMPLETE, stopped on a denial): read the diff and the B-T038-1 bug file; ran no tests, typecheck or lint. `reports/T-038.qa.json` is ok=false.
  Denied: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-038 && git log --all --oneline --stat -6 -- 'tasks/B-T038*' && git worktree list && agentq task status`
  Left: from reading `guards.ts`, the B-T038-2..4 cases (percent after a phone, NBSP/en-dash separators, invisible characters) are still unfixed, and Glob found no bug files for them (only B-T038-1) - someone needs to file or restore them. Then run the task's verify commands.
