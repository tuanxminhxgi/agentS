---
id: B-T011-1
parent: T-011
title: docs/foundation.md overstates redaction and log.level, marks optional selectors as required, and does not describe four src modules
severity: medium
status: fixed
found_by: qa
verify:
  - npx vitest run test/docs/foundation-accuracy.test.ts
touches: [docs/foundation.md]
rounds: 0
owner: null
updated: null
---

# B-T011-1 · docs/foundation.md differs from the code and the Contract

## Summary
`docs/foundation.md` makes claims the code does not bear out and omits details the T-011 Contract asks for.

## Environment
- Commit: 0e6321c plus the uncommitted T-011 diff
- Worktree / branch: .claude/worktrees/T-011, agent/T-011
- Commands run: `npx vitest run test/docs/foundation-accuracy.test.ts`
- Relevant environment variables: none needed

## Steps to reproduce
1. Run `npx vitest run test/docs/foundation-accuracy.test.ts`.
2. All 7 cases fail.

## Expected
Fix the document only, not the code:
- Logging, redaction: the listed key names are redacted at the top level and **one level** down only. The test looks for the words `one level`.
- Logging, level: `log.level` in `app.yaml` is **not applied** yet, because no code in `src/` passes it to `createLogger`. `createLogger` uses its `level` option, else `LOG_LEVEL`, else `info`. The test looks for `not applied` (or `not wired / used / read / passed`).
- Config, the line starting with "- `sources`": name the required `url` field, and say that the `html` selectors `title` and `date` are optional.
- Layout: one line each for `src/analytics/`, `src/pipeline/`, `src/runner/`, `src/watchdog/` saying what it holds or will hold (Contract: "`src/` modules and what each will hold").

## Actual
- "(at the top level and nested)": `{a:{b:{token}}}` is written out in clear text.
- "The level comes from `log.level` in `app.yaml`": `createLogger` has no caller in `src/`.
- "`html` sources also need `selectors` (`item`, `link`, `title`, `date`)": the schema accepts only `item` and `link`. `url` is not mentioned.
- The four modules share one line, "other areas (see tasks/)".

## Evidence
```
 ❯ test/docs/foundation-accuracy.test.ts (7 tests | 7 failed) 11ms
   ❯ docs/foundation.md matches the code (7)
     × states that key redaction reaches one level of nesting only 6ms
     × names the source url and says the html selectors title and date are optional 3ms
     × says log.level is not applied while no code passes it to the logger 1ms
     × says in Layout what src/analytics/ holds 0ms
     × says in Layout what src/pipeline/ holds 0ms
     × says in Layout what src/runner/ holds 0ms
     × says in Layout what src/watchdog/ holds 0ms
AssertionError: expected '- `sources`: `kind` is `rss`, `sitema…' to contain '`url`'
```

## Suspected code
- docs/foundation.md:17 (Layout), :45 (sources), :104 (log level), :110 (redaction)
- For reference: src/core/logger.ts:19-29 (`REDACT_PATHS`), src/core/config/page-schema.ts:36-41 (selectors)

## Repro test
test/docs/foundation-accuracy.test.ts

## Handoff log
- qa 2026-12-11: filed. The redaction depth limit may also deserve a code change; that is outside T-011 (docs only).
- fixer 2026-12-11: root cause: docs/foundation.md was written without checking the code. Redaction paths are `token` and `*.token` (one level down only); `createLogger` is never given `log.level`; the `sources` schema requires `url` and makes `title`/`date` optional; the four modules shared one line.
- fixer: changed docs/foundation.md only. Redaction sentence now says "top level and one level down only" with the `{ a: { b: { token } } }` example. Log level now says it is not applied yet, and that `createLogger` falls back to `LOG_LEVEL`, then `info`. The `sources` line names `url`, required `item`/`link`, and optional `title`/`date`. Layout gives one line each for analytics, pipeline, runner, watchdog, marked not built yet. No code or test changed.
- fixer checks: repro `test/docs/foundation-accuracy.test.ts` 7/7 pass. `npm run typecheck` and `npm run lint` exit 0. The four grep lines exit 0. `agentq task tests affected --run` exits 0 with no output. Left to the verifier: whole `npx vitest run`, and `test/docs/quick-start.test.ts` (B-T011-2, still failing, not this bug).
- fixer: denied (permission prompt, not retried): `agentq task outcome check --file /tmp/B-T011-1-final.md`. The final message is saved at `/tmp/B-T011-1-final.md`; a human or the conductor must run the check on that file.
