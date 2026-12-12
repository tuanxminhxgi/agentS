# Foundation: setup and conventions

This document describes what requirement 01 built. Where the code differs from the plan, the text says so.
Quick start and scripts are in [README.md](../README.md).

## Layout

- `src/core/` - shared pieces: `config/` (YAML schemas and loader), `logger.ts` (pino logger), `secrets.ts`
  (secret env names and redaction values), `ids.ts` (branded id types).
- `src/db/` - Postgres access: `connection.ts` (`createDb`, `pingDb`), `migrate.ts` (SQL migration runner),
  `migrations/` (numbered `.sql` files), `schema.ts` (table types), `repositories/` (queries per table).
- `src/llm/` - the Claude gateway: `types.ts`, `anthropic.ts`, `anthropic-batches.ts`, `structured.ts`, `errors.ts`,
  `fake.ts` (test double), `events-usage-recorder.ts`.
- `src/cli/` - the `agents` CLI entry point (`main.ts`) and commands (`commands/doctor.ts`, `commands/meta.ts`).
- `src/meta/`, `src/ingest/`, `src/pipeline/`, `src/analytics/`, `src/watchdog/`, `src/runner/` - code and
  placeholders for requirements 02-07. They are not described here.
- `config/` - `app.yaml` (global settings) and `pages/_template.yaml` (one profile per page).
- `test/` - Vitest tests, mirroring `src/`, plus `test/helpers/db.ts` for database tests.

## Config

`loadConfig(dir)` reads `app.yaml` and every `pages/*.yaml` (files starting with `_` are skipped). It collects all
problems and throws one `ConfigError`. Each problem is one line:

```
<file>: <path> - <message>
```

### `config/app.yaml`

Top-level sections, all validated with strict schemas (unknown keys are errors):

- `timezone` - default `Asia/Ho_Chi_Minh`.
- `llm` - `auth` (`api-key` or `claude-code`, default `api-key`), `defaultModel` (default `claude-opus-5-5`),
  `models` (per-role override, see below), `maxTokens` (256-64000, default 4096).
- `log.level` - default `info`. **Not applied yet:** the CLI does not pass this value to `createLogger`. The logger
  uses the `LOG_LEVEL` env variable, then `info`.
- `ingest`, `watchdog`, `runner`, `meta` - settings for the later requirements. Each has defaults.

### Page profile (`config/pages/<name>.yaml`)

Fields from `config/pages/_template.yaml`:

- `facebookPageId` (digits only), `name`, `niche`, `language` (`vi`), `persona`, `voiceRules` (at least one),
  `bannedTopics`.
- `sources` (at least one): each has `kind` and `url` (http or https), `enabled` (default true), optional
  `maxItems` (1-500). `rss` and `sitemap` need nothing else. `html` also needs `selectors.item` and
  `selectors.link`, with optional `selectors.title` and `selectors.date`, and may have `archiveUrl` containing at
  least one of `{yyyy}`, `{mm}`, `{dd}`, `{page}`.
- `postingWindows` (at least one): `start` and `end` as `HH:MM`, with `end` later than `start`.
- `postsPerDay` - integer 0-10.
- `imageTemplates` (at least one), `autoPublish` (default **false**: a post is not published without review).

### Model per role: `llm.models`

`llm.models` maps a role name to a model. A role with no entry uses `llm.defaultModel`. The roles are `triage`,
`writer`, `reviewer`, `analyst` and `moderator`. The defaults are all opus, as the requirement says. Whether roles
should use different defaults is an open question, **Q-004**; until it is answered, change `llm.models` by hand.

## Database

- Migrations: `src/db/migrations/NNNN_name.sql`, run in name order by `npm run db:migrate`. The runner records each
  applied name in a `kysely_migration` table inside the connection's current schema.
- Tables (`src/db/schema.ts`): `pages`, `page_state`, `sources`, `articles`, `briefs`, `drafts`, `reviews`, `posts`,
  `post_metrics`, `events`, `ingest_seen`.
- `page_id` rule: the tables listed in `PAGE_OWNED_TABLES` in `src/db/schema.ts` belong to one page and carry
  `page_id`. `events` is not in that list, because its `page_id` may be null.
- Table names are not schema-qualified in SQL. The schema comes from the connection's `search_path`, so tests and
  a second database can use another schema. `doctor --search-path <path>` checks that path.
- Adding a migration: create the next numbered file. Do not edit an applied one.
- Tests: `TEST_DATABASE_URL` must point at a database that can be written to. `withTestDb()` in
  `test/helpers/db.ts` gives each test file its own schema (`t_<hex>`), migrates it, and drops it at the end.
- `db:migrate` reads `DATABASE_URL` from the shell only. It does not load `.env`.

## Logging

`createLogger()` returns a pino logger with the level from `LOG_LEVEL` (default `info`). `withContext(logger,
{ pageId, runId, stage })` adds `page_id`, `run_id` and `stage` to every line.

Redaction, in two layers:

1. Keys named `token`, `apiKey`, `api_key`, `password`, `secret`, `authorization` or `access_token` are replaced
   with `[REDACTED]`. The rule covers the top level and one level below it
   (`{ a: { token } }` is redacted, `{ a: { b: { token } } }` is not), plus `headers.authorization`.
2. Every value from the secret env names (see Secrets) is replaced in every string and in the final JSON line,
   longest value first. Values shorter than 8 characters are ignored.

Do not rely on the key rule for deeper objects: pass secrets through the env, not through log fields.

## LLM gateway

- `LlmGateway.generate(request)` returns `{ value, model, usage, stopReason }`. `value` is parsed against a zod
  schema.
- Structured output: `structured.ts` converts the zod schema to JSON Schema and forces a tool call with that
  schema's name (snake_case, 1-64 characters).
- `cachedPrefix` marks the part of the prompt that Anthropic caches (`cache_control: ephemeral`).
- Typed errors (`src/llm/errors.ts`): `LlmRefusalError` (refusal), `LlmMaxTokensError` (output cut off),
  `LlmParseError` (the value does not match the schema; keeps the issues), `LlmApiError` (API error, with a
  `retryable` flag).
- Usage: every call is written to `events` with type `llm.usage` and payload `role`, `model`, `outcome`,
  `stopReason`, the four token counts, and `batchId` / `customId` for batches.
- `LlmBatchGateway` (`submitBatch` / `fetchBatch`) uses the Message Batches API. It needs `llm.auth: api-key`.
- `FakeLlmGateway` (`src/llm/fake.ts`) returns scripted replies per schema name and records requests. Tests use
  it instead of the API.
- `llm.auth` values: `api-key` uses `ANTHROPIC_API_KEY`. `claude-code` is **not available yet**: `createLlmGateway`
  throws `llm.auth claude-code is not implemented yet (T-010, Q-003)`. It waits for the owner's answer to Q-003
  (see the requirement).

## Module rules

Enforced by `eslint.config.js` (`npm run lint`) and tests:

- Only `src/llm` may import `@anthropic-ai/sdk`. `src/db` and `test/helpers` may not.
- Only `src/db` and `test/helpers` may import `pg`.
- Query code (`selectFrom`, `insertInto`, `updateTable`, `deleteFrom`, `` sql` ``) is allowed only under `src/db/`,
  `src/analytics/` and `src/watchdog/`. `test/db/query-boundary.test.ts` checks this.

## Secrets

Secret env names (`src/core/secrets.ts`): `ANTHROPIC_API_KEY`, `DATABASE_URL`, `TEST_DATABASE_URL`,
`META_SYSTEM_USER_TOKEN`, `META_APP_SECRET`. Set them in `.env` (git-ignored; see `.env.example`) or in the shell.
They never go in YAML or in logs. A missing value fails with `missing environment variable <NAME>`.

## Doctor

`npm run cli -- doctor` prints one line per check and exits 0 only if all pass:

- `config` - the YAML loads; prints the page count and ids.
- `database` - `DATABASE_URL` is set and valid, and the server answers (5 s timeout). Prints host, port and database
  name, never credentials.
- `migrations` - no pending migrations.

Options: `--config-dir`, `--database-url-env`, `--search-path`. Bad arguments exit 2.
