---
title: Project foundation - TypeScript workspace, config, database, LLM gateway
priority: high
prefer-agent: null
draft: false
planned: true
tasks: [T-001, T-002, T-003, T-004, T-005, T-006, T-007, T-008, T-009, T-010, T-011]
---

# Project foundation - TypeScript workspace, config, database, LLM gateway

## Goal
agentS runs ~50 Vietnamese Facebook content pages (news aggregation, text + image, 50 distinct niches) with no
human approval per post. Every later requirement (Graph API client, ingestion, content pipeline, analytics,
watchdog, daily runner) needs the same base: a strict TypeScript project, typed config, a Postgres schema with
migrations, structured logging, and one gateway for all Claude calls. This requirement builds only that base so
the later ones can be planned and run in parallel.

## Scope
- In:
  - Node.js >= 22 (machine has 26) + TypeScript `strict`, ESM, **npm** (pnpm is not installed).
  - Single-package layout: `src/{core,db,llm,meta,ingest,pipeline,analytics,watchdog,cli}/`, tests in `test/`.
  - Tooling: `vitest`, `eslint` + `typescript-eslint`, `tsx`; `npm run check` = typecheck + lint + test.
  - `docker-compose.yml` with Postgres 16+ for local dev; `.env.example` (a real `.env` is git-ignored).
  - Config validated with `zod`: global `config/app.yaml` + one profile per page `config/pages/<page-key>.yaml`
    (Facebook page id, niche, persona, voice rules, banned topics, sources, posting windows, posts per day,
    image template set, `autoPublish` flag). Invalid config fails fast naming the bad field.
  - Typed DB access (Kysely recommended) with SQL migrations in `src/db/migrations/`. Initial tables: `pages`,
    `sources`, `articles`, `briefs`, `drafts`, `reviews`, `posts`, `post_metrics`, `events` (audit log),
    `page_state` (paused flag + reason). Every page-owned row carries `page_id`.
  - Structured JSON logging (pino) with `page_id`, `run_id`, `stage`.
  - `LlmGateway` interface in `src/llm/` with an implementation on `@anthropic-ai/sdk`: per-role model from
    config, prompt caching of the stable page-profile prefix, Message Batches for bulk jobs, structured output
    parsed with `zod`, explicit handling of `stop_reason` `refusal` / `max_tokens`, token usage written to
    `events` per call. A fake implementation for tests.
  - CLI entry `npm run cli -- <command>` with `doctor`: config valid, DB reachable, migrations applied.
- Out:
  - Any Facebook call or content logic (later requirements). Any web dashboard.

## Constraints
- No secrets in the repo; tokens and keys come from environment variables only and are redacted in logs.
- Tests never touch the network or a real LLM: fake `LlmGateway` + recorded fixtures.
- Page isolation: repository functions take `pageId` as a required argument; no query reads across pages
  except explicit admin/report queries in `src/analytics` and `src/watchdog`.
- `src/llm/` is the only module that imports `@anthropic-ai/sdk`.
- Default model for every role: `claude-opus-5-5`, overridable per role in `config/app.yaml`.

## Acceptance criteria
- `npm ci && npm run check` exits 0 on a clean clone.
- `docker compose up -d db && npm run db:migrate` creates every table above; a second run is a no-op.
- `npm run cli -- doctor` exits 0 with valid config and a migrated DB; exits non-zero naming the field when a
  page profile is invalid (test with a broken fixture profile).
- Unit tests: config schema valid/invalid, repository page scoping, gateway structured-reply parsing, refusal
  handling, usage recording (all with the fake client).

## Open questions
- Claude auth for unattended production runs: Anthropic API key (recommended) or the owner's Claude Max
  subscription through Claude Code headless? The gateway must allow both; the owner picks which ships first.
- Per-role models: keep `claude-opus-5-5` everywhere, or cheaper models for bulk roles (Haiku 5.5 for article
  triage, Sonnet 5.5 for the writer)? Owner decides; config supports either.
