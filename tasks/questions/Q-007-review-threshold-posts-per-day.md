---
id: Q-007
title: What reviewer score may auto-publish (proposal 8/10), and how many posts per page per day by default (proposal 2)?
status: closed
blocks: []
updated: 2026-12-10T16:39:10.632Z
---

## Question
Requirement 04 lists both as open questions for the owner. Neither blocks a task: the code reads
`pipeline.review.threshold` from `config/app.yaml` (T-033 sets 8) and `postsPerDay` from each page profile (the
template shows 2). The answer only changes those values and the docs (T-046).

They are product and risk decisions, so they are the owner's:
- A higher threshold drops more slots (fewer posts, fewer mistakes). With at most 2 rewrites, a slot that cannot
  reach the threshold is dropped and logged, never posted.
- More posts per page per day means more reach but more LLM spend (each slot costs 1 brief + up to 3 writer and
  3 reviewer calls) and a higher chance of low-quality posts on thin news days.
- Shadow mode (`autoPublish: false`) is the default, so nothing is published until the owner turns it on per page
  after reading 20 drafts. The threshold matters from that moment.

## Options
- A: threshold 8, 2 posts per page per day (the requirement's proposals).
- B: threshold 7, 3 posts per day - more volume, more risk.
- C: threshold 9, 1 post per day - very conservative.
- D: A to start, then set the threshold per page after the shadow-mode reading (the code would need a per-page
  override; a small follow-up task).

## Recommendation
A. It matches the requirement's proposal, and the shadow-mode reading of 20 drafts will show whether 8 drops too
many good drafts or lets weak ones through. Revisit then.

## Answer
A. It matches the requirement's proposal, and the shadow-mode reading of 20 drafts will show whether 8 drops too
many good drafts or lets weak ones through. Revisit then.

(decided by autopilot, 2026-12-10: the question's own recommendation — review it in the pull request and change it if it is wrong)
