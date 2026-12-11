---
id: Q-010
title: Which metric should the analytics loop optimise by default - reach, engagement rate, or follower growth?
status: closed
blocks: []
updated: 2026-12-11T01:28:27.259Z
---

## Question
Requirement 05 leaves this open: "Which metric is the primary objective per page: reach, engagement rate, or
follower growth?" No task waits for the answer. The code computes all three. `analytics.objective` in
`config/app.yaml` (T-068) picks the default, and a page profile can override it (`analytics.objective`). The
answer only changes that default value and the docs (T-076). Until then T-068 writes `reach`.

It is the owner's call because it is product direction. The objective decides what the weekly analyst tells each
page to do more of. Each metric pushes the content a different way:
- **Reach** (`post_media_view`): how many people saw the post. It favours broad, timely, eye-catching posts, and it
  matches the goal "grow viewers" most directly. Comparisons are per post, so experiments get results fastest.
- **Engagement rate** ((clicks + reactions) / reach): how strongly viewers responded. It favours questions, opinions
  and niche topics. On small pages it is noisy, and it can reward bait-like hooks, which the reviewer already
  penalises.
- **Follower growth** (daily `page_follows`): the long-term asset. It is page-level, so one post cannot be credited
  with it. Per-attribute and per-arm comparisons would fall back to reach anyway, and the playbook would learn
  slowly.

## Options
- A: Reach for every page (the default now).
- B: Engagement rate for every page.
- C: Follower growth for every page (attribute comparisons still use reach).
- D: Reach by default, and set engagement rate per page for niche pages with a loyal audience (a page profile line;
  no code change).

## Recommendation
A to start, then D for the pages where it fits. Reach matches the stated goal ("experiment and grow viewers"), and
it is per post, so the experiments give readable results soonest. Follower change is shown in every report anyway,
so a page whose reach grows but whose followers do not is visible.

## Answer
A

(decided by autopilot, 2026-12-11: the question's own recommendation — review it in the pull request and change it if it is wrong)
