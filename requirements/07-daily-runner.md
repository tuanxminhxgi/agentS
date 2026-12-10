---
title: Daily runner - one command that runs the whole day, safe to re-run and to catch up
priority: normal
prefer-agent: null
draft: false
planned: true
tasks: [T-057, T-058, T-059, T-060, T-061, T-062, T-063, T-064]
---

# Daily runner - one command that runs the whole day, safe to re-run and to catch up

## Goal
The system runs on the owner's local machine, which is not always on. One command runs the day's work for all
pages; Facebook's scheduled posts do the actual publishing, so the machine only needs to be on for the run.
Depends on `03-news-ingestion`, `04-content-pipeline`, `05-analytics-feedback`, `06-watchdog-digest`.

## Scope
- In:
  - `npm run cli -- run:daily [--page <key>] [--dry-run]`: watchdog check -> ingest -> pipeline (plan, write,
    image, guard, review, schedule) -> analytics collect -> digest. Stages are idempotent and resumable: a crash
    or a re-run continues where it stopped.
  - Single-instance lock (a second run exits with a clear message).
  - Catch-up: if the machine was off, the next run plans only slots still in the future and collects overdue
    metrics; it never back-dates posts.
  - Pages processed with bounded concurrency; one failing page never stops the others.
  - Scheduling helper: a user-level systemd timer (Linux) installed by `npm run cli -- schedule:install`, plus
    a run-on-boot catch-up; documented uninstall.
  - Run summary written to `events` and printed.
- Out: cloud deployment.

## Constraints
- `--dry-run` makes no Meta write call and no paid LLM batch submission.
- The global pause flag stops the run before any scheduling.

## Acceptance criteria
- `npm run check` exits 0.
- Tests with fakes: full run on 3 fixture pages; re-run schedules nothing new; crash injected after the review
  stage -> re-run schedules exactly the missing posts; lock prevents a concurrent run; one page throwing does not
  stop the other two; dry-run makes no Meta write.
- Manual: the owner installs the timer, reboots, and sees one catch-up run in the log.

## Open questions
- None known.
