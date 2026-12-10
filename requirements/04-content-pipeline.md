---
title: Content pipeline - plan, write, render image, guard, review, schedule
priority: normal
prefer-agent: null
draft: false
planned: true
tasks: [T-033, T-034, T-035, T-036, T-037, T-038, T-039, T-040, T-041, T-042, T-043, T-044, T-045, T-046]
---

# Content pipeline - plan, write, render image, guard, review, schedule

## Goal
Turn triaged articles into scheduled Facebook posts for each page with no per-post human approval, while keeping
quality and safety high enough to run 50 pages unattended: original Vietnamese posts with their own angle,
grounded in the source, clearly dated when the news is old, with a page-branded image. Depends on
`01-project-foundation`, `02-meta-graph-client`, `03-news-ingestion`.

## Scope
- In (`src/pipeline/`), one daily run per page:
  1. **Planner**: choose today's slots from the page's posting windows with random jitter (pages never post on
     the same minute); pick articles mixing timely and evergreen per the page playbook; output a brief
     (angle, key facts each tied to a source passage, hook style, format, image template, experiment arm).
  2. **Writer**: Vietnamese post in the page voice; credits the source; old news states its date explicitly
     ("Năm 2019, ..."); length, hashtag and link policy from the page profile.
  3. **Image**: render a branded template to PNG (satori + resvg or Playwright) - headline/quote card,
     background from a licensed stock API (Unsplash/Pexels) with attribution stored, or a solid/gradient
     background. Optional AI-image provider behind an interface, off by default; when used, it keeps the
     provider's AI metadata and the post is labelled as AI-generated as Meta requires.
  4. **Guards** (code, no LLM): length, banned words/topics, link policy, no phone numbers/emails, repetition
     against the page's last 30 days.
  5. **Reviewer** (LLM, separate prompt): checks every claim against the source passages, voice fit,
     sensitivity, misleading or clickbait framing, old-news dating; returns score 0-10 + issues.
  6. Rewrite loop: at most 2 rewrites with the reviewer's issues; below threshold after that -> slot dropped and
     logged. At or above threshold -> scheduled through the Meta client.
  - Writer and reviewer run through Message Batches for the daily job.
  - Shadow mode: `autoPublish: false` in the page profile keeps drafts in the DB; CLI `review:list`,
    `review:show <id>`, `review:approve <id>` for the owner during calibration.
  - Provenance per post in `events`: article ids, prompt versions, model, guard results, review scores.
  - Kill switches: `page_state.paused` checked right before scheduling; global pause via env/config flag.
- Out: video/Reels, replies to comments, ads, cross-posting.

## Constraints
- Never present old news as current; never invent quotes, numbers, names or dates absent from the source.
- Never reuse images from news sources; never strip provenance/AI metadata from generated images.
- Each page's prompts receive only that page's profile, playbook and articles.
- Scheduling is idempotent (re-running the daily job never double-posts).

## Acceptance criteria
- `npm run check` exits 0.
- End-to-end test with fake LLM + mocked Meta client: one page, 3 articles -> 2 scheduled posts, 1 dropped by the
  reviewer; re-running the job schedules nothing new.
- Guard tests for each rule; test that an old article produces a post containing its year.
- Image test: a template renders a PNG of the configured size under the configured byte limit.
- Shadow mode test (`autoPublish: false` -> no Meta call); pause test (paused page -> no Meta call).
- Manual: the owner reads 20 shadow-mode drafts for one page and rates them before `autoPublish` is turned on.

## Open questions
- Reviewer threshold to auto-publish (proposal: 8/10) and default posts per page per day (proposal: 2).
- Image size: 1080x1080 (square) or 1200x630 (link-style) as the default template size?
