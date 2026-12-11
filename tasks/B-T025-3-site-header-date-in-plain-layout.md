---
id: B-T025-3
parent: T-025
title: On a plain layout the h1's wrapper holds the site header, so the site header's date becomes the publication date
severity: medium            # critical | high | medium | low
status: fixed        # open | fixing | fixed | needs-human
found_by: qa              # qa | security | integrator
verify:
  - npx vitest run test/ingest/extract.qa-probe2.test.ts
touches:
  - src/ingest/extract.ts
rounds: 0                 # fixer rounds so far - incremented by the harness; > 2 means needs-human
owner: null
updated: null
---

# B-T025-3 · Site header date taken as publication date on a plain layout

## Summary
With no `article`/`main`, `articleArea` returns the h1's parent; when that parent is the page wrapper that also holds the site `header`, a date in that site header is read as the article's date (a wrong date, worse than `date_unknown`).

## Environment
- Commit: eec3beb plus the working-tree fix for B-T025-2 (uncommitted `src/ingest/extract.ts`)
- Worktree / branch: .claude/worktrees/T-025, agent/T-025
- Commands run: `npx vitest run test/ingest/extract.qa-probe2.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Call `extractArticle` on `<div id="page"><header class="site"><span class="date">Thứ ba, 1/10/2024</span></header><h1>Khu phố sạch</h1>…8 paragraphs…</div>` (no `article`, no `main`), `now` 2024-12-10, `timeZone` Asia/Ho_Chi_Minh.
2. Same page with `<header class="site"><time datetime="2024-10-01T00:00:00Z">hôm nay</time></header>`.
3. Read `article.publishedAt`.

## Expected
`publishedAt: null` and `dateUnknown: true`: the date sits in the site header, which is not the story's (the Contract's date goes with the article area; the code's own rule is "outside the article, `header` is the site's").

## Actual
`publishedAt` is `2024-09-30T17:00:00.000Z` (case 1) and `2024-10-01T00:00:00.000Z` (case 2): the site header's date.

## Evidence
```
 FAIL  test/ingest/extract.qa-probe2.test.ts > plain layout without article or main > ignores the date of the site header when the h1 is a child of the page wrapper
AssertionError: expected 2024-09-30T17:00:00.000Z to be null

 FAIL  test/ingest/extract.qa-probe2.test.ts > plain layout without article or main > ignores a dated site header time element when the h1 is a child of the page wrapper
AssertionError: expected 2024-10-01T00:00:00.000Z to be null

 Test Files  1 failed (1)
      Tests  2 failed (2)
```

## Suspected code
`src/ingest/extract.ts` `articleArea` (plain-layout branch: `box = heading.parentElement`) and `isForeign` (a `header` is foreign only when there is no area, or when it is a card). A `header` that does not contain the h1 and sits before it in the area should be foreign; the B-T025-2 cases (a `header` holding the h1, or a `time` next to the h1) must still pass (`test/ingest/extract.qa-probe.test.ts`).

## Repro test
`test/ingest/extract.qa-probe2.test.ts` (must not be edited by the fixer).

## Handoff log
- qa 2026-12-12: filed. Regression found after the B-T025-2 fix; severity medium because a wrong date is worse than `date_unknown`.
- fixer 2026-12-12: root cause: on a plain layout the area is the h1's parent (the page wrapper), and `isForeign` only treated a `header` as foreign when there was no area or it was a card, so the site header's date counted.
- Changed `src/ingest/extract.ts`: new `isSiteHeader`, called from `isForeign`. With no `article`/`main` around the area, a `header` that does not contain the h1 and comes before it is foreign. A `header` holding the h1 and a `time` next to the h1 still count (B-T025-2 cases).
- Checked: repro `extract.qa-probe2.test.ts` was red before and is green now. The 6 ingest test files (36 tests), typecheck, lint and `agentq task tests affected --run` exit 0. No whole suite run; the verifier runs the full verify lines. The repro test was not edited.
