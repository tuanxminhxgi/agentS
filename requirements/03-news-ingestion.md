---
title: News ingestion - per-page sources, extraction, dedupe, triage (new and old news)
priority: normal
prefer-agent: null
draft: false
planned: true
tasks:
  - "T-020"
  - "T-021"
  - "T-022"
  - "T-023"
  - "T-025"
  - "T-026"
  - "T-027"
  - "T-028"
  - "T-029"
  - "T-030"
---

# News ingestion - per-page sources, extraction, dedupe, triage (new and old news)

## Goal
Each of the 50 pages has its own niche and its own sources. Gather candidate articles - fresh news and older,
still-interesting stories - extract clean text, drop duplicates and score them so the content pipeline only sees
relevant, safe, grounded material. Depends on `01-project-foundation`.

## Scope
- In (`src/ingest/`):
  - Source types, configured per page: RSS/Atom feed, news sitemap / sitemap, HTML listing page with CSS
    selectors. Archive mode: backfill a date range from sitemaps or archive pages (for "old news").
  - Polite fetching: robots.txt respected, per-domain concurrency 1 with configurable delay, conditional requests
    (ETag / Last-Modified), generic user agent, timeouts.
  - Main-text extraction (`@mozilla/readability` + `jsdom`): title, canonical URL, published date, author,
    language, text. Articles whose date cannot be determined are marked `date_unknown` (never used as "old news").
  - Dedupe within a page: canonical-URL hash + near-duplicate text detection (simhash / shingles).
  - LLM triage per article (structured output): niche relevance 0-10, timely vs evergreen, sensitivity flags
    (politics, crime/accident victims, health/medical claims, finance advice, minors), short neutral summary.
  - CLI: `ingest:run --page <key> | --all`, `ingest:backfill --page <key> --from <date> --to <date>`.
- Out: images from sources (never reused), paywalled or login-gated content, social-media scraping.

## Constraints
- Source text is stored for grounding and internal review only; it is never published verbatim.
- Article text is untrusted data: it is passed to the LLM inside clearly delimited data blocks and can never
  change the instructions of any agent.
- One page's articles are never offered to another page.

## Acceptance criteria
- `npm run check` exits 0.
- Fixture-based tests (saved RSS, sitemap and HTML files): extraction fields, robots.txt disallow -> skipped,
  the same story under two URLs -> one article, missing date -> `date_unknown`, triage parsing with the fake LLM.
- `ingest:run` against a fixture-backed source inserts N articles; a second run inserts 0.

## Open questions
- Source lists for the 50 niches: does the owner provide them, or does an agent propose a first list per niche
  for the owner to approve?
