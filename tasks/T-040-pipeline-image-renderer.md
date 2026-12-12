---
id: T-040
title: Add the image renderer - page-branded headline and quote card templates rendered to PNG with satori and resvg, gradient/solid/stock backgrounds and an off-by-default AI image path that keeps provider metadata
status: done
deps: [T-033]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/image.test.ts
  - agentq task tests affected --run
manual:
  - "Open the PNGs that `test/pipeline/image.test.ts` writes to `test/.output/pipeline/image/` (one per template, with a long Vietnamese headline full of diacritics): text is readable, no missing glyph boxes, nothing cut off, page colours and handle visible."
owner: null
updated: 2026-12-12T08:28:02.087Z
complexity: M
tier: standard
domains: []
touches:
  - "src/pipeline/image/render.ts"
  - "src/pipeline/image/templates.ts"
  - "src/pipeline/image/fonts.ts"
  - "src/pipeline/image/backgrounds.ts"
  - "src/pipeline/image/png.ts"
  - "test/pipeline/image.test.ts"
  - "test/fixtures/pipeline/image/**"
  - "test/pipeline/image-probe.test.ts"
  - "test/pipeline/image-qa.test.ts"
  - "test/pipeline/image-truncated.qa.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-040 · Add the image renderer - page-branded headline and quote card templates rendered to PNG with satori and resvg, gradient/solid/stock backgrounds and an off-by-default AI image path that keeps provider metadata

Area: content-pipeline
Depends on: T-033
File: `src/pipeline/image/render.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
Every post needs its own page-branded image - never an image taken from a news source. A headline or quote card is
rendered from a template at the configured size and under the configured byte limit, so Meta accepts it.

## Orchestration analysis
1. End goal: `renderPostImage(...)` writes a PNG for an accepted draft and returns a `RenderedImage`; an AI image,
   when configured, is written as the provider's original bytes.
2. Subtasks: (a) `fonts.ts` (load the Be Vietnam Pro WOFF files: latin, latin-ext and vietnamese subsets, weights
   400 and 700, cached); (b) `templates.ts` (`headline-card`, `quote-card` as satori object trees); (c)
   `backgrounds.ts` (solid, gradient from branding, stock via `StockBackgroundProvider`, factory by config);
   (d) `png.ts` (signature + IHDR size reader); (e) `render.ts`; (f) tests.
3. Dependencies between subtasks: (a)-(d) independent; (e) after them; (f) last.
4. What can run independently or in parallel: no DB, no LLM - parallel with T-034..T-039. T-041 later adds a stock
   provider into `backgrounds.ts`.
5. Expertise and tools: satori (object VDOM, flexbox subset, font list), `@resvg/resvg-js`, PNG format, vitest.
6. Validation (temp output dir; the test also copies the results to `test/.output/pipeline/image/` for the manual check):
   - **acceptance**: each template at the configured 1080x1080 -> a file starting with the PNG signature, IHDR width
     1080 and height 1080, size <= `image.maxBytes`; at 1200x630 -> that size.
   - a headline with Vietnamese diacritics (`Năm 2019, Đà Nẵng đón kỷ lục ...`) renders; a 90-char headline wraps and
     stays inside the canvas (font size steps down).
   - unknown template id -> `ImageTemplateError` naming the page and template; `maxBytes` too small for the result
     -> `ImageTooLargeError` (no file left behind).
   - stock background: a fake `StockBackgroundProvider` returning a fixture JPEG -> the background is used, the
     `RenderedImage.attribution` equals the provider's; provider returns `null` or throws -> gradient fallback,
     `background: 'gradient'`, `attribution: null`.
   - AI path with a fake `AiImageProvider` returning PNG bytes that contain a `tEXt`/`iTXt` metadata chunk: the written
     file is byte-identical to the provider's bytes, `aiGenerated: true`, `template: null`; AI provider `none` never calls it.
   - file name `<outputDir>/<pageKey>/<draftId>.png`; rendering the same draft twice overwrites, no second file.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/image.test.ts`; `agentq task tests affected --run`. Then the manual look.

## Contract
- `src/pipeline/image/render.ts`:
  - `export class ImageTemplateError extends Error {}`, `export class ImageTooLargeError extends Error {}`
  - `export interface ImageDeps { outputDir: string; size: { width: number; height: number }; maxBytes: number; stock: StockBackgroundProvider | null; ai: AiImageProvider | null; aiLabel: string }`
  - `export async function renderPostImage(deps: ImageDeps, args: { pageKey: PageId; draftId: string; brief: Pick<BriefContent, 'headline' | 'imageTemplate' | 'background' | 'keyFacts' | 'angle'>; branding: PageContentPolicy['branding']; pageName: string }): Promise<RenderedImage>`
    - `background: 'ai'` and `deps.ai` set -> provider bytes written unchanged (must be PNG/JPEG by signature, <= maxBytes, else `ImageTooLargeError` / `Error`).
    - otherwise template -> SVG (satori) -> PNG (resvg). If the PNG is above `maxBytes`, re-render once with a solid
      background; still too large -> `ImageTooLargeError`.
- `src/pipeline/image/backgrounds.ts`: `export function createStockProvider(cfg: PipelineConfig['image']['stock'], deps: { fetch: typeof fetch; env: NodeJS.ProcessEnv }): StockBackgroundProvider | null` -
  `none` -> `null`; `pexels` / `unsplash` -> throws `Error('stock provider <name> is not implemented yet (T-041)')`.
  `export function createAiProvider(cfg, deps): AiImageProvider | null` - `none` -> `null`; `fake` -> throws unless `deps.fake` is given (tests).
- `src/pipeline/image/png.ts`: `export function pngSize(bytes: Uint8Array): { width: number; height: number }`,
  `export function sniffImage(bytes): 'image/png' | 'image/jpeg' | null`.
- Stock backgrounds are darkened with an overlay so white text stays readable; the photo itself is never a news image
  (the provider is a licensed stock API, T-041).
- Assumption (planner): an AI image is posted as-is, without the branded template. Why: compositing re-encodes the
  image and strips its provenance metadata, which the requirement forbids. Alternatives: composite and re-attach
  metadata (C2PA re-signing is not possible for us).
- Assumption (planner): background kind is decided at planning time (T-044) and recorded in the brief; a stock
  failure falls back to gradient at render time. Alternatives: decide at render time only.

## Work
- [ ] Write `fonts.ts`, `templates.ts`, `backgrounds.ts`, `png.ts`, `render.ts`.
- [ ] Write fixtures (a small stock JPEG, an AI PNG with a `tEXt` chunk) and `test/pipeline/image.test.ts`.
- [ ] Run typecheck, lint and the test.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/image.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Fetch or use images from news sources or article pages.
- Re-encode, resize or strip metadata from an AI image.
- Write a real stock or AI provider (T-041 / out of scope), touch the DB, or edit `src/pipeline/types.ts`.

## Handoff log
- planner 2026-12-10: split from requirement 04; carries the acceptance "a template renders a PNG of the configured
  size under the configured byte limit". Assumptions: AI images posted untouched; background kind chosen at planning
  time with gradient fallback. Manual check for glyphs/layout (text rendering cannot be judged by a test).
- developer 2026-12-12: renderer, fixtures and tests are in place; `npm run typecheck`, `npm run lint` and
  `npx vitest run test/pipeline/image.test.ts` (21 tests) pass. Each font subset has its own family name, because satori
  picks one font per family and weight.
  Denied, so I stopped here: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-040 && cat tasks/T-040-pipeline-image-renderer.md | head -20; ls test/.output/pipeline/image; agentq task worktree --help 2>&1 | head`
  Left: `agentq task tests affected --run` (not run, verifier); the manual PNG look (I did not view them); staged scratch
  script `logs/debug-image.ts` is outside the Contract and `touches`, and should be removed before merge.
  Also denied: `agentq task outcome check --file /tmp/T-040-developer-outcome.md`, so the outcome block is unchecked.
- qa 2026-12-12: INCOMPLETE, `reports/T-040.qa.json` is ok=false. Ran `npx vitest run test/pipeline/image.test.ts` (21 pass) and read the diff; no bug filed (none reproduced). Stopped on a denied command:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-040 && git diff --cached --name-only && git check-ignore -v --no-index logs/debug-image.ts test/.output/pipeline/image/quote-card-1080.png; ls logs test/pipeline; cat vitest.config.ts tsconfig.json .gitignore`
  Left: edge-case tests, `agentq task tests affected --run`, typecheck/lint, the manual PNG look. Staged `logs/debug-image.ts` is a scratch script outside `touches`; remove it before merge.
  Untested risks: NFD Vietnamese headline, corrupt stock JPEG with a valid signature (gradient fallback?), all-caps headline clipping at 1200x630, solid re-render when only the gradient exceeds `maxBytes`, JPEG AI output.
- 2026-12-12 supervisor (S-108, manual-check): escalate-human — T-040: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12 supervisor (S-109, manual-check): escalate-human — T-040: escalated to a human (no notify channel configured; the INBOX shows it)
- developer 2026-12-12 (rerun): **the manual check FAILS; do not approve.** 21 tests pass, but I viewed the PNGs: text is cut off on the right (both templates, 1080 and 1200x630), page name and handle are missing, and `headline-card-stock.png` is flat grey with no text. Tests check only size and signature. The integrate record says this code is already merged into main.
  Untested guess: the root in `templates.ts` adds `padding` on top of `width`/`height` (try `boxSizing: 'border-box'`), which fits the clipping and lost footer; the stock cause is unknown. No code changed; `logs/debug-image.ts` is still there; typecheck, lint and tests affected not run.
  Denied, so I stopped: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-040 && cat package.json | grep -nE 'satori|resvg|fontsource|vitest|tsx'; grep -n '"version"' node_modules/satori/package.json; grep -nE 'boxSizing|box-sizing' node_modules/satori/README.md | head`
  Also denied: `agentq task outcome check --file /home/martin/Desktop/project/agentS/.claude/worktrees/T-040/logs/T-040-developer-outcome.md`, so the outcome block is unchecked.
- developer 2026-12-12 (fix): fixed the failed manual check: root is `border-box` (clipping, lost footer), content is `position: relative` (stock overlay hid the text), first-line headroom (cut accents), NFC input (broken NFD). `image.test.ts` passes 23/23 with new pixel checks; I viewed the 5 manual PNGs and they read correctly.
  Denied (needs approval), so I stopped: `agentq task worktree rm test/pipeline/image-probe.test.ts` and `agentq task worktree rm logs/debug-image.ts`. REMOVE BOTH before merge (my temporary probe, and the old scratch script; both added to `touches` for that).
  Left: typecheck, lint, `agentq task tests affected --run` and the outcome check (not run); the human manual look. The integrate record says the broken version is already on main, so this fix must be merged too. Still untested: corrupt stock JPEG, JPEG AI output, solid re-render on `maxBytes`.
- qa 2026-12-12 (rerun): added `test/pipeline/image-qa.test.ts`; `image.test.ts` 23/23, typecheck, lint exit 0; `tests affected --run` exit 0 with no output. New file: 12 pass, 2 fail.
  Filed B-T040-1 (medium): a truncated stock JPEG throws `Invalid JPEG` instead of falling back to the gradient. JPEG AI output, solid re-render and capital headlines (both sizes) passed.
  Left: fix B-T040-1; remove `test/pipeline/image-probe.test.ts` and `logs/debug-image.ts` before merge; the human manual look.
- qa 2026-12-12 (rerun after B-T040-1 fix): `image.test.ts` + `image-qa.test.ts` 37/37, typecheck, lint, `tests affected --run` exit 0. Added `test/pipeline/image-truncated.qa.test.ts` (separate, so B-T040-1's repro stays green): 2 fail.
  Filed B-T040-2 (medium): a stock JPEG cut after its header does not throw; the photo is missing but the result says `stock` with attribution.
  Left: fix B-T040-2; remove the probe test and `logs/debug-image.ts` before merge; the human manual look.
- 2026-12-12 supervisor (S-115, manual-check): escalate-human — T-040: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12T08:27:37.165Z · T-040: confirmed the manual checks of on dashboard by the dashboard
