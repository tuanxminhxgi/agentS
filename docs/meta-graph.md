# Meta Graph API

How to connect agentS to the Meta Graph API, the four `meta:*` commands, the `meta` config block, and the rules
that the Meta client (`src/meta/`) follows. Requirement: [requirements/02-meta-graph-client.md](../requirements/02-meta-graph-client.md).

The examples use fake ids (`1000000000000001`) and fake tokens. Never paste a real token, app secret, page id or
Business id into this file, a fixture, an issue or a log.

## 1. Owner setup

This part is done once, by the owner, in Meta Business Suite and the Meta developer dashboard. Nothing here can be
automated.

1. **Business Portfolio.** Use a Meta Business Portfolio that owns the test pages.
2. **Test pages.** Add the test page(s) to that portfolio. Start with one test page; use a real page only after the
   test page works.
3. **Meta App.** Create a Meta App of type **Business** and connect it to the portfolio. Keep the app in
   development mode.
4. **System User.** In Business settings, create a System User (role *Admin* or *Employee*). Assign each test page to
   it with **Create content**, **Moderate** and **View insights** (or full control).
5. **Token.** Generate a token for the app, for that System User, with these permissions:
   `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `pages_read_user_content`,
   `pages_manage_engagement`, `read_insights`, `business_management`.
6. **`.env`.** Copy `.env.example` to `.env` and set:
   - `META_SYSTEM_USER_TOKEN` - the System User token from step 5.
   - `META_APP_SECRET` - the app secret from the app's settings.

   These two are read from the environment only. They are never written to YAML, fixtures, logs, events or the
   database.
7. **Page profiles.** For each page, set `facebookPageId` (digits only) in its profile under `config/pages/`. The
   profile key is the file name. `meta:pages` (below) prints the Facebook page id of each page the System User
   manages, so copy it from there.
8. **First check.** Run `npm run cli -- meta:pages`. It must list the test page(s) and map each to its profile key.

**App Review and Business Verification.** Whether Meta requires App Review or Business Verification for your own
pages while the app is in development mode is not known in advance. The first `meta:post-test` answers it. If Meta
refuses the post with a `permission` error, the output includes a hint to check those two statuses. Write the
printed error into `tasks/INBOX.md` and do not retry until the status is resolved.

## 2. Commands

All four commands are run with `npm run cli -- <command> ...`. Each takes these shared options:

- `--config-dir <path>` - the config directory (default `config`).
- `--json` - print JSON instead of the text shown below.

| Command | Options | What it does |
| --- | --- | --- |
| `meta:pages` | `[--no-sync]` | Lists the pages the System User manages and syncs them into the `pages` table. `--no-sync` only lists them and needs no database. |
| `meta:post-test` | `--page <key> --image <path>` and exactly one of `--at <iso-with-offset>` or `--now`; optional `--caption <text>`, `--key <idempotency-key>` | Creates one photo post on one page. `--at` schedules it on Facebook. `--now` publishes at once. |
| `meta:status` | `--post <page-id>_<post-id>` | Reads the post's status and permalink from Meta and updates the local `posts` row when there is one. |
| `meta:insights` | `--post <page-id>_<post-id>` | Prints the post metrics listed in `meta.insights.postMetrics`. |

`--at` takes an ISO time with an explicit offset, for example `2026-01-31T19:00:00+07:00`. A time without an offset
is refused, because it would be read in the wrong time zone. The time must fall inside the schedule window (see
section 3).

**`--now` is for test pages only.** The code does not check the page; the owner must pass only a test page's key.

`--key` sets the idempotency key. The default is built from the page key, the time and a digest of the image, so
running the same command twice does not post twice (see section 4).

### `meta:pages`

```
$ npm run cli -- meta:pages
test-page  1000000000000001  Test Page Name
(no profile)  1000000000000002  Another Page
no access: old-page  1000000000000003
```

- `key  fbPageId  name` - a managed page that matches a profile.
- `(no profile)` - a managed page with no profile file that has its `facebookPageId`.
- `no access: <key>` - a profile whose `facebookPageId` is not managed by the System User.

### `meta:post-test`

```
$ npm run cli -- meta:post-test --page test-page --image ./photo.jpg --at 2026-01-31T19:00:00+07:00
1000000000000001_2000000000000002  scheduled
```

Immediate publishing:

```
$ npm run cli -- meta:post-test --page test-page --image ./photo.jpg --now
1000000000000001_2000000000000003  published
```

The printed `  reused` suffix means the idempotency key was already used and no request was sent to Meta.

### `meta:status`

```
$ npm run cli -- meta:status --post 1000000000000001_2000000000000002
status: published
permalink: https://www.facebook.com/example
```

When the post has no local row, the output adds `local: not updated (no local row for this post)`. Without
`DATABASE_URL` it adds `local: not updated (DATABASE_URL is not set)`.

`status` is one of: `scheduled`, `published`, `failed` (not published and past the grace period), `deleted`.

### `meta:insights`

```
$ npm run cli -- meta:insights --post 1000000000000001_2000000000000002
post_media_view  120
post_clicks  7
post_reactions_by_type_total  like=3 love=1
unsupported: post_clicks
```

A metric listed under `unsupported:` is not available in the API version in use. Replace it in `meta.insights`
in `config/app.yaml`. The other metrics are still printed.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Done. |
| `1` | Runtime failure: a Meta error (printed as `<kind>: <message>`, with a `hint:` line for `auth` and `permission`), a config error, or a database error (only its code is printed). |
| `2` | Bad arguments, for example a missing `--page` or an `--at` without an offset. No request was made. |

## 3. Config: the `meta` block

Set in `config/app.yaml`. Every field has a default, so the block may be left out.

```yaml
meta:
  graphApiVersion: v24.0          # the API version in the request path
  baseUrl: https://graph.facebook.com
  requestTimeoutMs: 30000
  schedule: { minLeadMinutes: 10, maxLeadDays: 30, safetyMarginSeconds: 120 }
  retry: { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 60000 }
  rateLimit: { slowDownAtPercent: 75, stopAtPercent: 95, slowDownMaxDelayMs: 5000, stopWaitMs: 60000, maxWaitMs: 300000 }
  photo: { maxBytes: 4000000 }    # JPEG and PNG only
  status: { publishGraceMinutes: 15 }
  insights:
    postMetrics: [post_media_view, post_clicks, post_reactions_by_type_total]
    pageMetrics: [page_media_view, page_post_engagements, page_follows]
```

| Key | When to change it |
| --- | --- |
| `graphApiVersion` | Only when you deliberately move to a newer API version. Check the Graph API changelog first: metric names and fields change between versions. |
| `schedule.minLeadMinutes`, `maxLeadDays`, `safetyMarginSeconds` | The window for scheduled times, counted from now. Meta's own limits apply; change these only if Meta changes them. |
| `retry` | Number of attempts and backoff for rate-limit and transient errors. |
| `rateLimit` | How early the client slows down and stops when Meta reports usage (percentages). `slowDownAtPercent` must be below `stopAtPercent`. |
| `photo.maxBytes` | The largest image accepted for upload. |
| `status.publishGraceMinutes` | How long after its scheduled time an unpublished post still counts as `scheduled`. |
| `insights.postMetrics`, `pageMetrics` | When `meta:insights` reports `unsupported:` for a metric, or when you want another metric. |

## 4. How it works (for the later requirements)

### Capabilities

`createMetaClient()` in `src/meta/client.ts` returns a `MetaClient`. Each caller takes only the capability it needs:

- `reader` (`MetaReader`) - `getPostStatus`, `refreshPostStatus`, `getPostInsights`, `getPageInsights`,
  `listComments`. Read-only.
- `publisher(store)` (`MetaPublisher`) - `publishPhotoPost`. The only code that creates posts. It needs a `PostStore`,
  which `dbPostStore(db)` provides.
- `moderator` (`MetaModerator`) - `hideComment`, `unhideComment`. It has no way to post, reply, delete or like.

Also `pages` (`list`, `sync`) and `graph` (the raw HTTP client). Code outside `src/meta` imports `src/meta/index.ts`
and should use only the capability it needs. Code in `src/meta` never queries the database directly; it calls
the repository functions in `src/db/repositories/`.

### Scheduled posts

A scheduled post is created on Facebook with `published=false` and `scheduled_publish_time`. **Facebook publishes
it** at that time, so agentS does not need to be running then. `meta:status` (or a later reader) finds out whether
it was published.

### Upload, then feed

Every photo post is two calls:

1. `POST /{page-id}/photos` with the image, `published=false`, and `temporary=true` for a scheduled post. Returns the
   photo id.
2. `POST /{page-id}/feed` with `message`, `attached_media` (the photo id), and either `published=true` (immediate)
   or `published=false` with `scheduled_publish_time` (scheduled). Returns `<page-id>_<post-id>`.

Images are checked before any call: the size against `photo.maxBytes`, and the file signature for JPEG or PNG.
The caption must be 1 to 63,206 characters.

### Idempotency and the `pending` rule

Before any remote call, the publisher claims a row in `posts` with the idempotency key and status `pending`.

- Same key, row has `fb_post_id` - the stored id is returned (`reused`), no call is made.
- Same key, row `pending` - `MetaPublishInProgressError`, no call is made.
- Same key, row `failed` - the row is reset and the post is tried again.

After a failure, the row becomes `failed` when the error certainly created nothing: a local validation error, or a
Meta error of kind `auth`, `permission`, `restricted`, `rate-limit`, `not-found` or `invalid-request`, or any
failure before the `/feed` call. A failure during or after the `/feed` call that is not one of those kinds leaves
the row `pending` and records `meta.post.uncertain`. The outcome is unknown: a person checks Meta before the key
is freed.

### Retry

Only `rate-limit` and `transient` errors are retried. The delay is exponential with full jitter:
`random() * min(maxDelayMs, baseDelayMs * 2^(attempt-1))`, and never less than the wait a rate-limit error carries.

Each request has a retry mode:

- `safe` - every GET, the photo upload, hide and unhide. Repeating these cannot create a second post.
- `rate-limit-only` - the `/feed` create. A transient error after Meta received the request may already have
  created the post, so only a throttled request is repeated.

### Usage-header throttling

The client reads `X-App-Usage`, `X-Business-Use-Case-Usage` and `X-Page-Usage` on every answer. Below
`slowDownAtPercent` there is no wait. Between the two thresholds the next call waits up to `slowDownMaxDelayMs`,
scaled by how close the usage is to `stopAtPercent`. At or above `stopAtPercent` the wait is Meta's
`estimated_time_to_regain_access` (in minutes) when given, otherwise `stopWaitMs`. A wait longer than `maxWaitMs`
is not slept: the call fails with a `rate-limit` error that carries the wait. The usage state is shared by all
pages of the app.

### Error kinds

| Kind | Error class | Retried |
| --- | --- | --- |
| `auth` | `MetaAuthError` | no |
| `restricted` | `MetaRestrictedError` | no |
| `rate-limit` | `MetaRateLimitError` | yes |
| `permission` | `MetaPermissionError` | no |
| `not-found` | `MetaNotFoundError` | no |
| `transient` | `MetaTransientError` | yes |
| `invalid-request` | `MetaInvalidRequestError` | no |
| `schedule-window` | `MetaScheduleWindowError` | no (local check) |
| `publish-in-progress` | `MetaPublishInProgressError` | no (local check) |

Catch `MetaError` and branch on `kind`. Use `isRetryable(error)` to ask whether a retry is allowed.

### Secrets and tokens

- The **system user token** and the **app secret** come from `.env` only.
- **Page access tokens** come from `GET /me/accounts` at runtime and live in memory only. They are never written to
  the database, the config, the logs or the events.
- A token is wrapped in `AccessToken`. Its `toString()`, `toJSON()` and `util.inspect` print
  `[REDACTED token <label>]`. The value is read only by `GraphClient` when it builds a request.
- The token travels in the `Authorization: Bearer` header. `appsecret_proof` (HMAC-SHA256 of the token, keyed with
  the app secret, lowercase hex) goes in the query string.
- The client never follows a `paging.next` URL, because Meta puts a token in it. It pages with `cursors.after`.
- Any token value that appears in an error message is replaced with `[REDACTED]` before the error is thrown.

### Tests

Tests do not call Meta. `GraphClient` takes an injected `fetch`, and `test/helpers/graph-fake.ts` (`graphFake`)
answers from JSON fixtures under `test/fixtures/meta/`. The fixtures are hand-written from the documented response
shapes, with fake ids and tokens. Run them with `npm run test`.

## 5. Checking the setup

Run these in order; each one needs the previous to pass.

1. `npm run cli -- meta:pages` - the token and app secret work, and the test page is visible.
2. `npm run cli -- meta:post-test --page <key> --image <jpeg> --at <time 30+ minutes ahead, with offset>` - prints a
   post id. The post appears in Meta Business Suite's scheduled list and is published at that time.
3. `npm run cli -- meta:status --post <id>` - shows `published` with a permalink, after the scheduled time.
4. A day later, `npm run cli -- meta:insights --post <id>` - prints numbers. Replace any `unsupported:` metric in
   `meta.insights`.
