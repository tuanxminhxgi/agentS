---
id: B-T025-1
parent: T-025
title: extractArticle returns date_unknown for a date inside the article area (article under main, or the article's own footer)
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/ingest/extract.bug-date-area.test.ts
touches:
  - src/ingest/extract.ts
rounds: 0
owner: null
updated: null
---

# B-T025-1 · Date inside the article area is dropped

## Summary
`isForeign` treats the article's only `<article>` element (when the `<h1>` sits in `<main>`) and the article's own `<footer>` as foreign, so a `<time datetime>` or date label there is ignored and the result is `dateUnknown: true`.

## Environment
- Commit: 6020d24 plus the uncommitted T-025 changes
- Worktree / branch: .claude/worktrees/T-025, agent/T-025
- Commands run: `npx vitest run test/ingest/extract.bug-date-area.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Call `extractArticle` on `<main><h1>…</h1><article><span class="date">Thứ hai, 9/12/2024, 14:30 (GMT+7)</span>…body…</article></main>`.
2. Or the same layout with `<time datetime="2024-12-09T14:30:00+07:00">` in place of the label.
3. Or `<article><h1>…</h1>…body…<footer><time datetime="…"></time></footer></article>`.

## Expected
`publishedAt` is `2024-12-09T07:30:00.000Z`. The Contract's cascade reads `<time datetime>` inside the article area and the visible text of elements whose class or id contains `date`, `time` or `publish`.

## Actual
`publishedAt: null` in all three cases. With a feed hint, the hint silently replaces the page's own date.

## Evidence
```
 ❯ test/ingest/extract.bug-date-area.test.ts (3 tests | 3 failed) 78ms
   ❯ date inside the article area (3)
     × reads a date label in the only article element when the heading sits in main 57ms
     × reads a time element in the only article element when the heading sits in main 11ms
     × reads a time element in the article's own footer 9ms

 FAIL  test/ingest/extract.bug-date-area.test.ts > date inside the article area > reads a date label in the only article element when the heading sits in main
AssertionError: expected null to deeply equal 2024-12-09T07:30:00.000Z

- Expected:
2024-12-09T07:30:00.000Z

+ Received:
null

 Test Files  1 failed (1)
      Tests  3 failed (3)
```

## Suspected code
`src/ingest/extract.ts`:
- `articleArea`: `h1.closest('article, main')` returns `main` when the body is in a child `article`.
- `isForeign`: `node.matches(inArea ? 'article' : 'header')` then rejects everything in that child `article`; `FOREIGN` includes `footer`, which also matches the article's own footer.

Teaser cards, comments, related blocks, `aside` and the site footer must stay ignored (the T-025 tests cover several of these).

## Repro test
`test/ingest/extract.bug-date-area.test.ts`

## Handoff log
- qa 2026-12-11: filed with a failing repro; product code not changed.
- fixer 2026-12-12: could not reproduce the red state. The worktree HEAD (f31f06f, "wip before fixer B-T025-1") already holds the developer's fix in `src/ingest/extract.ts`: `articleArea` and `isCard` (a nested `article` counts as a card only if it holds at most half of the area's text) and the `footer` rule in `isForeign` (a footer written inside an `article` is the story's own). The repro passed before I touched anything, so I changed no code and did not edit the repro.
- fixer 2026-12-12: ran repro (3 pass), `npm run typecheck`, `npm run lint`, url + extract + qa + repro tests (32 pass), `agentq task tests affected --run` (no output). Whole suites left to the verifier. Open: `logs/T-025-outcome.md` is a stale scratch file outside `touches`; drop it before commit.
- fixer 2026-12-12: outcome block unchecked, the command needs approval here: `agentq task outcome check --file /tmp/B-T025-1-fixer-outcome.md`.
