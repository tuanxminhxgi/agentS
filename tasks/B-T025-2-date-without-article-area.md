---
id: B-T025-2
parent: T-025
title: A date next to the h1 is dropped when the page has no article or main element
severity: low
status: fixing
found_by: qa
verify:
  - npx vitest run test/ingest/extract.qa-probe.test.ts
touches:
  - "src/ingest/extract.ts"
rounds: 0
owner: null
updated: null
---

# B-T025-2 · A date next to the h1 is dropped when the page has no article or main element

## Summary
On a page where the `h1` is in a plain `div` (no `article`, no `main`), `articleArea` is null, so a `<time datetime>` is never read, and a date label inside the `header` that holds the `h1` is treated as the site's header and skipped; the result is `dateUnknown: true` although the page names its date.

## Environment
- Commit: f31f06f plus the uncommitted T-025 work tree
- Worktree / branch: .claude/worktrees/T-025, agent/T-025
- Commands run: `npx vitest run test/ingest/extract.qa-probe.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Call `extractArticle` on `<div class="post"><header><h1>Khu phố sạch</h1><span class="date">9/12/2024 14:30</span></header>…text…</div>` (timeZone `Asia/Ho_Chi_Minh`).
2. Call it again on `<div class="post"><h1>Khu phố sạch</h1><time datetime="2024-12-09T07:30:00Z">hôm qua</time>…text…</div>`.
3. Read `article.publishedAt`.

## Expected
Both give `2024-12-09T07:30:00Z`. The Contract reads a `<time datetime>` "inside the article area" and the visible text of any element whose class or id contains `date`; it does not say that a `header` holding the page's heading is foreign.

## Actual
Both give `publishedAt: null`, `dateUnknown: true`.

## Evidence
```
 FAIL  test/ingest/extract.qa-probe.test.ts > date on a page without article or main element > reads a time element next to the h1
AssertionError: expected null to deeply equal 2024-12-09T07:30:00.000Z

- Expected:
2024-12-09T07:30:00.000Z

+ Received:
null

 ❯ test/ingest/extract.qa-probe.test.ts:37:7

 Test Files  1 failed (1)
      Tests  2 failed (2)
```
(The first test, the `header` case, fails the same way with `null`.)

## Suspected code
`src/ingest/extract.ts`: `articleArea` (returns null when the `h1` has no `article`/`main` ancestor and there is not exactly one `article`); `isForeign` (`node.matches('header')` when no area). A fallback area such as the `h1`'s parent, or the container Readability picked, and a `header` that contains the `h1` not counting as the site's, would cover it. The existing decoys in `vn-date-article.html` and `no-date-article.html` (a site `header` away from the heading) must keep being ignored.

## Repro test
`test/ingest/extract.qa-probe.test.ts` (2 tests). The fixer must not edit it.

## Handoff log
- fixer 2026-12-12: root cause: `articleArea` returned null when the h1 had no `article`/`main` and the page did not have exactly one `article`; then `<time>` was never read and `isForeign` treated every `header` (including the one holding the h1) as the site's.
- Changed `articleArea` in `src/ingest/extract.ts`: a last fallback area is the h1's parent (its grandparent when the parent is a `header`), unless that is `body`/`html`. Pages with an `article`/`main` behave as before, so the site-header decoys in `vn-date-article.html` and `no-date-article.html` are still ignored.
- Left: on a page with no wrapper at all (h1 directly in `body`) there is still no area, so a `<time>` there is not read; a site `header` inside the h1's wrapper div would now count.
- Ran: repro test (2 pass), typecheck, lint, task tests + QA + B-T025-1 repro (32 pass), `agentq task tests affected --run` all exit 0. No whole suite run.
