---
id: B-T028-1
parent: T-028
title: A backfill run overwrites the stored etag of a sitemap source with null
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/ingest/run.qa.test.ts
touches: [src/ingest/run.ts]
rounds: 0
owner: null
updated: null
---

# B-T028-1 · A backfill run overwrites the stored etag of a sitemap source with null

## Summary
`ingestPage` in backfill mode calls `recordFetch` with `etag: null` for a sitemap source, which erases the validators the run mode stored.

## Environment
- Commit: ec3fdef (T-028 changes staged on top)
- Worktree / branch: .claude/worktrees/T-028, agent/T-028
- Commands run: `npx vitest run test/ingest/run.qa.test.ts`
- Relevant environment variables: TEST_DATABASE_URL (test DB)

## Steps to reproduce
1. Page with one `sitemap` source whose sitemap answers 200 with `etag: "sm-v1"`.
2. `ingestPage(deps, page, { mode: 'run' })` - `sources.etag` becomes `"sm-v1"`.
3. `ingestPage(deps, page, { mode: 'backfill', from, to })` on the same page, then read `listSources`.

## Expected
The source's `etag` is still `"sm-v1"`. `collectCandidates` says backfill "must leave the run mode's validators as they are", and T-028's test title says the same.

## Actual
`etag` is `null`. In backfill, `collectSource` (src/ingest/run.ts) sends no `etag`/`lastModified`, so the collector's "kept" validators are null; `ingestPage` then passes them to `recordFetch`, and `recordFetch` writes `etag`/`last_modified` whenever `status === 'ok'`. The next run fetches the whole sitemap again instead of getting a 304. The existing test "leaves the validators of the run mode untouched" does not catch it because that page never had an etag.

## Evidence
```
 FAIL  test/ingest/run.qa.test.ts > ingestPage (qa edge cases) > keeps the etag a run stored when a backfill reads the same sitemap
AssertionError: expected null to be '"sm-v1"' // Object.is equality

- Expected:
"\"sm-v1\""

+ Received:
null

 ❯ test/ingest/run.qa.test.ts:99:33
     98|     const [afterBackfill] = await listSources(db, page.key);
     99|     expect(afterBackfill?.etag).toBe('"sm-v1"');
```

## Suspected code
src/ingest/run.ts: `collectSource` (validators omitted in backfill) and the `recordFetch` call after `collectCandidates`. In backfill, pass the row's stored `etag` / `lastModified` to `recordFetch` (or skip the validators), without sending them in the request.

## Repro test
test/ingest/run.qa.test.ts (do not edit it to make it pass).

## Handoff log
- fixer: root cause - backfill sends no validators, so the collector returns null etag/lastModified, and `recordFetch` writes them on every `ok` status.
- fixer: changed `src/ingest/run.ts` only: the `recordFetch` call takes the collector's validators in run mode and the row's stored `etag`/`lastModified` in backfill (still not sent in the request).
- fixer: `run.qa.test.ts` untouched and green; `run.test.ts`, `triage-pending.test.ts`, `query-boundary.test.ts` (35 tests), typecheck, lint, `agentq task tests affected --run` all pass.
- fixer: no whole-suite line was run; the verifier runs those.
