# Context pack: foundation-config

Tasks: T-002 (logging + secrets), T-003 (config schema + loader), T-009 (`doctor` CLI command).
Requirement: `requirements/01-project-foundation.md`.

## Project conventions (fixed by T-001, do not re-decide)

- Node.js >= 22 (the machine runs 26), **npm** only (no pnpm/yarn), ESM (`"type": "module"`).
- TypeScript `strict` + `noUncheckedIndexedAccess`, `module`/`moduleResolution` = `NodeNext`:
  relative imports end in `.js` (`import { x } from "./loader.js"`) even though the file is `.ts`.
- No build step: code runs through `tsx` (`npm run cli -- <command>` = `tsx src/cli/main.ts <command>`).
- Tests: `vitest`, files `test/**/*.test.ts`, mirroring `src/` (`src/core/logger.ts` -> `test/core/logger.test.ts`).
  Fixtures under `test/fixtures/<area>/`. Tests never touch the network or a real LLM.
- Lint: ESLint flat config `eslint.config.js` with `typescript-eslint`. Rules that already exist:
  `@anthropic-ai/sdk` may only be imported under `src/llm/**`; `pg` only under `src/db/**`.
- `npm run check` = `typecheck` + `lint` + `test`.
- Every dependency for requirement 01 is already in `package.json` (T-001): `zod` (v4), `yaml`, `pino`, `kysely`,
  `pg`, `@anthropic-ai/sdk`. Do **not** add dependencies; if one is truly missing, write it in the Handoff log
  instead (package.json is under the queue's `lockfile` lock).
- IDs: `src/core/ids.ts` (T-001) exports `type PageId` (branded string, kebab-case page key = the profile file
  name without `.yaml`), `type RunId`, `asPageId(s: string): PageId` (throws on non-kebab-case), `newRunId(): RunId`.
- CLI: `src/cli/main.ts` exports `main(argv: string[], io?: CliIo): Promise<number>`; commands are registered in
  `src/cli/commands/index.ts` as `commands: Record<string, CliCommand>` where
  `CliCommand = { summary: string; run(args: string[], io: CliIo): Promise<number> }` and
  `CliIo = { out(line: string): void; err(line: string): void; env: NodeJS.ProcessEnv; cwd: string }`.
  `main` loads `.env` (if present) with `process.loadEnvFile` only when run as the entry point.

## Secrets (all tasks)

- Secrets come from environment variables only, never from YAML: `ANTHROPIC_API_KEY`, `DATABASE_URL`,
  `TEST_DATABASE_URL`, `META_SYSTEM_USER_TOKEN`, `META_APP_SECRET` (the last two are used by requirement 02).
- `.env.example` lists them with empty/placeholder values; `.env` is git-ignored.
- Logs must never contain a secret value (T-002 enforces it by key name AND by value).

## Logging decisions (T-002)

- pino, JSON lines to stdout. Context fields are snake_case: `page_id`, `run_id`, `stage`.
- Redaction is two-layer: pino `redact` paths for key names (`*.token`, `*.apiKey`, `*.api_key`, `*.password`,
  `*.secret`, `authorization`, `*.authorization`, `headers.authorization`, `access_token`, `*.access_token`) and a
  value scrubber that replaces any occurrence of the current secret env values (length >= 8) inside logged strings
  with `[REDACTED]`. pino's `formatters.log` hook is the place for the value scrubber.
- Tests capture output by passing a destination stream (`pino(options, stream)`), not by spying on stdout.

## Config decisions (T-003)

- Files: global `config/app.yaml`; one profile per page `config/pages/<page-key>.yaml`. The page key is the
  file name; it must be kebab-case (`asPageId`). Files starting with `_` are ignored (templates).
- Parsed with the `yaml` package, validated with `zod` **strict objects** (unknown keys are errors: catches typos).
- Errors: every issue of every file is collected (do not stop at the first file), then one `ConfigError` is thrown
  whose message has one line per issue: `<relative file>: <dotted.path[0].field> - <zod message>`.
  The CLI prints that message, so the field name always reaches the user.
- Times in `postingWindows` are `HH:MM` in `app.timezone` (default `Asia/Ho_Chi_Minh`).
- `autoPublish` defaults to `false` (shadow mode) - a page publishes only when its profile says so.
- LLM: `llm.defaultModel` defaults to `claude-opus-5-5`; `llm.models` maps a role name to a model id and overrides
  the default per role. `llm.auth` is `api-key` (default) or `claude-code` (see Q-003).
- Later requirements extend the schema (Graph API version, ingestion options, thresholds) by adding fields; keep
  the schema in one file per document (`app-schema.ts`, `page-schema.ts`) so those edits stay small.

## Doctor decisions (T-009)

- `doctor` runs three checks in order and prints one line per check (`ok`/`FAIL` + detail): config valid,
  database reachable (`select 1` with a 5 s timeout), migrations applied (no pending migration). A failing check
  does not hide the others except that DB-dependent checks are reported `skipped` when the DB is unreachable.
- Exit code 0 only when every check is ok; 1 otherwise. `--config-dir <path>` points at another config directory
  (tests use fixtures); default `config/` under `io.cwd`.
- `DATABASE_URL` comes from `io.env`; a missing value is a failed `database` check naming the variable.

## Already known - do not search again

- There is no existing application code before T-001; `requirements/` 02-07 describe later work - do not build it.
- The queue gives DB tests a URL in `TEST_DATABASE_URL` (one Postgres schema per worker via
  `options=-c search_path=...`). The DB test helper lives in `test/helpers/db.ts` (T-004).
