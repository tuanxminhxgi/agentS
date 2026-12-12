---
id: T-041
title: Add the Pexels stock-photo background provider (Q-008 = A), with attribution stored for every image
status: done
deps: [T-040]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/stock.test.ts test/pipeline/image.test.ts
  - agentq task tests affected --run
manual:
  - "Once T-045 is merged: with `PEXELS_API_KEY` in `.env` and `image.stock.provider: pexels`, run `npm run cli -- pipeline:run --page <test-page-key> --dry-run` and check that the rendered background is a Pexels photo and the stored attribution names the photographer and links the photo page on pexels.com."
owner: null
updated: 2026-12-12T13:07:11.360Z
complexity: M
tier: standard
domains: []
touches:
  - "src/pipeline/image/stock.ts"
  - "src/pipeline/image/backgrounds.ts"
  - "test/pipeline/stock.test.ts"
  - "test/fixtures/pipeline/stock/**"
  - "test/pipeline/image.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-041 · Add the Pexels stock-photo background provider (Q-008 = A), with attribution stored for every image

Area: content-pipeline
Depends on: T-040
File: `src/pipeline/image/stock.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
Photo backgrounds make the cards more attractive than gradients, but only from a licensed stock API, with the
photographer's attribution stored next to every image. The owner chose Pexels (Q-008 = A).

## Orchestration analysis
1. End goal: `createStockProvider` returns a working Pexels provider for `image.stock.provider: pexels`; every image
   it returns carries an `Attribution`; failures fall back to gradient (T-040 already does that); `unsplash` keeps
   throwing "not implemented".
2. Subtasks: (a) `createPexelsProvider` in `stock.ts` (search, pick a photo, download it, map attribution);
   (b) wire the `pexels` branch in `backgrounds.ts`; (c) fixtures + tests.
3. Dependencies between subtasks: (a) before (b); (c) last. Against other tasks: after T-040 (same
   `backgrounds.ts`); `PEXELS_API_KEY` is already in `src/core/secrets.ts` and `.env.example` (T-033).
4. What can run independently or in parallel: everything else in requirement 04; T-044 works with gradient
   backgrounds until this lands.
5. Expertise and tools: the Pexels REST API (`GET https://api.pexels.com/v1/search`, `Authorization: <key>` header,
   `photos[].{id,width,height,url,photographer,photographer_url,src.*}`), the Pexels licence and API guidelines,
   injected `fetch`, vitest with JSON fixtures.
6. Validation (injected fake `fetch`, hand-written fixtures from the documented response shape):
   - search request: `GET https://api.pexels.com/v1/search?query=<q>&orientation=square&per_page=15` with header
     `Authorization: <PEXELS_API_KEY>`; the key never appears in a URL, error message or log line.
   - a result -> `BackgroundImage` with JPEG bytes and `Attribution { author: photographer, authorUrl: photographer_url,
     sourceUrl: url, license: 'Pexels License', provider: 'pexels' }`.
   - the photo is chosen deterministically from the results (seed = slot key), skipping photos smaller than the
     image size; the same seed and fixture give the same photo.
   - zero results -> `null`; HTTP 429 / 5xx / timeout -> `null` and one warning log; a missing key -> factory throws
     naming `PEXELS_API_KEY`.
   - image downloads are limited to `https://images.pexels.com/` and to `image.maxBytes`; any other host -> `null`.
   - `createStockProvider` with `pexels` returns the provider; with `unsplash` still throws "not implemented".
   - `test/pipeline/image.test.ts` still passes.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/stock.test.ts test/pipeline/image.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/pipeline/image/stock.ts`: `export function createPexelsProvider(deps: { fetch: typeof fetch; apiKey: string; logger?: Logger; timeoutMs?: number }): StockBackgroundProvider`
  (`timeoutMs` default 10000). Downloads `src.large2x` (falls back to `src.original`).
- `src/pipeline/image/backgrounds.ts`: the `pexels` branch of `createStockProvider` returns
  `createPexelsProvider({ fetch, apiKey: env.PEXELS_API_KEY, logger })`; the `unsplash` branch keeps throwing
  "not implemented"; `none` returns `null` as before.
- Search query: the page niche keywords plus the brief angle words, in English where the profile gives them
  (Pexels search works best in English); `orientation=square` for 1:1, `landscape` otherwise.
- Assumption (planner): one search call per slot and no result cache. Why: 50 pages x 3 posts a day is about 150
  calls a day, far under the default Pexels limit (200 an hour); a cache adds state for no need. Alternatives: a
  per-query cache in `data/`.
- Assumption (planner): the attribution is stored with the image, not added to the caption. Why: the requirement
  asks for attribution stored; the caption already carries the news source credit. Alternatives: append
  `Ảnh: <photographer> / Pexels` to the caption (an owner change later, in `caption.ts`).

## Work
- [ ] Write `createPexelsProvider` in `stock.ts`, wire the `pexels` branch, write fixtures and `test/pipeline/stock.test.ts`.
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/stock.test.ts test/pipeline/image.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Use images from news sources, Google Images or any site without an explicit licence.
- Put the API key in YAML, URLs, fixtures or logs.
- Change the render pipeline in `render.ts` (T-040).

## Handoff log
- planner 2026-12-10: split from requirement 04; blocked on Q-008 (which stock provider; licence terms and the API
  key are the owner's). The rest of requirement 04 does not wait: gradient backgrounds are the default.
- 2026-12-10 supervisor (S-001, data-dependent-question): escalate-human — T-041: escalated to a human (no notify channel configured; the INBOX shows it)
- planner 2026-12-10: Rewritten for Q-008 = A (Pexels only). Unsplash stays unimplemented. Assumptions: one search
  per slot without cache; attribution stored with the image, not in the caption.
- developer 2026-12-12: added `createPexelsProvider` (`stock.ts`), wired `pexels`, added tests + fixture; updated the one `image.test.ts` case that expected pexels "not implemented". typecheck, lint, 53 tests and `tests affected --run` exit 0.
- Decided: seed = the query, not the slot key (`find` gets no slot key and `render.ts` must not change). `maxBytes` is a new optional dep of both factories (default 3000000). **T-044 must pass `maxBytes: app.pipeline.image.maxBytes` and `logger` to `createStockProvider`.**
- Left (Contract gap): the query is only what `render.ts` passes (the Vietnamese angle, else headline), with no niche keywords or English words, so Pexels matches may be weak. The fix belongs in the caller (T-044 wrapper or a `render.ts` change).
- Left (owner): as I recall, not checked here, Pexels API guidelines ask for a visible link to Pexels; the attribution is only stored, per the planner's assumption.
- developer 2026-12-12: denied (needs approval), so the outcome block was not machine-checked: `agentq task outcome check --file /tmp/T-041-outcome.md`
- qa 2026-12-12: added `test/pipeline/stock.qa.test.ts`; typecheck, lint, 63 tests (stock, stock.qa, image) and `tests affected --run` (printed nothing) exit 0; report in `reports/T-041.qa.json`.
- qa decided: no bug filed. Seed = query is forced by `find(query, size)`. The Contract's niche-keyword/English query is NOT met: `render.ts` passes only the angle or headline, so it is outside this provider.
- qa left: a planner or T-044 decision on that query gap; T-044 should pass `maxBytes` and `logger` to `createStockProvider`. Real Pexels API not called (fake `fetch` only).
- 2026-12-12 supervisor (S-116, manual-check): escalate-human — T-041: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12T13:06:42.629Z · T-041: confirmed the manual checks of on dashboard by the dashboard
