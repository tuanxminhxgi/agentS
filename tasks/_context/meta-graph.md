# Context pack: meta-graph

Tasks: T-012 (meta config + typed errors), T-013 (Graph HTTP core: client, retry, usage governor, fake fetch),
T-014 (managed pages, page tokens, sync into `pages`), T-015 (photo publish + schedule window + posts repository +
idempotency), T-016 (post status + insights), T-017 (comments: list + hide), T-018 (`createMetaClient` facade + the
four `meta:*` CLI commands), T-019 (docs + full check).
Requirement: `requirements/02-meta-graph-client.md`.

## Project conventions (fixed by requirement 01, do not re-decide)

- Node.js >= 22, npm, ESM, TypeScript strict + `noUncheckedIndexedAccess`, `NodeNext` imports with `.js` suffix,
  no build step (`tsx`). Tests: vitest, `test/**/*.test.ts` mirroring `src/`, fixtures under `test/fixtures/<area>/`.
- `npm run check` = typecheck + lint + test. Lint: `@anthropic-ai/sdk` only under `src/llm/**`, `pg` only under
  `src/db/**` and `test/helpers/**`.
- Query boundary (T-005 guard test `test/db/query-boundary.test.ts`): `.selectFrom(` / `.insertInto(` /
  `.updateTable(` / `.deleteFrom(` / ``sql` `` are allowed only under `src/db/`, `src/analytics/`, `src/watchdog/`.
  **`src/meta/**` never queries the DB directly** - it calls repository functions in `src/db/repositories/`.
- Page isolation: every repository function for a page-owned table takes `pageId: PageId` and filters by it.

## Signatures from requirement 01 the meta tasks rely on

- `src/core/ids.ts`: `type PageId` (branded kebab-case page key = profile file name), `asPageId(s)`, `type RunId`.
- `src/core/secrets.ts`: `readSecret('META_SYSTEM_USER_TOKEN' | 'META_APP_SECRET' | 'DATABASE_URL' | ..., env?)`
  (throws `missing environment variable <NAME>`, never prints the value); `SECRET_ENV_NAMES` already contains both
  Meta variables, so the logger scrubs their values. Page access tokens are NOT env values - see "Secrets" below.
- `src/core/logger.ts`: `type Logger`, `createLogger(opts?)`, `withContext(logger, { pageId, runId, stage })`.
  pino `redact` already censors keys `access_token`, `*.access_token`, `*.token`, `authorization`, `*.secret`.
- `src/core/config/loader.ts`: `loadConfig(dir): Promise<LoadedConfig>`,
  `LoadedConfig = { app: AppConfig; pages: Map<PageId, PageProfile & { key: PageId }> }`, `ConfigError`.
  `PageProfile.facebookPageId: string` (digits) links a profile to a Facebook page.
- `src/core/config/app-schema.ts`: `AppConfigSchema`, `type AppConfig`. T-012 adds the `meta` section (below).
- `src/db/connection.ts`: `type Db`, `createDb(url, opts?)`. `test/helpers/db.ts`: `hasTestDb()`, `withTestDb()`
  (DB test files use `describe.skipIf(!hasTestDb())`).
- `src/db/schema.ts`: `posts` columns: `id bigint identity`, `page_id text not null`, `draft_id bigint null`,
  `idempotency_key text not null unique`, `fb_post_id text null`, `scheduled_at timestamptz null`,
  `status text not null`, `permalink text null`, `created_at`, `updated_at`. `pages`: `id text pk` (page key),
  `fb_page_id text unique null`, `name`, `niche`, `created_at`, `updated_at`. **No migration is needed** for
  requirement 02; do not add one.
- `src/db/repositories/pages.ts`: `upsertPage(db, { id: PageId; fbPageId: string | null; name: string; niche: string })`
  (also creates the `page_state` row), `getPage`, `listPages`.
- `src/db/repositories/events.ts`: `appendEvent(db, { pageId, runId, type, stage, payload })`, `type NewEvent`.
- `src/db/repositories/scope.ts`: `selectForPage(db, table, pageId)` - the base for the new posts repository.
- CLI: `src/cli/commands/index.ts` exports `commands: Record<string, CliCommand>`,
  `CliCommand = { summary; run(args, io): Promise<number> }`, `CliIo = { out; err; env; cwd }`. `doctor` (T-009)
  shows the pattern. Only T-018 edits the registry.

## Decisions for requirement 02 (all tasks)

- **No new npm dependency.** HTTP goes through the global `fetch` (Node >= 22), multipart through the global
  `FormData` + `Blob` (`fs.openAsBlob` or `new Blob([await readFile(p)])`), HMAC through `node:crypto`. Tests do not
  use msw/nock: `GraphClient` takes an injected `fetch`, and `test/helpers/graph-fake.ts` (T-013) replays JSON
  fixtures from `test/fixtures/meta/**`. This keeps `package.json` (lockfile lock, Q-001) out of every task.
- Fixtures are hand-written from the documented response shapes, with fake ids (`1000000000000001`...) and fake
  tokens (`EAAB-FAKE-...`). Never paste a real token, page id or user name into a fixture.
- Capability split (requirement 06 hides spam but must not be able to post): three narrow interfaces -
  `MetaReader` (status, insights, comments read), `MetaPublisher` (publish), `MetaModerator` (hide/unhide comment) -
  each built by its own factory. The facade (T-018) wires them; later code imports only the one it needs.
- Only T-018 writes `src/meta/index.ts` (it re-exports everything). Earlier tasks export from their own files.
- No dev flag: every task merges on its own; no existing code path calls `src/meta` until T-018 registers the
  CLI commands, so unfinished parts are unreachable.

## Secrets

- `META_SYSTEM_USER_TOKEN` and `META_APP_SECRET` from env only (`readSecret`). Never in YAML, fixtures, logs, error
  messages, events or the DB.
- Page access tokens come from `GET /me/accounts` at runtime and live **in memory only** (T-014's
  `PageTokenStore`); they are never written to the DB. They are wrapped in `AccessToken` (T-013), whose
  `toString()`, `toJSON()` and `[Symbol.for('nodejs.util.inspect.custom')]` return `[REDACTED token <label>]`;
  `reveal()` is called only inside `GraphClient` when building the request.
- The token travels in the `Authorization: Bearer <token>` header, never in the URL. `appsecret_proof` (HMAC-SHA256
  of the token, key = app secret, lowercase hex) goes in the query string. `paging.next` URLs from Meta contain the
  token: never follow or log them - page with `cursors.after` instead.
- `GraphClient` replaces every occurrence of the token value in an error message with `[REDACTED]` before throwing.

## `meta` config section (T-012; `config/app.yaml`, all fields have defaults)

```
meta:
  graphApiVersion: v24.0          # /^v\d+\.\d+$/
  baseUrl: https://graph.facebook.com
  requestTimeoutMs: 30000         # 1000..120000
  schedule: { minLeadMinutes: 10, maxLeadDays: 30, safetyMarginSeconds: 120 }
  retry: { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 60000 }
  rateLimit: { slowDownAtPercent: 75, stopAtPercent: 95, slowDownMaxDelayMs: 5000, stopWaitMs: 60000, maxWaitMs: 300000 }
  photo: { maxBytes: 4000000 }    # JPEG and PNG only
  status: { publishGraceMinutes: 15 }
  insights:
    postMetrics: [post_media_view, post_clicks, post_reactions_by_type_total]
    pageMetrics: [page_media_view, page_post_engagements, page_follows]
```
`type MetaConfig = AppConfig['meta']`. zod v4: a nested object default must use `.prefault({})` (`.default({})`
returns the literal `{}` without applying the inner defaults).

## Graph API reference (what the code and fixtures model)

Base: `<baseUrl>/<graphApiVersion><path>`. JSON responses. Errors:
`{ "error": { "message", "type", "code", "error_subcode", "is_transient", "fbtrace_id" } }`.

| Use | Request | Response |
|---|---|---|
| managed pages | `GET /me/accounts?fields=id,name,access_token,tasks&limit=100[&after=<cursor>]` (system user token) | `{ data: [{ id, name, access_token, tasks }], paging?: { cursors: { after }, next? } }` |
| upload photo unpublished | `POST /{page-id}/photos` multipart: `source` (file), `published=false`, `temporary=true` when the post is scheduled | `{ id: "<photo-id>" }` |
| create photo post | `POST /{page-id}/feed` form: `message`, `attached_media=[{"media_fbid":"<photo-id>"}]` (JSON string), scheduled: `published=false` + `scheduled_publish_time=<unix seconds>`; immediate: `published=true` | `{ id: "<page-id>_<post-id>" }` |
| post status | `GET /{post-id}?fields=id,is_published,scheduled_publish_time,created_time,permalink_url` (page token) | same fields; `scheduled_publish_time` is unix seconds |
| post insights | `GET /{post-id}/insights?metric=a,b,c` | `{ data: [{ name, period, values: [{ value }] }] }` - `value` is a number or an object (`post_reactions_by_type_total`: `{ like: 3, love: 1 }`) |
| page insights | `GET /{page-id}/insights?metric=a,b&period=day&since=<unix>&until=<unix>` | `{ data: [{ name, period, values: [{ value, end_time }] }] }` |
| comments | `GET /{post-id}/comments?fields=id,message,created_time,from{id,name},is_hidden,like_count,comment_count&filter=stream&order=reverse_chronological&limit=100[&after=]` | `{ data: [...], paging? }`; `from` may be missing |
| hide / unhide | `POST /{comment-id}` form `is_hidden=true|false` | `{ success: true }` |

Usage headers (JSON strings; values are percentages 0-100):
- `X-App-Usage: {"call_count":12,"total_cputime":3,"total_time":5}`
- `X-Business-Use-Case-Usage: {"<id>":[{"type":"pages","call_count":80,"total_cputime":10,"total_time":12,"estimated_time_to_regain_access":0}]}`
  (`estimated_time_to_regain_access` is in minutes)
- `X-Page-Usage` (same shape as `X-App-Usage`, may appear).

Error mapping (T-012, first match wins):

| Condition | Class | kind | retryable |
|---|---|---|---|
| code 190 (and 102) | `MetaAuthError` | `auth` | no |
| code 368 | `MetaRestrictedError` | `restricted` | no |
| code 4, 17, 32, 613, 80000-80014 | `MetaRateLimitError` | `rate-limit` | yes |
| code 10 or 200-299 | `MetaPermissionError` | `permission` | no |
| code 100 with subcode 33, or code 803 | `MetaNotFoundError` | `not-found` | no |
| HTTP >= 500, or code 1 / 2, or `is_transient: true`, or network/timeout | `MetaTransientError` | `transient` | yes |
| any other error | `MetaInvalidRequestError` | `invalid-request` | no |
| local: schedule time out of window | `MetaScheduleWindowError` | `schedule-window` | no |
| local: same idempotency key still `pending` | `MetaPublishInProgressError` | `publish-in-progress` | no |

## Retry and write safety

- Retry only `rate-limit` and `transient`, exponential backoff with full jitter:
  `delay = random() * min(maxDelayMs, baseDelayMs * 2^(attempt-1))`, at least `retryAfterMs` when the error has one.
  `sleep` and `random` are injectable; tests never really wait.
- Per request a `retry` mode: `'safe'` (rate-limit + transient; every GET, the photo upload, hide/unhide - repeating
  them cannot create a second post) or `'rate-limit-only'` (the `/feed` create: a 5xx after Meta received it may
  already have created the post, so only a rejected-by-throttle call is repeated).
- Posts idempotency (T-015): the key is claimed in `posts` (status `pending`) **before** any remote call.
  Same key again: row has `fb_post_id` -> return it, no remote call; row `pending` -> `MetaPublishInProgressError`,
  no remote call; row `failed` -> retried. A failure that certainly created nothing (local validation, auth,
  permission, restricted, invalid request, rate limit, or any error before the `/feed` call) marks the row `failed`;
  a transient error during the `/feed` call leaves it `pending` (outcome unknown, a human or a later reconciler decides).
- Post status values in `posts.status`: `pending | scheduled | published | failed | deleted`.

## Already known - do not search again

- No `src/meta` code exists before T-012 except T-001's placeholder `src/meta/index.ts` (`export {};`).
- `server/src/dev-flags.mjs` (mentioned in the planner template) does not exist in this project and is not needed.
- Requirement 05 stores insights into `post_metrics`, requirement 06 classifies comments and decides what to hide,
  requirement 04 decides captions and schedule slots. Requirement 02 only provides the client calls.
