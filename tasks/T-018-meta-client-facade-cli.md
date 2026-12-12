---
id: T-018
title: Add the createMetaClient facade and the meta:pages, meta:post-test, meta:status and meta:insights CLI commands
status: doing
deps: [T-009, T-014, T-015, T-016, T-017]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/meta/client.test.ts test/cli/meta-commands.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-12T01:03:14.406Z
complexity: M
tier: standard
prefer-agent: null
domains: []
risk: medium
touches:
  - "src/meta/client.ts"
  - "src/meta/index.ts"
  - "src/cli/commands/meta.ts"
  - "src/cli/commands/index.ts"
  - "test/meta/client.test.ts"
  - "test/cli/meta-commands.test.ts"
  - "test/fixtures/meta/cli/**"
  - "test/cli/meta-commands.edge.test.ts"
  - "test/meta/client.edge.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-018 · Add the createMetaClient facade and the meta:pages, meta:post-test, meta:status and meta:insights CLI commands

Area: meta-graph
Depends on: T-009, T-014, T-015, T-016, T-017
File: `src/cli/commands/meta.ts`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
This is "phase 0": before any content logic exists, the owner must be able to prove the Meta setup works from the
command line - list the pages the System User manages, schedule a real test post, check its status, and read its
insights a day later. Later requirements get one entry point, `createMetaClient`, that hands out the narrow
reader / publisher / moderator capabilities.

## Orchestration analysis
1. End goal: `npm run cli -- meta:pages | meta:post-test | meta:status | meta:insights` work against the real Graph
   API with env tokens, and `src/meta/index.ts` exports the whole module's public API.
2. Subtasks: (a) `client.ts` (`createMetaClient` from env + config: `GraphClient`, `PageTokenStore`, the three
   capabilities); (b) `index.ts` re-exports; (c) `src/cli/commands/meta.ts` (four commands, arg parsing, output,
   exit codes); (d) registration in `src/cli/commands/index.ts`; (e) fixtures (a CLI config dir + Graph responses);
   (f) tests.
3. Dependencies between subtasks: (a) before (c); (b) after (a); (d) after (c); (f) last.
4. What can run independently or in parallel: nothing else of requirement 02 runs with it - it integrates
   T-014..T-017. It shares `src/cli/commands/index.ts` with T-009, hence the dependency on T-009; it is the only
   task of this requirement that edits the registry and `src/meta/index.ts`, so no seam task is needed.
5. Expertise and tools: every `src/meta` module, the CLI registry pattern of `doctor` (T-009), T-003 `loadConfig`,
   T-002 `readSecret`, vitest with `graphFake` and `withTestDb`.
6. Validation: a facade test and a CLI test with captured `io` on the graph fake; the DB cases use the test DB.
   - client test: a missing `META_SYSTEM_USER_TOKEN` or `META_APP_SECRET` throws naming the variable (no value);
     `publisher` has only `publishPhotoPost`, `moderator` only `hideComment`/`unhideComment`, `reader` has
     `getPostStatus`, `refreshPostStatus`, `getPostInsights`, `getPageInsights`, `listComments`; every named export
     listed in the Contract is exported from `src/meta/index.ts`.
   - CLI test (`createMetaCommands({ fetch: graphFake.fetch, now, openDb })`, config from
     `test/fixtures/meta/cli/config`, captured `io`): `meta:pages --no-sync` prints each managed page with its
     profile key or `(no profile)` and each profile without access, exit 0; `meta:pages` with the test DB also
     upserts the matched page. `meta:post-test --page alpha-news --image <jpeg> --at <iso>` (test DB) makes the
     photo + feed calls and prints the Graph post id and `scheduled`; the same command again prints `reused` and
     makes no call. `--at` and `--now` together, neither, an `--at` without a UTC offset, an unknown page key, and
     an out-of-window time each exit 2 with a usage message and make no call. `meta:status --post <page>_<post>`
     prints the status and permalink; `meta:insights --post <id>` prints one line per metric and an
     `unsupported:` line when Meta rejects one. A 190 exits 1 with `auth` and the hint
     `check META_SYSTEM_USER_TOKEN`; a permission error on `meta:post-test` exits 1 with the hint about App Review /
     Business Verification. No captured output line contains a fake token.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/meta/client.test.ts test/cli/meta-commands.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/meta/client.ts`:
  - `export interface MetaReader { getPostStatus; refreshPostStatus; getPostInsights; getPageInsights; listComments }`
    (bound versions of the T-016/T-017 functions, deps already applied)
  - `export interface MetaClient { graph: GraphClient; pages: { list(): Promise<ManagedPage[]>; sync(db: Db, profiles: LoadedConfig['pages']): Promise<PageSyncReport> }; tokens: PageTokenStore; reader: MetaReader; publisher(store: PostStore): MetaPublisher; moderator: MetaModerator }`
  - `export function createMetaClient(opts: { config: MetaConfig; env: NodeJS.ProcessEnv; fetch?: typeof fetch; logger?: Logger; sleep?: (ms: number) => Promise<void>; now?: () => Date }): MetaClient`
- `src/meta/index.ts`: re-exports the public API of `errors`, `token` (`AccessToken`, `PageTokenProvider`), `http`
  (`GraphClient`, types), `pages`, `schedule`, `publish`, `status`, `insights`, `comments`, `client`.
  Replaces the T-001 placeholder.
- `src/cli/commands/meta.ts`:
  - `export function createMetaCommands(deps?: { fetch?: typeof fetch; openDb?: (io: CliIo) => Db | null; now?: () => Date }): Record<'meta:pages' | 'meta:post-test' | 'meta:status' | 'meta:insights', CliCommand>`
    (`openDb` default: `createDb(DATABASE_URL)` when set, else `null`; the DB is always destroyed at the end)
  - Shared options: `--config-dir <path>` (default `<cwd>/config`), `--json` (machine output, one JSON document).
  - `meta:pages [--no-sync]`: list + match; sync into `pages` unless `--no-sync` (needs `DATABASE_URL`, else exit 2 naming it).
  - `meta:post-test --page <key> --image <path> (--at <iso-with-offset> | --now) [--caption <text>] [--key <idempotency-key>]`:
    default caption `agentS test post <at or now ISO>`; default key `post-test:<page>:<at ISO or 'now'>:<first 12 hex of sha256(image bytes)>`;
    needs `DATABASE_URL` (posts row). `--now` publishes immediately and is documented as "test pages only".
  - `meta:status --post <fbPostId>`: page resolved from the post id prefix via the profiles' `facebookPageId`;
    updates the local row when a DB is available and the page is known, else prints `local: not updated (<reason>)`.
  - `meta:insights --post <fbPostId>`: prints `<metric>  <value>` lines (object values as `k=v` pairs), then `unsupported: ...` if any.
  - Exit codes: 0 ok; 1 a `MetaError` or config error (`<kind>: <message>` on `err`, plus the hints from the
    analysis); 2 bad arguments.
  - `export const metaCommands = createMetaCommands()`.
- `src/cli/commands/index.ts`: add the four entries from `metaCommands`. Nothing else changes there.
- Assumption (planner): `--post` takes the Graph post id (`<page-id>_<post-id>`), not the local `posts.id`. Why: the
  page then comes from the id itself, so the command needs no cross-page DB read (forbidden outside
  analytics/watchdog) and also works for posts made outside agentS. Alternatives: local id + a `--page` option.
- Assumption (planner): `--at` must carry an explicit offset or `Z`. Why: an owner in Vietnam typing a bare time
  could schedule 7 hours off. Alternatives: interpret bare times in `app.timezone`.

## Work
- [ ] Write `src/meta/client.ts` and `src/meta/index.ts`.
- [ ] Write `src/cli/commands/meta.ts` and register the commands.
- [ ] Write fixtures `test/fixtures/meta/cli/config/app.yaml`, `.../pages/alpha-news.yaml`, `.../pages/beta-tech.yaml`
      (fake page ids matching the Graph fixtures) and the Graph response fixtures the CLI test needs.
- [ ] Write `test/meta/client.test.ts` and `test/cli/meta-commands.test.ts` (DB cases `skipIf(!hasTestDb())`,
      with `openDb` returning the `withTestDb()` handle).
- [ ] Run `npm run typecheck`, `npm run lint` and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/meta/client.test.ts test/cli/meta-commands.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Change behaviour inside `src/meta/*.ts` files owned by T-012..T-017; a bug there goes in the Handoff log (or a bug file).
- Print or log a token, the app secret, or the full `DATABASE_URL`.
- Add a command that posts without `--page` and `--image`, or a bulk/all-pages post command.

## Handoff log
- planner 2026-12-10: the integrating code task of requirement 02 (only editor of `src/meta/index.ts` and, after
  T-009, the CLI registry). Assumptions: `--post` takes the Graph post id; `--at` needs an explicit offset.
- 2026-12-11 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12T00:45:27.602Z · T-018: approved on dashboard by the dashboard
- 2026-12-12 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12T00:45:47.693Z · T-018: approved on dashboard by the dashboard
- 2026-12-12 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12T00:46:03.560Z · T-018: approved on dashboard by the dashboard
- 2026-12-12 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12T00:49:52.678Z · T-018: approved on dashboard by the dashboard
- 2026-12-12 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12T00:51:55.177Z · T-018: approved on dashboard by the dashboard
- 2026-12-12 conductor: attempt budget exhausted (21 sessions never reached the model — check the agent install or usage limit) — no further attempt is made; raise attempts.maxSessions / attempts.maxCostUsd to allow more
- 2026-12-12T01:03:10.446Z · T-018: approved on dashboard by the dashboard
- developer 2026-12-11: added `createMetaClient`, the `index.ts` re-exports, the four `meta:*` commands, CLI fixtures and tests. typecheck, lint, the two test files (33/33, DB cases ran) and `agentq task tests affected --run` passed.
- Decided: `meta:post-test` creates a missing `pages` row (`posts.page_id` refers to it); DB errors print only their code (messages can echo URL parts); the default key uses `--at` normalised to UTC; tests give `openDb` a fresh handle on the `withTestDb` schema, as the command destroys it.
- Denied by the allow-list, not retried: `echo "exit $?"` (chained after the affected-tests run, so `npm run cli -- help` and `git status --short` in that call did not run) and, while exploring, `env | cut -d= -f1 | grep -c DATABASE; env | cut -d= -f1 | grep DATABASE`.
- Also denied, so the outcome block went unchecked: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-018 && agentq task outcome check --file logs/T-018-final.md`.
- Left: a real run against Meta with real tokens (`meta:pages`, `meta:post-test`, `meta:status`, `meta:insights`); no test here touches the network.
- developer 2026-12-12: re-checked the work after `main` was merged in, with no code change. `npm run typecheck`, `npm run lint`, the two verify test files plus their two `*.edge.test.ts` files (69/69) and `agentq task tests affected --run` all passed. No verify line was left to the verifier.
- Denied again, not retried: `agentq task tests affected --run; echo "exit=$?"` (the plain run printed nothing and was not reported as failed) and `agentq task outcome check --file logs/T-018-final.md` (needs approval, so the outcome block is unchecked).
- qa 2026-12-12: read the contract and diff, ran the four task test files (69/69, DB cases ran), typecheck, lint and `agentq task tests affected --run` (no output, no failure). Added `test/cli/meta-commands.qa.test.ts` (4 tests: missing config dir, malformed `--post` ids, `--post` without a value, 190 hint with an echoed token). No bug found.
- Decided: `meta:pages` checks the Meta env variables before `DATABASE_URL`, so with both missing it exits 1 rather than 2. The contract does not order the two, so I filed no bug.
- Denied, not retried: `npx eslint test/cli/meta-commands.qa.test.ts` (covered by `npm run lint`, which passed) and a chained `eslint; tsc; prettier` call. Left to the verifier: the verify lines. Not done: any run against the real Graph API.
