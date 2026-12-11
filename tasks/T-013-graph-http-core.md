---
id: T-013
title: Add the Graph API HTTP core - typed client, appsecret_proof, retry with backoff, usage-header throttling, fixture fake fetch
status: doing
deps: [T-002, T-012]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/meta/http.test.ts test/meta/retry.test.ts test/meta/usage.test.ts test/meta/token.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w1
updated: 2026-12-11T10:57:34.860Z
complexity: M
tier: standard
prefer-agent: null
domains: []
risk: medium
touches:
  - src/meta/token.ts
  - src/meta/http.ts
  - src/meta/retry.ts
  - src/meta/usage.ts
  - test/helpers/graph-fake.ts
  - test/meta/http.test.ts
  - test/meta/retry.test.ts
  - test/meta/usage.test.ts
  - test/meta/token.test.ts
  - test/fixtures/meta/http/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: meta-graph
workflow: null
---

# T-013 · Add the Graph API HTTP core - typed client, appsecret_proof, retry with backoff, usage-header throttling, fixture fake fetch

Area: meta-graph
Depends on: T-002, T-012
File: `src/meta/http.ts`
Requirement: `requirements/02-meta-graph-client.md`

## Goal
50 pages share one app's rate limits, and a leaked token gives full control of every page. One HTTP layer must
add authentication safely, map every error, retry only what is safe to retry, and slow down before Meta throttles
us. Every Graph call in T-014..T-017 goes through it, and their tests use its fixture fake instead of the network.

## Orchestration analysis
1. End goal: `GraphClient.request()` sends a versioned Graph request with the bearer token and `appsecret_proof`,
   returns parsed JSON, throws typed `MetaError`s, retries rate-limit/transient errors with jittered backoff
   (respecting the per-request retry mode), and waits when the usage headers approach the limit.
2. Subtasks: (a) `token.ts` (`AccessToken`, `PageTokenProvider`, `appSecretProof`); (b) `retry.ts`; (c) `usage.ts`
   (header parsing + `UsageGovernor`); (d) `http.ts` (`GraphClient`, paging helper); (e) `test/helpers/graph-fake.ts`;
   (f) tests.
3. Dependencies between subtasks: (a), (b), (c) are independent; (d) needs all three; (e) before the http test.
4. What can run independently or in parallel: after this task, T-014, T-015 and T-017 can run in parallel: they
   depend on `PageTokenProvider` (an interface defined here), not on each other.
5. Expertise and tools: `fetch`/`Headers`/`FormData`/`AbortSignal.timeout`, `node:crypto` HMAC, backoff with full
   jitter, Meta usage headers (context pack), vitest with injected `sleep`/`random`/`now` (no fake timers needed).
6. Validation: four unit tests on the fixture fake fetch, with injected `sleep`/`random`; no network, no DB.
   - token test: `appSecretProof('tok','secret')` equals the HMAC-SHA256 hex computed in the test;
     `String(t)`, `JSON.stringify({t})` and `util.inspect(t)` never contain the value.
   - retry test: `backoffDelay` bounds for attempts 1..5 with `random` = 0, 0.5, 1; `withRetry` stops after
     `maxAttempts`; uses `retryAfterMs` when larger; does not retry a non-retryable error.
   - usage test: parses each header fixture; malformed JSON gives `null` fields and no throw; the governor waits 0
     below `slowDownAtPercent`, a proportional delay up to `slowDownMaxDelayMs` between the thresholds, `stopWaitMs`
     (or `estimated_time_to_regain_access`) at/above `stopAtPercent`, and throws `MetaRateLimitError` without a call
     when the needed wait exceeds `maxWaitMs`.
   - http test (fake fetch): URL is `<baseUrl>/v24.0/<path>` with `appsecret_proof` and no `access_token` in it;
     `Authorization: Bearer` header is set; a 613 then 200 on a GET makes 2 calls and returns the body; 500, 500, 200
     makes 3 calls; a 190 makes 1 call and throws `MetaAuthError`; a POST with `retry: 'rate-limit-only'` gets 500
     once and throws `MetaTransientError` after 1 call, but a 613 is retried; `retry: 'none'` never retries; a fetch
     rejection becomes `MetaTransientError`; an error message that echoes the token comes out `[REDACTED]`;
     `getPaged` follows `cursors.after` over 3 pages, stops at `maxItems`, and never requests a `paging.next` URL;
     a logged request line (captured logger) contains method, path, status and no token or query string.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/meta/http.test.ts test/meta/retry.test.ts test/meta/usage.test.ts test/meta/token.test.ts`;
   `agentq task tests affected --run`.

## Contract
- `src/meta/token.ts`:
  - `export class AccessToken { constructor(value: string, label: string); reveal(): string; readonly label: string }`
    - `toString()`, `toJSON()` and `[Symbol.for('nodejs.util.inspect.custom')]` return `[REDACTED token <label>]`.
    Empty `value` throws `TypeError('empty access token: <label>')`.
  - `export interface PageTokenProvider { tokenFor(fbPageId: string): Promise<AccessToken> }`
  - `export function appSecretProof(token: AccessToken, appSecret: string): string` (HMAC-SHA256 hex).
- `src/meta/retry.ts`:
  - `export interface RetryPolicy { maxAttempts: number; baseDelayMs: number; maxDelayMs: number }` (= `MetaConfig['retry']`)
  - `export function backoffDelay(attempt: number, policy: RetryPolicy, random?: () => number): number` (full jitter, see context pack)
  - `export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: { policy: RetryPolicy; retryOn: (e: unknown) => boolean; sleep?: (ms: number) => Promise<void>; random?: () => number; onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void }): Promise<T>`
- `src/meta/usage.ts`:
  - `export interface UsageSnapshot { appPercent: number | null; businessPercent: number | null; pagePercent: number | null; regainAccessMinutes: number | null; maxPercent: number }`
    (`maxPercent` = the largest of all `call_count`/`total_cputime`/`total_time` values seen, 0 if none).
  - `export function parseUsageHeaders(headers: Headers): UsageSnapshot | null` (null when no usage header).
  - `export class UsageGovernor { constructor(cfg: MetaConfig['rateLimit'], deps?: { sleep?: (ms: number) => Promise<void> }); observe(s: UsageSnapshot | null): void; waitBeforeRequest(): Promise<number> /* ms waited */ }`
- `src/meta/http.ts`:
  - `export type RetryMode = 'safe' | 'rate-limit-only' | 'none'`
  - `export interface GraphRequest { method: 'GET' | 'POST' | 'DELETE'; path: string /* starts with '/', no version */; token: AccessToken; query?: Record<string, string | number | boolean>; form?: Record<string, string> | FormData; retry?: RetryMode /* default: GET 'safe', POST/DELETE 'rate-limit-only' */ }`
  - `export interface GraphClientOptions { config: MetaConfig; appSecret: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; random?: () => number; logger?: Logger }`
  - `export class GraphClient { constructor(opts: GraphClientOptions); request<T>(req: GraphRequest): Promise<T>; getPaged<T>(req: Omit<GraphRequest, 'method' | 'form'> & { maxItems?: number /* default 1000 */ }): Promise<T[]>; readonly usage: UsageGovernor }`
  - Every call: `governor.waitBeforeRequest()`, then `fetch` with `AbortSignal.timeout(config.requestTimeoutMs)`;
    non-2xx or `{ error }` body -> `mapGraphError`; the token value is scrubbed from every thrown message;
    `logger?.debug({ msg: 'meta.request', method, path, status, ms, attempt, usagePercent })`.
- `test/helpers/graph-fake.ts`:
  - `export interface FakeRoute { method: string; path: string | RegExp /* matched against the pathname after the version */; status?: number; body?: unknown; fixture?: string /* path under test/fixtures/meta */; headers?: Record<string, string>; times?: number /* default 1 */ }`
  - `export function graphFake(routes: FakeRoute[]): { fetch: typeof fetch; calls: { method: string; path: string; query: URLSearchParams; headers: Headers; form: FormData | URLSearchParams | null }[]; assertAllUsed(): void }`
    - routes are consumed in order per method+path; an unmatched request throws `Error('graphFake: no route for <METHOD> <path>')`.
  - `export function loadMetaFixture<T = unknown>(relPath: string): T`
  - `export const FAKE_SYSTEM_TOKEN`, `FAKE_APP_SECRET` (obviously fake strings, length >= 8).
- Assumption (planner): `fetch` injection plus a fixture-replay fake instead of msw/nock. Why: the requirement says
  "e.g."; this needs no new dependency (Q-001 blocks installs, and `package.json` is under the lockfile lock) and
  still serves recorded responses with no network. Alternatives: msw (`setupServer`), nock (does not intercept
  Node's undici `fetch` without extra setup).
- Assumption (planner): `POST /feed` retries only on rate limits (`rate-limit-only`). Why: after a 5xx, Meta may
  already have created the post; retrying could publish twice, which the requirement's idempotency rule forbids.
  The requirement's "retry on 613/5xx" is met for every safe call. Alternatives: retry every POST on 5xx.
- Assumption (planner): token in the `Authorization` header, never in the URL. Why: URLs end up in logs, proxies and
  error messages. Alternatives: `access_token` query parameter (Meta's examples).

## Work
- [ ] Write `token.ts`, `retry.ts`, `usage.ts`, then `http.ts`.
- [ ] Write `test/helpers/graph-fake.ts` and fixtures under `test/fixtures/meta/http/` (usage headers, paged
      responses, error bodies that echo the token).
- [ ] Write the four tests per the analysis (inject `sleep: async () => {}` or a recorder, `random: () => 0.5`).
- [ ] Run `npm run typecheck`, `npm run lint` and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/meta/http.test.ts test/meta/retry.test.ts test/meta/usage.test.ts test/meta/token.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Call real endpoints, read `META_*` env variables (callers pass tokens), or touch the DB.
- Follow `paging.next` URLs or put a token in a URL, a log line or an error message.
- Edit `src/meta/errors.ts` (T-012) or `src/meta/index.ts` (T-018); a missing error case goes in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 02 as the HTTP core. `PageTokenProvider` is defined here so T-014,
  T-015 and T-017 can run in parallel with fake providers. Assumptions: injected fetch instead of msw/nock; `/feed`
  retries rate limits only; bearer header instead of `access_token` in the URL.
- developer 2026-12-11: added `token.ts`, `retry.ts`, `usage.ts`, `http.ts`, the fake fetch, fixtures and 4 test files; typecheck, lint and the 50 tests pass; `agentq task tests affected --run` printed nothing.
  Decided: the governor keeps a deadline (extra optional `now` dep), so a long block expires by itself; a block over `maxWaitMs` is not retried; an unreadable 2xx body or a list without `data` is transient; a `path` with `?`/`#` throws `TypeError`.
  For T-014..T-017: through `GraphClient` an unmatched `graphFake` route shows as `MetaTransientError` (check `calls`); the governor is per client, so one page's throttle delays all pages that share it. Left: verifier to run `verify:`.
  Denied, so the outcome block is unchecked: `agentq task outcome check --file logs/T-013-outcome.md`.
- qa 2026-12-11: added `test/meta/http-edges.test.ts` (14 tests); 64 tests, lint and typecheck pass; no bugs, report in `reports/T-013.qa.json`. `tests affected --run` printed nothing.
  Not a Contract breach, from reading the code (not tested): the governor keeps only the latest readable snapshot, so a low-usage response (another page, or one already in flight) can lift a longer block; check when callers run pages concurrently.
  Left: the verifier runs `verify:`.
