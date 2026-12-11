---
title: Analytics feedback loop - metrics collection, experiments, per-page playbook
priority: low
prefer-agent: null
draft: false
planned: true
tasks: [T-068, T-069, T-070, T-072, T-073, T-074, T-075, T-076, T-077]
---

# Analytics feedback loop - metrics collection, experiments, per-page playbook

## Goal
The goal of the project is to experiment and grow viewers. Each page should learn what works for its audience:
collect post metrics, compare experiment arms, and keep a versioned playbook the planner reads. Depends on
`02-meta-graph-client` and `04-content-pipeline`.

## Scope
- In (`src/analytics/`):
  - Collector: for every published post, fetch insights at +24h and +7d into `post_metrics`; page-level
    follower/reach snapshots daily.
  - Attributes per post (format, hook style, hour bucket, length bucket, image template, timely/evergreen,
    experiment arm) stored at planning time.
  - Aggregation per page and attribute; simple experiment comparison between arms with sample counts shown.
  - Analyst (LLM, weekly per page): reads aggregates, writes a playbook (JSON, versioned in DB) - what to do more,
    less, and which experiments to run next. The planner always reads the latest playbook version.
  - CLI: `analytics:collect`, `analytics:report --page <key>`, `playbook:show --page <key>`.
- Out: dashboards beyond CLI/markdown output; paid ads metrics.

## Constraints
- A playbook change never touches safety rules (banned topics, grounding, dating of old news).
- The analyst sees aggregates, not raw comments.

## Acceptance criteria
- `npm run check` exits 0.
- Collector tests with mocked Meta (including a post deleted remotely -> marked, no crash).
- Aggregation tests on seeded metrics; playbook versioning test; test that the planner prompt contains the latest
  playbook (fake LLM captures the prompt).

## Open questions
- Which metric is the primary objective per page: reach, engagement rate, or follower growth?
