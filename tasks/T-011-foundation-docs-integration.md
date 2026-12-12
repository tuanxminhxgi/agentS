---
id: T-011
title: Add the README and foundation docs, and run the full check for requirement 01
status: doing
deps: [T-001, T-002, T-003, T-004, T-005, T-006, T-007, T-008, T-009]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run
  - grep -q "npm run cli -- doctor" README.md
  - grep -q "npm run db:migrate" README.md
  - grep -q "TEST_DATABASE_URL" docs/foundation.md
  - grep -q "llm.models" docs/foundation.md
  - agentq task tests affected --run
manual:
  - "On a fresh clone: `npm ci && npm run check` exits 0."
  - "With Docker running: `docker compose up -d db && npm run db:migrate` lists the applied migration, and a second `npm run db:migrate` prints `no pending migrations`."
  - "`npm run cli -- doctor` exits 0 with the repo config and the migrated dev DB; copying `test/fixtures/config/broken/pages/broken-page.yaml` into `config/pages/` makes it exit 1, naming the file and `postsPerDay` (remove the copy afterwards)."
owner: worker:w1
updated: 2026-12-12T01:19:59.626Z
complexity: S
tier: light
domains: []
touches:
  - "README.md"
  - "docs/foundation.md"
  - "test/docs/foundation-accuracy.test.ts"
  - "test/docs/quick-start.test.ts"
  - "src/cli/commands/doctor.ts"
  - "src/db/connection.ts"
  - "test/core/config.test.ts"
  - "src/db/migrate.ts"
  - "test/db/migrate-concurrent-schema-drop.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: null
workflow: null
---

# T-011 · Add the README and foundation docs, and run the full check for requirement 01

Area: foundation
Depends on: T-001, T-002, T-003, T-004, T-005, T-006, T-007, T-008, T-009
File: `docs/foundation.md`
Requirement: `requirements/01-project-foundation.md`

## Goal
The owner and every later requirement's agents need one place that says how to set up and run the base:
install, local Postgres, env variables, migrations, `doctor`, config layout, the module boundaries, and how to
call Claude through the gateway. This is also the integrating last task: it runs the full typecheck, lint and test
suite on the merged result.

## Orchestration analysis
1. End goal: `README.md` (short: what agentS is, quick start, scripts) and `docs/foundation.md` (setup and
   conventions) describe what T-001..T-009 actually built, and the full checks are green.
2. Subtasks: (a) read the merged code (package.json scripts, config schemas, migrate, doctor, llm index);
   (b) write the README; (c) write `docs/foundation.md`; (d) run the full checks.
3. Dependencies between subtasks: (a) before (b) and (c); (d) last.
4. What can run independently or in parallel: nothing; it depends on every code task of the requirement.
   It does not wait for T-010 (blocked on Q-003). The docs mark `llm.auth: claude-code` as "not available yet
   (Q-003)".
5. Expertise and tools: technical writing in English; the repository as merged.
6. Validation: the greps in verify prove the key commands and settings are documented. The full typecheck, lint
   and test run proves the pieces fit together. The clean-clone, real-Docker and real-doctor runs are manual,
   because they need the network, Docker, or the owner's dev DB.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`; `npx vitest run`; the four
   `grep -q` checks on `README.md` and `docs/foundation.md`; `agentq task tests affected --run`. Then a human
   confirms the three `manual:` items.

## Contract
- `README.md` sections: What it is (one paragraph: ~50 Vietnamese news pages, official Graph API, no per-post
  approval, local machine) · Requirements (Node >= 22, npm, Docker) · Quick start (copy `.env.example` to `.env`;
  `docker compose up -d db`; `npm ci`; `npm run db:migrate`; `npm run cli -- doctor`) · Scripts (`check`,
  `typecheck`, `lint`, `test`, `db:migrate`, `cli`) · Link to `docs/foundation.md`.
- `docs/foundation.md` sections: Layout (`src/` modules and what each will hold) · Config (`config/app.yaml` fields,
  page profile fields from `config/pages/_template.yaml`, the `ConfigError` format, `autoPublish` default false,
  `llm.models` per-role override and the open Q-004) · Database (tables, `page_id` rule, how to add a migration, why
  names are never schema-qualified, `TEST_DATABASE_URL` and the per-file test schema) · Logging (fields, redaction) ·
  LLM gateway (`LlmGateway`/`LlmBatchGateway`, structured output via a forced tool, typed errors, usage in `events` as
  `llm.usage`, `FakeLlmGateway` for tests, `llm.auth` values with `claude-code` pending Q-003) · Module rules (only
  `src/llm` imports the SDK, only `src/db` imports `pg`, queries only in `src/db`/`src/analytics`/`src/watchdog`) ·
  Secrets (env names, never in YAML or logs).
- Docs describe the code as merged. Where it differs from this Contract, follow the code and note it in the Handoff log.

## Work
- [ ] Read `package.json`, `src/core/config/*.ts`, `src/db/migrate.ts`, `src/cli/commands/doctor.ts`, `src/llm/index.ts`.
- [ ] Write `README.md` and `docs/foundation.md`.
- [ ] Run `npm run typecheck`, `npm run lint` and `npx vitest run`.

## Done when (each item checkable by a command)
- [ ] `npm run typecheck`, `npm run lint`, `npx vitest run` exit 0 with `TEST_DATABASE_URL` set
- [ ] the four `grep -q` lines in verify exit 0

## Do not
- Change code. A mismatch between code and the Contract goes in the Handoff log, or becomes a bug, not a fix here.
- Document requirements 02-07 beyond one line each under "Roadmap".

## Handoff log
- planner 2026-12-10: the requirement's final docs task and integrating last part, so it runs the full suite.
  The clean clone, Docker migrate twice, and real doctor are `manual:` because they need the network, Docker, or
  the dev DB.
- 2026-12-11 supervisor (S-018, out-of-scope-test): escalate-human — T-011: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-11 supervisor (S-053, out-of-scope-test): escalate-human — T-011: escalated to a human (no notify channel configured; the INBOX shows it)
- 2026-12-12 supervisor (S-061, out-of-scope-test): escalate-human — T-011: escalated to a human (no notify channel configured; the INBOX shows it)
