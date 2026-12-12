---
id: T-019
title: Add the Meta Graph setup and usage docs, and run the full check for requirement 02
status: done
deps: [T-011, T-012, T-013, T-014, T-015, T-016, T-017, T-018]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run
  - grep -q "META_SYSTEM_USER_TOKEN" docs/meta-graph.md
  - grep -q "pages_manage_posts" docs/meta-graph.md
  - grep -q "meta:post-test" docs/meta-graph.md
  - grep -q "graphApiVersion" docs/meta-graph.md
  - grep -q "docs/meta-graph.md" README.md
  - agentq task tests affected --run
manual:
  - "Owner setup done once (cannot be automated): Business Portfolio, test page(s) in it, a Business-type Meta App, a System User with the test pages assigned and a token with the permissions listed in docs/meta-graph.md; `META_SYSTEM_USER_TOKEN` and `META_APP_SECRET` in `.env`."
  - "`npm run cli -- meta:pages` lists the owner's test pages and maps each to its profile key."
  - "`npm run cli -- meta:post-test --page <test-page-key> --image <jpeg> --at <time 30+ minutes ahead, with offset>` prints a post id; the post appears in Meta Business Suite's scheduled list and is published at that time; `meta:status --post <id>` then shows `published` and a permalink. If Meta refuses the post (App Review / Business Verification), put the printed error in tasks/INBOX.md."
  - "A day later, `npm run cli -- meta:insights --post <id>` prints numbers; any metric listed under `unsupported:` is replaced in `config/app.yaml` (`meta.insights`)."
owner: null
updated: 2026-12-12T04:48:18.500Z
complexity: S
tier: light
prefer-agent: null
domains: []
touches:
  - "docs/meta-graph.md"
  - "README.md"
  - "test/docs/meta-graph-insights-example.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-019 · Add the Meta Graph setup and usage docs, and run the full check for requirement 02

Area: meta-graph
Depends on: T-011, T-012, T-013, T-014, T-015, T-016, T-017, T-018
File: `docs/meta-graph.md`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
The Meta setup is the one part of phase 0 only the owner can do (Business Portfolio, System User, token,
permissions), and the owner's first real post is the proof that it works. The owner needs one page explaining that
setup and the four commands, and later requirements' agents need the client's rules (capabilities, idempotency,
retry, secrets). This task is also the integrating last part: it runs the full suite on the merged result.

## Orchestration analysis
1. End goal: `docs/meta-graph.md` describes the owner's setup and the merged `src/meta` API, `README.md` links to
   it, and the full typecheck, lint and test run is green.
2. Subtasks: (a) read the merged code (`src/meta/*.ts`, `src/cli/commands/meta.ts`, the `meta` block of
   `config/app.yaml`); (b) write `docs/meta-graph.md`; (c) add a README section; (d) run the full checks.
3. Dependencies between subtasks: (a) before (b) and (c); (d) last.
4. What can run independently or in parallel: nothing; it depends on every code task of the requirement and on
   T-011 (which creates `README.md`).
5. Expertise and tools: technical writing in English; Meta Business Suite / System User terminology; the merged code.
6. Validation: the greps prove the env names, the permissions, the commands and the config key are documented; the
   full suite proves the modules fit together. The real Graph API runs are `manual:` because they need the owner's
   Meta account, token and a test page.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`; `npx vitest run`; the five
   `grep -q` checks; `agentq task tests affected --run`. Then the owner confirms the four `manual:` items.

## Contract
- `docs/meta-graph.md` sections:
  - Owner setup (step by step): Business Portfolio; add the test pages; create a Meta App of type Business and
    connect it to the portfolio; create a System User (admin or employee) and assign the pages with "Create
    content", "Moderate" and "View insights" (or full control); generate the token for the app with the
    permissions `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `pages_read_user_content`,
    `pages_manage_engagement`, `read_insights`, `business_management`; put `META_SYSTEM_USER_TOKEN` and
    `META_APP_SECRET` in `.env`; set `facebookPageId` in each page profile. Note that whether App Review or Business
    Verification is needed for own pages with an app in development mode is confirmed by the first `meta:post-test`.
  - Commands: the four `meta:*` commands with their options, an example output each, exit codes; `--now` is for test
    pages only.
  - Config: the `meta` block of `config/app.yaml` (`graphApiVersion`, schedule window, retry, rate limit, photo,
    status grace, insight metrics) and when to change it.
  - How it works (for later requirements): capabilities (`MetaReader` / `MetaPublisher` / `MetaModerator`),
    scheduled posts done by Facebook, upload-then-feed flow, idempotency keys and the `pending` rule, retry modes,
    usage-header throttling, error kinds, page tokens in memory only, no token in URLs or logs, tests with
    `graphFake` fixtures.
- `README.md`: a short "Meta Graph API" section (two or three lines) linking `docs/meta-graph.md` and naming
  `npm run cli -- meta:pages` as the first check. Keep T-011's content.
- Docs describe the code as merged. Where it differs from this Contract, follow the code and note it in the Handoff log.

## Work
- [ ] Read the merged `src/meta`, `src/cli/commands/meta.ts`, `config/app.yaml`.
- [ ] Write `docs/meta-graph.md` and the README section.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run`.

## Done when (each item checkable by a command)
- [ ] `npm run typecheck`, `npm run lint`, `npx vitest run` exit 0 with `TEST_DATABASE_URL` set
- [ ] the five `grep -q` lines in verify exit 0

## Do not
- Change code. A mismatch goes in the Handoff log or becomes a bug, not a fix here.
- Put a real token, app secret, page id or Business id in the docs.

## Handoff log
- planner 2026-12-10: the requirement's final docs task and integrating last part, so it runs the full suite. The
  owner's Meta setup and the real post/status/insights runs are `manual:` (they need the owner's account); a refused
  post goes to the INBOX, as the requirement's open question asks.
- 2026-12-12 conductor: verify red on HEAD too: npx vitest run — not caused by this task (root fix: T-090) — the parent stays stopped until a person releases it
- 2026-12-12 supervisor (S-074, out-of-scope-test): escalate-human — T-019: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12 conductor: baseline green again (command green on HEAD 96596bd6) — retried
- developer: wrote `docs/meta-graph.md` (owner setup, the four commands with output examples and exit codes, the
  `meta` config block, how the client works) from the merged `src/meta/*.ts`, `src/cli/commands/meta.ts` and the
  `meta` block of `config/app.yaml`; added a "Meta Graph API" section to `README.md` after the quick start, keeping
  T-011's content. Only fake ids and tokens appear in the docs.
- developer: code differs from the Contract in one place, documented as the code: `--now` is not checked against
  test pages (the docs say "test pages only" as an owner rule). Not changed here, per "Do not change code". A bug or
  a code guard is for the owner to decide. The insights fallback, usage waits and error kinds are described as merged.
- developer: ran `npm run typecheck` and `npm run lint` (both clean), the five `grep -q` lines (pass), and
  `agentq task tests affected --run` (no output, no affected tests). Left `npx vitest run` to the verifier: it is a
  whole-suite line and the role rules forbid running it here. The four `manual:` items need the owner's Meta account.
- denied by the allow-list, not run: `agentq task outcome check --file /tmp/T-019-outcome.md`. The outcome block
  in my final message was not validated by that command; the verifier or owner should run it.
- left: verifier runs `npx vitest run` (with `TEST_DATABASE_URL`) and the owner confirms the four `manual:` items.
- qa: read the docs against the merged `src/meta`, `src/cli/commands/meta.ts` and `config/app.yaml`; ran typecheck, lint, the five greps and `agentq task tests affected --run` (all clean). Everything matches the code except one example: the `meta:insights` output shows `post_clicks` as a value and as `unsupported`. Filed B-T019-1 (docs only, low) with the repro `test/docs/meta-graph-insights-example.test.ts`.
- qa: small gaps, not filed as bugs: `meta:status` has a third `local:` reason (`no profile for Facebook page <id>`) that the docs omit; `--now` is not guarded by code (the docs say so).
- qa: left to the verifier: `npx vitest run` (whole suite) and the four `manual:` items. `ok` is false until B-T019-1 is fixed.
- 2026-12-12 supervisor (S-083, manual-check): escalate-human — T-019: escalated to a human (no notify channel configured; the INBOX shows it)
- developer (this round): no code or doc edits; B-T019-1 is already `fixed` in the tree (the `post_clicks  7` line is gone from the `meta:insights` example). Ran `npm run typecheck` and `npm run lint` (clean), the five `grep -q` lines (all pass), `npx vitest run test/docs/meta-graph-insights-example.test.ts` (2 passed), and `agentq task tests affected --run` (no output).
- developer (this round): left to the verifier: whole-suite `npx vitest run` with `TEST_DATABASE_URL` (the role forbids running it here) and the four `manual:` items (owner's Meta account, `meta:post-test` against a real test page). Nothing is blocked on code.
- developer (this round): denied by the allow-list, not run: `agentq task outcome check --file /tmp/T-019-outcome.md`. The outcome block was not validated; the verifier or owner should run it.
- qa (this round): re-ran `npm run typecheck`, `npm run lint`, the five `grep -q` lines, `npx vitest run test/docs/meta-graph-insights-example.test.ts` (2 passed) and `agentq task tests affected --run` (no output): all clean. B-T019-1 is fixed; the `meta:insights` example now lists `post_clicks` only under `unsupported:`. Re-read `meta:status` in `src/cli/commands/meta.ts` against the docs.
- qa: no new bug, so `ok: true`, `bugs: []`. Small gap left as a note, not a bug: the docs omit the third `local:` reason of `meta:status` (`no profile for Facebook page <id>`).
- qa: left to the verifier: whole-suite `npx vitest run` with `TEST_DATABASE_URL`, and the four `manual:` items (owner's Meta account, `meta:post-test` on a real test page). I wrote no new test this round; the rerun command is the existing docs test.
- 2026-12-12 supervisor (S-084, manual-check): escalate-human — T-019: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12T04:47:46.367Z · T-019: confirmed the manual checks of on dashboard by the dashboard
