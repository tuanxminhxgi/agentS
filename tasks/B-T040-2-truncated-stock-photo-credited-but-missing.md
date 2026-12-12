---
id: B-T040-2
parent: T-040
title: A stock JPEG cut off after its header renders without the photo but is reported as background stock with attribution
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/pipeline/image-truncated.qa.test.ts
touches:
  - "src/pipeline/image/**"
rounds: 0
owner: null
updated: null
---

# B-T040-2 · A truncated stock photo is missing from the picture but still credited

<!-- All eight sections below are required. If one is missing or empty, `doctor` fails and the
     conductor will not hand the bug to a fixer. QA/security do NOT fix product code - they only file this. -->

## Summary
When a stock JPEG keeps its frame header but has lost its pixel data, `renderPostImage` does not throw, draws no photo (only the dark overlay on the primary colour) and returns `background: 'stock'` with the provider's attribution.

## Environment
- Commit: b3fbec6 plus the staged B-T040-1 fix in `src/pipeline/image/render.ts`
- Worktree / branch: `.claude/worktrees/T-040` / `agent/T-040`
- Commands run: `npx vitest run test/pipeline/image-truncated.qa.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Take `test/fixtures/pipeline/image/stock-background.jpg.hex` and cut it just before its first `FFC4` or its `FFDA` marker.
2. Return those bytes from a `StockBackgroundProvider` and call `renderPostImage` with `background: 'stock'`.
3. Read `background` and `attribution` of the result, and the pixel at (5,5) of the PNG.

## Expected
The gradient fallback (`background: 'gradient'`, `attribution: null`), or the photo really visible in the picture.

## Actual
`background: 'stock'`, attribution of `fake-stock`, and the corner pixel is `5,41,108`: the primary `#0B5FFF` under the overlay, with no photo. The control case with the whole JPEG shows the grey photo.

## Evidence
```
 ❯ test/pipeline/image-truncated.qa.test.ts (3 tests | 2 failed) 750ms
   ❯ stock photo cut off after its header (3)
     × never credits a photo that is not in the picture: cut after the frame header 198ms
     × never credits a photo that is not in the picture: cut before the pixel data 216ms

 FAIL  test/pipeline/image-truncated.qa.test.ts > stock photo cut off after its header > never credits a photo that is not in the picture: cut after the frame header
 FAIL  test/pipeline/image-truncated.qa.test.ts > stock photo cut off after its header > never credits a photo that is not in the picture: cut before the pixel data
AssertionError: background=stock attribution=fake-stock corner rgb=5,41,108: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ test/pipeline/image-truncated.qa.test.ts:93:36

 Test Files  1 failed (1)
      Tests  2 failed | 1 passed (3)
```

## Suspected code
- `src/pipeline/image/render.ts:103-110`: the gradient fallback runs only when the render throws. In this case nothing throws.
- `src/pipeline/image/render.ts:141`: `sniffImage` checks only the first bytes, so the photo is accepted.
- Likely cause (inferred from the result, not traced in the libraries): satori reads the size from the header, and resvg then skips the image it cannot decode. The photo needs to be proven decodable before it is used.

## Repro test
`test/pipeline/image-truncated.qa.test.ts`

## Handoff log
- fixer 2026-12-12: root cause: resvg silently skips an image it cannot decode, and only the magic bytes were checked, so nothing threw and the photo was still credited. `render.ts` now draws the stock photo alone with resvg (`isDrawable`) and uses the gradient, with no attribution, when nothing is painted.
- Added two cases to `image.test.ts` (cut before and halfway through the pixel data). Repro, `image.test.ts` and `image-qa.test.ts` together: 42/42; typecheck, lint and `tests affected --run` exit 0 (the last printed no output). Repro test not edited.
- Limit: the check catches a photo that paints nothing; a damaged photo that resvg only partly decodes would still be used. Still to remove before merge: `test/pipeline/image-probe.test.ts`, `logs/debug-image.ts`.
- Denied (needs approval), so the outcome block is unchecked: `agentq task outcome check --file /tmp/B-T040-2-fixer-outcome.md`.
