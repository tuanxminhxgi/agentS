---
id: Q-005
title: Who writes the source lists for the 50 niches - the owner, or an agent that proposes a first list per niche for approval?
status: closed
blocks: []
updated: 2026-12-10T16:30:12.084Z
---

## Question
Requirement 03 asks this as an open question. Each page profile (`config/pages/<key>.yaml`) needs its own
`sources:` list (RSS/Atom feeds, sitemaps, HTML listings with CSS selectors). The ingestion code (T-020..T-030,
without T-024) works the same either way, so no task waits for the answer. But nothing is ingested for a page
until its profile has sources, and the manual checks of T-030 need at least one real source.

Which sites a page draws from is an editorial and legal choice (terms of use, which outlets the brand wants to be
associated with), so it is the owner's decision. The answer also depends on data the planner cannot see: whether
the owner already has lists, and what the 50 niches are.

## Options
- A: The owner writes the sources into each page profile. Agents only validate them (`doctor` for config errors,
  `ingest:run --page <key>` for robots.txt and parse problems).
- B: An agent proposes a first list per niche (5-10 sources: feed or sitemap URL, kind, CSS selectors where needed,
  a robots.txt note) into a review file per niche, e.g. `config/proposals/<page-key>.sources.yaml`, which is never loaded.
  The owner approves by copying entries into the page profile. This needs the list of the 50 page keys + niches
  from the owner, and a new task. The planner would write that task once this is answered.
- C: A for the first test pages now, B later when scaling to all 50.

## Recommendation
C if the owner does not already have lists for most niches; A if they do. Hand-picked sources are the safest start
for the test pages. Proposals save time at 50 niches, and they stay review-only, so nothing is ingested from a site
the owner has not approved.

## Answer
C
