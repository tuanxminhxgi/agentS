---
id: T-022
title: Add the polite fetcher - robots.txt, one request per host with delay, conditional requests, timeouts, size cap
status: doing
deps: [T-002, T-020]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/ingest/robots.test.ts test/ingest/polite-fetcher.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T11:02:26.206Z
complexity: M
tier: standard
domains: []
touches:
  - src/ingest/fetch/robots.ts
  - src/ingest/fetch/polite-fetcher.ts
  - src/ingest/fetch/decode.ts
  - test/helpers/fixture-fetch.ts
  - test/ingest/robots.test.ts
  - test/ingest/polite-fetcher.test.ts
  - test/fixtures/ingest/robots/**
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-022 · Add the polite fetcher - robots.txt, one request per host with delay, conditional requests, timeouts, size cap

Area: news-ingestion
Depends on: T-002, T-020
File: `src/ingest/fetch/polite-fetcher.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
50 pages read from many Vietnamese news sites every day from one home machine. Every HTTP request must respect
robots.txt, never hit a host with parallel requests, wait between requests, reuse ETag/Last-Modified, and fail
fast and bounded. All other ingestion code fetches through this one `PageFetcher`.

## Orchestration analysis
1. End goal: `createPoliteFetcher(...)` returns a `PageFetcher` (types in `src/ingest/types.ts`) that enforces
   every politeness rule of the context pack, plus a reusable fake `fetch` for all later ingestion tests.
2. Subtasks: (a) `robots.ts` (`RobotsCache`); (b) `decode.ts` (charset detection + decoding, size-capped body read);
   (c) `polite-fetcher.ts` (per-host FIFO queue, delay, redirects, conditional headers, timeouts, back-off);
   (d) `test/helpers/fixture-fetch.ts`; (e) fixtures + tests.
3. Dependencies between subtasks: (d) first (tests of (a)-(c) use it); (a) and (b) independent; (c) uses both.
4. What can run independently or in parallel: runs in parallel with T-021, T-023, T-025, T-026, T-027 (no shared
   files). T-028 and T-029 use the fixture fetch helper.
5. Expertise and tools: WHATWG `fetch` (`redirect: 'manual'`, `AbortSignal.timeout`, streaming `body.getReader()`),
   RFC 9309 robots.txt semantics, `robots-parser`, `TextDecoder`, deterministic async tests with an injected
   `sleep` / `now` (no real timers).
6. Validation: all with the fixture fetch and a fake clock, no network.
   - robots test: `Disallow: /private` for `*` -> `/private/x` blocked (`reason: 'robots'`), `/news/x` allowed; a
     `NewsReader` group overrides `*`; robots 404 -> everything allowed; robots 503 or a network error ->
     `robots-unreachable` for that host only; `Crawl-delay: 10` -> 10000 ms; robots.txt is fetched once per host per
     fetcher instance.
   - fetcher test: two URLs on one host -> the second request starts >= `domainDelayMs` after the first finished,
     never overlapping; two hosts -> both requests start before either finishes; a crawl delay above
     `domainDelayMs` is used; a crawl delay above `maxCrawlDelayMs` -> `crawl-delay-too-long` without a request;
     `User-Agent` equals config; `If-None-Match` / `If-Modified-Since` sent when given and a 304 returns
     `not-modified`; a 200 returns `etag` / `lastModified`; a redirect to a robots-disallowed path -> `blocked`; more
     than `maxRedirects` hops -> `too-many-redirects`; a body above `maxResponseBytes` -> `too-large` (reading
     stops); a hanging response -> `timeout`; `image/jpeg` -> `unsupported-content-type`; 404 -> `error` `http`
     404; 429 with `Retry-After` -> `error`, and the next request to that host returns `host-backoff` without a
     request; a `windows-1258` body (from the header, and from `<meta charset>`) decodes to the right Vietnamese
     text; a thrown `TypeError` from fetch -> `network`, never a thrown error.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/ingest/robots.test.ts test/ingest/polite-fetcher.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/ingest/fetch/robots.ts`:
  `export class RobotsCache { constructor(opts: { agent: string; load: (robotsUrl: string) => Promise<{ status: number; text: string } | { status: 'unreachable' }> }); check(url: string): Promise<{ allowed: true; crawlDelayMs: number | null } | { allowed: false; reason: 'robots' | 'robots-unreachable' }> }`.
  One load per origin (`<scheme>://<host>[:port]/robots.txt`), concurrent checks for one origin share the promise.
  2xx -> parse; 4xx -> allow all; 5xx / `unreachable` -> disallow the origin.
- `src/ingest/fetch/decode.ts`:
  `export async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }>`;
  `export function decodeText(bytes: Uint8Array, contentType: string | null): string` (charset from the header, else
  `<meta charset>` / `http-equiv` in the first 4 KB, else a BOM, else UTF-8; an unknown label falls back to UTF-8).
- `src/ingest/fetch/polite-fetcher.ts`:
  - `export interface PoliteFetcher extends PageFetcher { stats(): { requests: number; byHost: Record<string, number>; blocked: number } }`
  - `export function createPoliteFetcher(opts: { config: IngestConfig; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; logger?: Logger }): PoliteFetcher`
  - Per host: a FIFO queue, at most one request in flight; between the end of one request and the start of the next
    to the same host it waits `max(domainDelayMs, crawlDelayMs)`. The robots.txt request goes through the same queue.
  - Headers: `User-Agent: <config.userAgent>`, `Accept` by `opts.accept` (`html` default:
    `text/html,application/xhtml+xml;q=0.9,*/*;q=0.1`; `xml`: `application/rss+xml,application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.1`),
    `Accept-Language: vi,en;q=0.7`, conditional headers when given. No cookies, no auth headers.
  - `redirect: 'manual'`; follow `Location` up to `maxRedirects`, each hop robots-checked and queued under its host.
  - Accepted content types: `text/html`, `application/xhtml+xml`, `application/xml`, `text/xml`, `application/rss+xml`,
    `application/atom+xml`, `text/plain` (some feeds), or missing.
  - 429 / 503: the host gets `host-backoff` for the rest of this fetcher's life (logged once with the host).
  - Never throws for transport problems; returns a `FetchOutcome`. Logs at `debug` per request (host, status, ms),
    never the response body.
- `test/helpers/fixture-fetch.ts`:
  `export function createFixtureFetch(routes: Record<string, FixtureRoute>, opts?: { root?: string }): typeof fetch & { calls: { url: string; headers: Record<string, string>; startedAt: number }[] }`,
  `FixtureRoute = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array; file?: string; delayMs?: number; hang?: boolean; throws?: Error }`.
  `file` is relative to `opts.root`. An unknown URL returns 404 with an empty body. `delayMs` / `hang` work with the
  injected `sleep` (export `createFakeClock()` -> `{ now(): number; sleep(ms): Promise<void>; advance(ms): Promise<void> }` from the same file).
- Assumption (planner): a robots.txt that answers 5xx or cannot be reached blocks the host for the run. Why: RFC 9309
  says to assume complete disallow on server errors; being blocked costs one day of one source at most.
  Alternatives: treat it as allow-all; retry robots.txt once.
- Assumption (planner): a 429/503 backs the host off for the whole run instead of retrying. Why: politeness first,
  and the next daily run retries anyway. Alternatives: honour `Retry-After` and retry once within the run.

## Work
- [ ] Write `test/helpers/fixture-fetch.ts` (with the fake clock).
- [ ] Write `robots.ts` + `test/ingest/robots.test.ts` + `test/fixtures/ingest/robots/*.txt`.
- [ ] Write `decode.ts` and `polite-fetcher.ts` + `test/ingest/polite-fetcher.test.ts`.
- [ ] Run typecheck, lint and the vitest line from verify.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/ingest/robots.test.ts test/ingest/polite-fetcher.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Use real timers, the network, or a global fetch mock (inject `fetch`, `sleep`, `now`).
- Parse feeds, sitemaps or articles here (T-023, T-025).
- Add a proxy, cookie jar, header rotation or anything that hides the client; never bypass robots.txt.
- Edit `src/ingest/types.ts` or `src/ingest/index.ts`; a missing shared type goes in the Handoff log.

## Handoff log
- planner 2026-12-10: split from requirement 03. Assumptions: robots 5xx/unreachable blocks the host for the run;
  429/503 backs the host off for the run. Owns `test/helpers/fixture-fetch.ts`, which T-028 and T-029 reuse.
  (Ids renumbered by the harness after T-024 was inserted; see "Task id map" in the context pack.)
- developer 2026-12-11: nothing implemented. Stopped under the rule "a denied command -> log it and stop"; this was my
  first listing command, a read-only `ls`. Exact denied command:
  `cd /home/martin/Desktop/project/agentS/.claude/worktrees/T-022 && ls src src/ingest src/core test test/helpers test/ingest test/fixtures test/fixtures/ingest node_modules/robots-parser 2>&1; ls tasks | head -50`
  Left: all of Work; no verify command was run. A rerun can list files with Glob instead of a compound `ls`.
  Also denied, so the final outcome block is unchecked:
  `agentq task outcome check --file /home/martin/Desktop/project/agentS/.claude/worktrees/T-022/logs/T-022-final-message.md`
- developer 2026-12-11 (fix): implemented all Work; typecheck, lint, the 42 tests and `tests affected --run` (no output) exit 0.
  Added `opts.clock` to `createFixtureFetch` (needed for `delayMs`/`startedAt`). Not covered: private/localhost addresses are
  not blocked (not in Contract). Denied, so my untracked draft `logs/T-022-final-message.md` remains (do not commit it):
  `agentq task worktree rm logs/T-022-final-message.md`
- qa 2026-12-11: stopped after a denied command; QA is incomplete (`ok: false`, no bug filed, no test written or run). Exact command:
  `ls -d node_modules ../../../node_modules/robots-parser; agentq task tests affected --run`
  Done: read the diff against the Contract only. Left: all test runs (including `tests affected --run`) and all edge-case tests.
  Unreproduced leads: raw UTF-8 `Location` headers may be mis-encoded with manual redirects; check that `isAllowed` cannot throw (it is outside the `catch` in `robots.ts`).
