---
id: B-T040-1
parent: T-040
title: A broken stock photo with a valid JPEG signature crashes renderPostImage instead of falling back to the gradient
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/pipeline/image-qa.test.ts
touches:
  - "src/pipeline/image/render.ts"
  - "src/pipeline/image/backgrounds.ts"
rounds: 0
owner: null
updated: null
---

# B-T040-1 · A broken stock photo crashes the render instead of falling back to the gradient

## Summary
When the stock provider returns bytes that start like a JPEG but cannot be parsed (for example a truncated download), `renderPostImage` throws `TypeError: Invalid JPEG` and writes no image.

## Environment
- Commit: 45a4bfa plus the uncommitted T-040 fix in the worktree
- Worktree / branch: `.claude/worktrees/T-040`, `agent/T-040`
- Commands run: `npx vitest run test/pipeline/image-qa.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Use a `StockBackgroundProvider` whose `find` resolves to the first 40 bytes of the fixture JPEG (or `FF D8 FF E0 00 00 00 00`).
2. Call `renderPostImage` with `brief.background: 'stock'`.
3. The promise rejects.

## Expected
A stock failure falls back to the gradient at render time (task Contract, planner assumption): a PNG is written with `background: 'gradient'` and `attribution: null`.

## Actual
The call rejects with `TypeError: Invalid JPEG`, thrown by satori while it reads the photo.

## Evidence
```
 ❯ test/pipeline/image-qa.test.ts (14 tests | 2 failed) 2993ms
   ❯ stock photo that is broken (2)
     × falls back to the gradient for only the JPEG signature 26ms
     × falls back to the gradient for a truncated download 1ms

 FAIL  test/pipeline/image-qa.test.ts > stock photo that is broken > falls back to the gradient for only the JPEG signature
TypeError: Invalid JPEG
 ❯ ma ../../../node_modules/satori/src/handler/image.ts:45:9
 ❯ parseJPEG ../../../node_modules/satori/src/handler/image.ts:334:23
 ❯ resolveImageData ../../../node_modules/satori/src/handler/preprocess.ts:475:49
 ❯ Yr ../../../node_modules/satori/src/handler/preprocess.ts:475:38
 ❯ preProcessNode ../../../node_modules/satori/src/satori.ts:265:11
 ❯ SY ../../../node_modules/satori/src/satori.ts:204:14
 ❯ toPng src/pipeline/image/render.ts:139:15
 ❯ renderTemplateImage src/pipeline/image/render.ts:99:13
 ❯ test/pipeline/image-qa.test.ts:84:20
```

## Suspected code
- `src/pipeline/image/render.ts:130`: `sniffImage` checks only the magic bytes before the photo is accepted.
- `src/pipeline/image/render.ts:99`: the render has no gradient fallback when a stock background makes satori or resvg throw.

## Repro test
`test/pipeline/image-qa.test.ts`, the `stock photo that is broken` block. The other 12 tests in the file pass.

## Handoff log
- fixer 2026-12-12: root cause: `chooseBackground` accepts a stock photo on its magic bytes alone, and nothing caught satori's `Invalid JPEG` at render time. `render.ts` now re-renders on the gradient (`attribution: null`) when a stock render throws; other backgrounds still throw.
- Repro `image-qa.test.ts` failed 2/14 before, passes 14/14 after; `image.test.ts` 23/23, typecheck and lint exit 0; `agentq task tests affected --run` exit 0 with no output. No test edited, nothing committed.
- Not tested: a photo cut off after its header may make satori and resvg succeed with the photo missing, which would not trigger this fallback. `logs/debug-image.ts` and `test/pipeline/image-probe.test.ts` are still there; remove before merge (parent's log).
- Denied, so the outcome block is unchecked: `agentq task outcome check --file /home/martin/Desktop/project/agentS/.claude/worktrees/T-040/logs/B-T040-1-fixer-outcome.md`
