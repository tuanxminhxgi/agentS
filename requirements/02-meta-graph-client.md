---
title: Meta Graph API client - list pages, schedule photo posts, read insights and comments
priority: high
prefer-agent: null
draft: false
planned: true
tasks: [T-012, T-013, T-014, T-015, T-016, T-017, T-018, T-019]
---

# Meta Graph API client - list pages, schedule photo posts, read insights and comments

## Goal
Publish to the owner's own pages through the **official Graph API** with a Business Portfolio **System User**
token, using Facebook's own scheduled posts so the local machine does not need to be online at posting time.
This is "phase 0": it proves the Meta setup works before any content logic is built. Depends on requirement
`01-project-foundation`.

## Scope
- In (`src/meta/`):
  - Typed client with the Graph API version taken from config.
  - List the pages the token can manage and obtain each page's access token; sync them into `pages`.
  - Upload a photo unpublished and create a **scheduled** photo post with caption
    (`published=false` + `scheduled_publish_time`); also an immediate-publish path for tests on a test page.
  - Read a post's status (scheduled / published / failed) and permalink.
  - Read post insights (metric names configurable - they change between API versions) and page-level insights.
  - Read a post's comments; hide a comment.
  - Error mapping to typed errors: invalid/expired token (190), permission (10/200-range), rate limits
    (4/17/32/613), transient 5xx; retry with exponential backoff + jitter only for transient/rate-limit errors;
    read the `X-Business-Use-Case-Usage` / `X-App-Usage` headers and slow down before hitting the limit.
  - Idempotency: every outgoing post has a local idempotency key stored in `posts`; publishing the same key twice
    makes one remote call.
  - CLI: `meta:pages`, `meta:post-test --page <key> --image <path> --at <iso>`, `meta:status --post <id>`,
    `meta:insights --post <id>`.
- Out: Messenger/inbox, ads, webhooks (comments are polled), any Reels/video.

## Constraints
- Official Graph API only. No UI automation of the Facebook app or website, no emulating human behaviour.
- Tokens only from env (`META_SYSTEM_USER_TOKEN`, `META_APP_SECRET` for `appsecret_proof`); never logged.
- Validate the scheduled time window Facebook accepts before calling (exact bounds: check current docs, keep
  them in config).
- Tests use recorded HTTP fixtures (e.g. `msw`/`nock`); no network in CI.

## Acceptance criteria
- `npm run check` exits 0.
- Unit tests with mocked HTTP for: page listing, photo upload + scheduled post, status, insights, comments,
  hide comment, each error mapping, retry on 613/5xx and no retry on 190, idempotent double publish.
- Manual (owner, on a test page): `meta:pages` lists the owner's test pages; `meta:post-test` creates a post that
  appears in Meta Business Suite's scheduled list and publishes at the given time; `meta:insights` returns numbers
  for it a day later.

## Open questions
- Owner's manual setup (cannot be done by agents): create the Business Portfolio, add test pages, create the
  Meta App (Business type), create a System User with page permissions and generate its token.
- Is Business Verification or App Review needed for this setup (own pages, app in development mode)? To be
  confirmed by the owner's first `meta:post-test` run; if posting is refused, the error goes to the INBOX.
