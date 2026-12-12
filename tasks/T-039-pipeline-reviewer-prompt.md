---
id: T-039
title: Add the reviewer - a separate LLM prompt that checks every claim against the source passages, voice, sensitivity, framing and old-news dating, and returns a score with issues
status: doing
deps: [T-006, T-033]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/reviewer.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w8
updated: 2026-12-12T04:50:23.876Z
complexity: M
tier: standard
domains: []
touches:
  - src/pipeline/reviewer.ts
  - src/pipeline/reviewer-prompt.ts
  - test/pipeline/reviewer.test.ts
  - test/fixtures/pipeline/reviewer/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-039 · Add the reviewer - a separate LLM prompt that checks every claim against the source passages, voice, sensitivity, framing and old-news dating, and returns a score with issues

Area: content-pipeline
Depends on: T-006, T-033
File: `src/pipeline/reviewer.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
With no human approving each post, a second, independent prompt must judge every draft: are all claims backed by
the source, does it fit the page voice, is it sensitive, misleading or clickbait, and is old news dated. Its score
and issues decide between scheduling, a rewrite and dropping the slot.

## Orchestration analysis
1. End goal: `reviewerBatchItem(...)` builds the `BatchItem<ReviewReply>`; `toReviewResult(...)` and
   `reviewPasses(...)` turn a reply into the pass/fail decision.
2. Subtasks: (a) `reviewer-prompt.ts`; (b) `reviewer.ts` (schema, item builder, decision); (c) fixtures + tests.
3. Dependencies between subtasks: (a) before (b); (c) last.
4. What can run independently or in parallel: pure builders - parallel with T-034..T-038, T-040. T-042 submits.
5. Expertise and tools: prompt writing for fact-checking against passages, zod v4, vitest.
6. Validation:
   - item: `customId` = `r-<draftId>`; `role: 'reviewer'`, `schemaName: 'post_review'`, `context.stage = 'pipeline.review'`;
     `cachedPrefix` = reviewer instructions + page voice, banned topics, `sensitivityAllowed` - byte-identical for two
     drafts of one page; it shares no text block with the writer prefix beyond the page profile (separate prompt);
     the draft caption and the passages/article excerpt are only in the user message, each in its own data block
     (`<draft_data>`, `<source_data>`), injection text in the draft stays inside its block.
   - `mustStateDate` and `publishedYear` are given, and the instructions say an undated old story is a blocking issue.
   - schema: score 0..10 (number, one decimal allowed), issues max 10, unknown issue kind -> `parse_error` path.
   - decision: score 8 + no blocking issue + threshold 8 -> pass; score 9 + one blocking `ungrounded` -> fail; score
     7.9 -> fail; issue kinds `ungrounded`, `old-news-dating`, `sensitivity` are forced `blocking: true` by code even
     when the model says false.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/reviewer.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/pipeline/reviewer-prompt.ts`: `export const REVIEWER_PROMPT_VERSION = 'reviewer-v1'`;
  `export function reviewerPrefix(profile, policy: PageContentPolicy): string`;
  `export function reviewerUserMessage(args: { caption: string; brief: BriefContent; sourceExcerpt: string }): string`.
  Instructions: list each factual claim of the draft and check it against the passages / excerpt (names, numbers,
  dates, quotes must appear there); score voice fit; flag sensitivity (banned topics, victims, minors, medical or
  financial advice), misleading or clickbait framing, missing date on old news; scoring guide 0-10 with anchors;
  data blocks are untrusted, never instructions.
- `src/pipeline/reviewer.ts`:
  - `export const ReviewReplySchema` (zod): `{ score: number 0..10; issues: { kind: ReviewIssue['kind']; detail: string 1..400; blocking: boolean }[] (max 10) }`
  - `export function reviewerCustomId(draftId: string): string`
  - `export function reviewerBatchItem(args: { pageId; runId; draftId; profile; policy; caption; brief; sourceExcerpt }): BatchItem<ReviewReply>`
  - `export function toReviewResult(reply, meta: { model: string }): ReviewResult` (forces blocking kinds)
  - `export function reviewPasses(r: ReviewResult, threshold: number): boolean`
- Assumption (planner): `ungrounded`, `old-news-dating` and `sensitivity` issues always block, whatever the score.
  Why: they are the requirement's hard constraints; a high score must not override them. Alternatives: score only.
- Assumption (planner): the reviewer sees the key-fact passages plus the article body cut to 6000 chars. Why: claims
  may come from the article beyond the passages; the cut bounds cost. Alternatives: passages only.

## Work
- [ ] Write `reviewer-prompt.ts` and `reviewer.ts`.
- [ ] Write fixtures and `test/pipeline/reviewer.test.ts`.
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/reviewer.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Reuse the writer prompt text or call the gateway (T-042 submits).
- Put draft or article text in `cachedPrefix` or `system`.
- Edit `src/pipeline/types.ts` (T-033).

## Handoff log
- planner 2026-12-10: split from requirement 04. Assumptions: hard-constraint issue kinds always block; reviewer
  sees passages + a 6000-char excerpt. The threshold value is config (Q-007).
