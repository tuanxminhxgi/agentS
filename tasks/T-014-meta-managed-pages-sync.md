---
id: T-014
title: Add managed-page listing, the in-memory page token store, and the sync of matched pages into the pages table
status: doing
deps: [T-005, T-013]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/meta/pages.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w3
updated: 2026-12-11T11:03:42.122Z
complexity: M
tier: standard
prefer-agent: null
domains: []
risk: medium
touches:
  - "src/meta/pages.ts"
  - "test/meta/pages.test.ts"
  - "test/fixtures/meta/pages/**"
  - "src/meta/http.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-014 · Add managed-page listing, the in-memory page token store, and the sync of matched pages into the pages table

Area: meta-graph
Depends on: T-005, T-013
File: `src/meta/pages.ts`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
Every page-level call needs that page's access token, and the owner needs to see which of the ~50 page profiles
the System User can actually manage. This task lists the managed pages with their tokens, keeps the tokens in
memory, and records the pages that match a profile in the `pages` table, reporting profiles without access and
pages without a profile.

## Orchestration analysis
1. End goal: `listManagedPages()` returns every page the system token manages (all cursor pages);
   `PageTokenStore` answers `tokenFor(fbPageId)` from one cached listing; `syncPages()` upserts each profile whose
   `facebookPageId` is managed and returns a report of matched / no-access / unmapped pages.
2. Subtasks: (a) `listManagedPages`; (b) `PageTokenStore` (implements `PageTokenProvider`); (c) `matchPages` (pure)
   and `syncPages` (DB through `upsertPage`); (d) fixtures; (e) tests.
3. Dependencies between subtasks: (a) before (b) and (c); (d) before (e).
4. What can run independently or in parallel: runs in parallel with T-015 and T-017 (no shared files; they use a
   fake `PageTokenProvider`). T-018 wires the store into the facade and the `meta:pages` command.
5. Expertise and tools: T-013 `GraphClient.getPaged`, `AccessToken`; T-005 `upsertPage`; T-003 `LoadedConfig`;
   vitest with `graphFake` and `withTestDb`.
6. Validation: with `graphFake` serving two cursor pages of `/me/accounts` (3 pages in total), `listManagedPages`
   returns 3 entries with `AccessToken`s, made 2 calls, and the second call carried `after=<cursor>`.
   `tokenFor` for a known id returns the right token and calls `/me/accounts` only once across several calls;
   an unknown id throws `MetaPermissionError` whose message names the id and not a token; `invalidate()` makes the
   next `tokenFor` list again. A page without `CREATE_CONTENT` in `tasks` is listed with `canPublish: false`.
   `matchPages` with profiles alpha (managed), beta (not managed) and a managed page with no profile gives one
   entry in each list. `syncPages` on a test DB (`describe.skipIf(!hasTestDb())`) upserts only alpha (`fb_page_id`
   set, name/niche from the profile) and a second run changes nothing. `JSON.stringify(report)` contains no token.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/meta/pages.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/meta/pages.ts`:
  - `export interface ManagedPage { fbPageId: string; name: string; tasks: string[]; canPublish: boolean /* tasks includes CREATE_CONTENT or MANAGE */; token: AccessToken }`
  - `export async function listManagedPages(graph: GraphClient, systemToken: AccessToken, opts?: { maxPages?: number /* default 500 */ }): Promise<ManagedPage[]>`
    (`GET /me/accounts`, fields `id,name,access_token,tasks`, `limit=100`, via `getPaged`). A row without
    `access_token` is skipped and logged once as a warning `meta.pages.no_token` with the page id only.
  - `export class PageTokenStore implements PageTokenProvider { constructor(graph: GraphClient, systemToken: AccessToken); tokenFor(fbPageId: string): Promise<AccessToken>; list(): Promise<ManagedPage[]>; invalidate(): void }`
    - one in-flight listing shared by concurrent callers; the result is cached for the process lifetime until `invalidate()`.
  - `export interface PageSyncReport { matched: { key: PageId; fbPageId: string; remoteName: string; canPublish: boolean }[]; noAccess: { key: PageId; fbPageId: string }[]; unmapped: { fbPageId: string; name: string }[] }`
  - `export function matchPages(profiles: LoadedConfig['pages'], managed: ManagedPage[]): PageSyncReport` (pure; lists sorted by key / fbPageId)
  - `export async function syncPages(db: Db, profiles: LoadedConfig['pages'], managed: ManagedPage[]): Promise<PageSyncReport>`
    - calls `upsertPage(db, { id: key, fbPageId, name: profile.name, niche: profile.niche })` for every matched page; nothing for the others.
- Assumption (planner): page access tokens are kept in memory only and fetched again on each process start. Why:
  the requirement's "sync them into `pages`" is read as the pages, and the constraint says tokens come only from
  env and are never stored; a System User's page tokens can always be re-derived with one `/me/accounts` call.
  Alternatives: store page tokens encrypted in a new `pages` column (needs a migration and a key).
- Assumption (planner): the page profile is the source of truth for `pages.name`/`niche`; the remote name is only
  reported. Why: config already drives every other page field. Alternatives: store the remote name.
- Assumption (planner): only matched pages are upserted. Why: a managed page with no profile has no niche and must
  never be posted to. Alternatives: insert unmapped pages with a placeholder niche.

## Work
- [ ] Write `src/meta/pages.ts`.
- [ ] Write fixtures `test/fixtures/meta/pages/me-accounts-1.json`, `me-accounts-2.json` (fake ids and `EAAB-FAKE-...` tokens).
- [ ] Write `test/meta/pages.test.ts` (Graph parts always run; the `syncPages` block needs the test DB).
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run test/meta/pages.test.ts`.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/meta/pages.test.ts` exits 0 with `TEST_DATABASE_URL` set
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Write a page token to the DB, a log line, an event or the sync report.
- Query the DB directly (use `upsertPage`); edit `src/db/repositories/pages.ts` (T-005) - a missing function goes in the Handoff log.
- Edit `src/meta/index.ts` or the CLI registry (T-018).

## Handoff log
- planner 2026-12-10: split from requirement 02. Assumptions: page tokens in memory only; profile is the source of
  truth for name/niche; only matched pages are upserted. DB part needs `TEST_DATABASE_URL` (Q-002).
- developer 2026-12-11: added `src/meta/pages.ts`, two fixtures and `test/meta/pages.test.ts`; typecheck, lint and 12/12 tests pass (DB block ran); `agentq task tests affected --run` exited 0 with no output.
  Added `src/meta/http.ts` to `touches`: a read-only `GraphClient.logger` getter, because the Contract's signatures give the `no_token` warning no other way to reach the injected logger.
  "Second run changes nothing" holds for rows and values, but `upsertPage` always moves `updated_at` (left as is; the Contract says to call it for every match).
  Left for T-018: wiring. Not handled: two profiles with one `facebookPageId` make `syncPages` fail on the unique `fb_page_id`.
  Denied (needs approval), so the outcome block is unchecked: `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-014 && agentq task outcome check --file /tmp/T-014-outcome.md`
- qa 2026-12-11: added `test/meta/pages-edges.test.ts` (12 edge tests); 24/24 pass with `pages.test.ts` (DB blocks ran), typecheck and lint exit 0, `agentq task tests affected --run` exited 0 with no output.
  Verdict ok, no bugs filed (`reports/T-014.qa.json`). The `GraphClient.logger` getter is read-only and outside the original `touches`; I found no behaviour change from it.
  Left: wiring in T-018. No verify line was left unrun by me; the verifier still decides.
