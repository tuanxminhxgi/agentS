---
id: T-033
title: Add the content-pipeline seam - npm dependencies, the pipeline config block, the page content block, shared pipeline types and the untrusted-data helper
status: done
deps: [T-002, T-003, T-020]
gate: none
verify:
  - npm ls --all
  - npm run typecheck
  - npm run lint
  - npx vitest run test/core/config-pipeline.test.ts test/pipeline/untrusted.test.ts
  - agentq task tests affected --run
manual: []
owner: null
updated: 2026-12-12T01:52:42.252Z
complexity: S
tier: standard
domains: []
touches:
  - package.json
  - package-lock.json
  - src/core/config/app-schema.ts
  - config/app.yaml
  - src/core/config/page-schema.ts
  - config/pages/_template.yaml
  - src/core/secrets.ts
  - .env.example
  - .gitignore
  - src/pipeline/types.ts
  - src/pipeline/untrusted.ts
  - test/core/config-pipeline.test.ts
  - test/pipeline/untrusted.test.ts
locks: [lockfile]
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-033 · Add the content-pipeline seam - npm dependencies, the pipeline config block, the page content block, shared pipeline types and the untrusted-data helper

Area: content-pipeline
Depends on: T-002, T-003, T-020
File: `src/pipeline/types.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
Requirement 04 is split into a planner, brief, writer, guards, reviewer, image, batch loop, scheduler,
orchestration and CLI task that should run in parallel. Without a seam, most of them would edit `package.json`,
the config schemas, `config/app.yaml` and the same type file. This task adds every connection point once, with no
pipeline behaviour, so T-034..T-045 never touch these files.

## Orchestration analysis
1. End goal: the image packages are installed and locked; `AppConfig.pipeline` and `PageProfile.content` exist with
   every default from the context pack; `src/pipeline/types.ts` exports the shared types; `dataBlock()` exists;
   the two stock-API key names are secrets; existing configs still validate.
2. Subtasks: (a) `npm install` the packages; (b) `pipeline` block in `app-schema.ts` + `config/app.yaml`;
   (c) `content` block in `page-schema.ts` + `_template.yaml`; (d) `types.ts`; (e) `untrusted.ts`; (f) secrets,
   `.env.example`, `.gitignore`; (g) tests.
3. Dependencies between subtasks: (a) first (typecheck needs the packages' types); (b)-(f) independent; (g) last.
   Against other tasks: `app-schema.ts` / `config/app.yaml` / `page-schema.ts` are also edited by T-003, T-010,
   T-012 and T-020. The `touches` overlap keeps them apart; each adds only its own key, so a rebase is a plain
   merge. `src/core/secrets.ts` belongs to T-002 (a dependency, so it exists).
4. What can run independently or in parallel: inside the task (b)-(f). The task runs in the serial lane (lockfile
   lock). After it merges T-035, T-036, T-037, T-038, T-039 and T-040 can run in parallel (T-034 does not need it).
5. Expertise and tools: npm, zod v4 (strict objects, `.prefault({})`, refinements), the T-003 / T-020 schemas,
   vitest.
6. Validation: `npm ls --all` proves package.json, lockfile and node_modules agree. The seam test fails if a
   connection point is missing: `satori`, `@resvg/resvg-js` and the font file resolve; a minimal app config yields
   every `pipeline` default of the table; `review.maxRewrites: 3`, `image.maxBytes: 5000000`, `image.stock.provider:
   "flickr"` and an unknown key under `pipeline` are rejected naming the path; a profile without `content` gets every
   default; `content.maxChars` < `minChars` and `branding.primary: "blue"` are rejected; the repo's `config/app.yaml`
   and `_template.yaml` validate; `SECRET_ENV_NAMES` contains `PEXELS_API_KEY` and `UNSPLASH_ACCESS_KEY`; the
   constant tuples in `types.ts` have the listed members. The helper test: a value containing `</source_data>`,
   `<source_data id="x">` (any case) comes out neutralised, the block has exactly one opening and one closing tag,
   fields appear in the given order as `name: value` lines, a multi-line value stays inside the block.
7. Done condition (same as the verify commands): `npm ls --all`; `npm run typecheck`; `npm run lint`;
   `npx vitest run test/core/config-pipeline.test.ts test/pipeline/untrusted.test.ts`; `agentq task tests affected --run`.

## Contract
- `package.json`: dependencies `satori`, `@resvg/resvg-js`, `@fontsource/be-vietnam-pro`. If satori's `.d.ts`
  imports types from `react`, add `@types/react` as a devDependency (types only, no React runtime). Current stable
  versions, caret ranges. Nothing else changes.
- `src/core/config/app-schema.ts`: `pipeline: PipelineConfigSchema` per the context pack table;
  `export const PipelineConfigSchema`; `export type PipelineConfig = z.infer<typeof PipelineConfigSchema>`.
- `config/app.yaml`: a `pipeline:` block with every default written out and a comment per group; the
  `review.threshold` comment names Q-007; the `image.stock` comment names Q-008 and the env variables.
- `src/core/config/page-schema.ts`: optional `content` block per the context pack (`.prefault({})`), cross-field
  rule `maxChars >= minChars` (issue path `content.maxChars`). `export type PageContentPolicy`. Existing fields unchanged.
- `config/pages/_template.yaml`: a commented `content:` example; `imageTemplates: [headline-card, quote-card]`.
- `src/core/secrets.ts`: add `PEXELS_API_KEY`, `UNSPLASH_ACCESS_KEY` to `SECRET_ENV_NAMES`. Nothing else.
- `.env.example`: `PEXELS_API_KEY=`, `UNSPLASH_ACCESS_KEY=`, and a comment `# AGENTS_PAUSE=1 pauses all scheduling`.
- `.gitignore`: add `data/` (rendered images) and `test/.output/` (test renders kept for manual checks). Keep everything else.
- `src/pipeline/types.ts`: exactly the "Shared types" block of the context pack (types and const tuples only, no
  functions). Imports `PageId` from `src/core/ids.js`, `SensitivityFlag` / `Timeliness` from `src/ingest/types.js`.
- `src/pipeline/untrusted.ts`:
  `export function dataBlock(tag: string, fields: ReadonlyArray<readonly [name: string, value: string]>): string` -
  `<tag>\n` + one `name: value` line per field + `</tag>`; `tag` must match `/^[a-z_]+$/` (else `TypeError`); in
  every value, case-insensitive `<tag` / `</tag` become `[tag` / `[/tag`.
- Installing (Q-001 = A): the developer runs `npm install --no-audit --no-fund <packages>` in the worktree and
  commits `package-lock.json`. If `node_modules` is a symlink to the main checkout, the install writes through it.
- Assumption (planner): satori + `@resvg/resvg-js` instead of Playwright. Why: no browser download, ~10x lighter,
  deterministic output, runs in-process. Alternatives: Playwright screenshots of an HTML template.
- Assumption (planner): the font comes from `@fontsource/be-vietnam-pro` (SIL OFL, has the Vietnamese subset, ships
  WOFF files satori can read). Why: an npm package needs no binary download outside npm. Alternatives:
  `@fontsource/noto-sans`; a TTF committed under `assets/fonts/`.
- Assumption (planner): defaults `minChars 300`, `maxChars 1500`, `hashtags.max 3`, `links: none`,
  `timelyShare 0.6`, `datingAfterDays 7`, `minRelevance 6`, image 1080x1080 under 3 MB. Why: square photos fill
  the feed best for photo posts (1200x630 is a link-preview size, and these are photo posts); 7 days keeps "last
  week's news" from reading as today's. Alternatives: 1200x630; dating only after 30 days.
- Assumption (planner): sensitive articles (any triage flag) are skipped unless the page lists the flag in
  `content.sensitivityAllowed` (default none). Why: T-026 left the meaning of the flags to this requirement, and an
  unattended publisher should start strict. Alternatives: allow all, with stricter review only.

## Work
- [ ] Install the packages; check that `npm ls --all` exits 0.
- [ ] Add the `pipeline` block to `app-schema.ts` and `config/app.yaml`.
- [ ] Add the `content` block to `page-schema.ts`; update `_template.yaml`.
- [ ] Secrets, `.env.example`, `.gitignore`.
- [ ] Write `src/pipeline/types.ts` and `src/pipeline/untrusted.ts`.
- [ ] Write the two tests per the analysis, then run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npm ls --all` exits 0
- [ ] `npx vitest run test/core/config-pipeline.test.ts test/pipeline/untrusted.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write planning, prompt, guard, image, batch or scheduling code (T-035..T-044).
- Add a migration or touch `src/db/**` (T-034), `src/pipeline/index.ts` (T-044) or the CLI registry (T-045).
- Change the `llm`, `meta` or `ingest` blocks, or make an existing profile field stricter.
- Use `npm uninstall`, `npm update` or a global install.

## Handoff log
- planner 2026-12-10: seam task of requirement 04 for package.json/lockfile, `pipeline` config, page `content` block,
  shared types and `dataBlock`. Assumptions: satori + resvg; Be Vietnam Pro via fontsource; the defaults listed;
  sensitive articles skipped unless allowed per page. Q-007 (threshold, posts per day) only changes values here.
- planner 2026-12-10: like T-020, the `npm install` step relies on Q-001 = A and on T-024 widening the developer
  allow-list; until then `planner sync` may keep this draft.
- planner 2026-12-10: Q-007 = A (threshold 8, 2 posts/day) and Q-008 = A (Pexels) match the defaults above;
  `image.stock.provider` stays `none` by default (the owner switches it to `pexels` once the key is in `.env`).
- developer 2026-12-11: ran `npm install --no-audit --no-fund satori @resvg/resvg-js @fontsource/be-vietnam-pro` (npm: "added 24 packages"), then stopped on a denied command, per the headless permission rule. Denied exactly:
  `cd /home/martin/Desktop/project/agentS && git diff --stat && git diff package.json && npm ls --all >/dev/null; echo "ls exit $?"; grep -rn "from ['\"]react" node_modules/satori/dist/*.d.ts | head; ls node_modules/satori/dist; ls node_modules/@fontsource/be-vietnam-pro/files | grep vietnamese`
  Left: everything else (config blocks, `_template.yaml`, types, `untrusted.ts`, secrets, `.env.example`, `.gitignore`, tests, the `@types/react` check); no `verify:` line was run. It was one long chained command; next session should run steps one per call and use Read/Grep for `node_modules`.
  Also denied (so the final outcome block is unchecked): `agentq task outcome check --file /tmp/t033-developer-final.md`
- developer 2026-12-12: the three packages were already in `package.json`/lockfile; satori's `.d.ts` imports `react` types, so added `@types/react` (dev, types only). Added `PipelineConfigSchema` (+ `pipeline:` in `config/app.yaml`), the page `content` block (`PageContentPolicy`, `maxChars >= minChars` at `content.maxChars`), `_template.yaml` example, the two secret names, `.env.example`, `.gitignore`, `src/pipeline/types.ts`, `src/pipeline/untrusted.ts`.
  Tests: `test/core/config-pipeline.test.ts`, `test/pipeline/untrusted.test.ts` (51 pass); `npm ls --all`, typecheck, lint and `agentq task tests affected --run` all exit 0.
  Decided: the format/hook arrays use a factory default so parses never share one array; `formats`/`hookStyles` have no `min(1)` (not in the Contract). Nothing is left; no whole-suite line ran, no file edited outside `touches`.
  Denied again (outcome block unchecked): `agentq task outcome check --file /tmp/t033-developer-final.md`
- qa 2026-12-12: read the contract and diff, ran `npm ls --all`, typecheck, lint and the 51 task tests (all pass); wrote `test/core/config-pipeline.qa.test.ts` and `test/pipeline/untrusted.qa.test.ts` (30 edge tests: range limits, minChars/maxChars rule, colours, null/empty values, `$` patterns and tag rebuilding in `dataBlock`), all pass. No bug found; `reports/T-033.qa.json` has ok: true.
  Decided: no bug filed, since every edge case behaved as the contract says (my one failing assertion was a wrong expected string in my own test, fixed).
  `agentq task tests affected --run` printed nothing and I could not see its exit status (a compound form with `&&`/redirect was refused), so I did not count it as a pass.
  Left to the verifier: all five `verify:` lines, in particular `agentq task tests affected --run`. Only test files and `reports/` were added; no product code changed.
