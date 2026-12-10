---
title: Watchdog and daily digest - circuit breakers, spam moderation, owner audit sampling
priority: normal
prefer-agent: null
draft: false
planned: true
tasks: [T-047, T-048, T-049, T-050, T-051, T-052, T-053, T-054, T-055, T-056]
---

# Watchdog and daily digest - circuit breakers, spam moderation, owner audit sampling

## Goal
With no per-post approval, safety comes from automatic circuit breakers and a short daily report the owner can
read in minutes, plus a small random sample the owner scores to keep the reviewer calibrated. Depends on
`02-meta-graph-client` and `04-content-pipeline`.

## Scope
- In (`src/watchdog/`):
  - Per-page breakers (pause the page, write the reason to `page_state` and `events`): reach far below the page's
    trailing median, Graph API errors indicating restriction or permission loss, spike of negative comments,
    repeated scheduling failures.
  - Global breaker: reviewer rejection rate or guard failure rate far above its trailing baseline -> pause all.
    Thresholds in config.
  - Comment moderation (minimal): classify recent comments (spam/scam, abusive, normal); hide spam/scam only.
    Comments are untrusted data; the moderation code can only call "hide comment" - it has no access to posting.
  - Daily digest `reports/digest/YYYY-MM-DD.md`: posts scheduled/published/dropped per page, paused pages and
    reasons, best/worst posts, token usage and cost estimate, and a random ~5% sample of yesterday's posts to score.
  - Owner audit: `audit:score <postId> <1-5> [note]`; calibration report comparing reviewer score with owner score.
  - CLI: `watchdog:run`, `digest:build [--date]`, `page:pause <key> <reason>`, `page:resume <key>`.
- Out: push notifications (later; the digest is a file for now), replying to comments.

## Constraints
- A breaker only pauses; resuming a page is always a human action (`page:resume`).
- Hidden comments are logged with their text and classification so the owner can reverse mistakes.

## Acceptance criteria
- `npm run check` exits 0.
- Tests on seeded data for each breaker (trips -> page paused with reason; below threshold -> not paused),
  global breaker, spam classification parsing with the fake LLM, moderation never calls a posting method,
  digest content for a seeded day, calibration report.
- Manual: the owner reads one real digest and confirms it is readable in under 5 minutes.

## Open questions
- Should the digest also be sent somewhere (email, Telegram, Slack), and where?
