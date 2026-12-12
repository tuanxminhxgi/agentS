---
id: B-T019-1
parent: T-019
title: The meta:insights example in docs/meta-graph.md shows post_clicks both as a value and as unsupported
severity: low
status: fixing
found_by: qa
verify:
  - npx vitest run test/docs/meta-graph-insights-example.test.ts
touches:
  - docs/meta-graph.md
rounds: 0
owner: null
updated: null
---

# B-T019-1 · The meta:insights example in docs/meta-graph.md shows post_clicks both as a value and as unsupported

## Summary
The example output of `meta:insights` prints `post_clicks  7` and then `unsupported: post_clicks`, which the command can never do.

## Environment
- Commit: 76ebc1d (worktree changes staged on top)
- Worktree / branch: .claude/worktrees/T-019, agent/T-019
- Commands run: `npx vitest run test/docs/meta-graph-insights-example.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Open `docs/meta-graph.md`, section `### meta:insights`.
2. Read the example block: it has the line `post_clicks  7` and the line `unsupported: post_clicks`.
3. Read `src/meta/insights.ts` (`fetchMetrics`, `getPostInsights`) and `src/cli/commands/meta.ts` lines 294-297: a metric Meta rejects goes only into `unsupported` and has no value row.

## Expected
The example shows either a metric with a value or a metric under `unsupported:`, never the same name in both. For example `post_clicks` is the one under `unsupported:` and has no value line.

## Actual
```
post_media_view  120
post_clicks  7
post_reactions_by_type_total  like=3 love=1
unsupported: post_clicks
```

## Evidence
```
FAIL  test/docs/meta-graph-insights-example.test.ts > docs/meta-graph.md meta:insights example > does not list a metric both as a value and as unsupported
AssertionError: expected [ 'post_clicks' ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "post_clicks",
+ ]
```

## Suspected code
`docs/meta-graph.md`, the `### meta:insights` example block. Docs only; no code change. Remove the `post_clicks  7` line (or change the unsupported name to a metric that is not printed).

## Repro test
`test/docs/meta-graph-insights-example.test.ts`

## Handoff log
- fixer: root cause: the `meta:insights` example in docs/meta-graph.md printed `post_clicks` as a value line and also as `unsupported:`. The code (`fetchMetrics` in `src/meta/insights.ts`, lines 54-63) puts a rejected metric only into `unsupported`, so the example could never print both.
- fixer: changed `docs/meta-graph.md` only: removed the `post_clicks  7` line from the `meta:insights` example. `unsupported: post_clicks` stays, as the Expected section asks. No code and no test edits.
- fixer: the repro test failed before the change (1 failed, 1 passed) and passes after it (2 passed). `npm run typecheck`, `npm run lint`, the four `grep -q` lines on docs/meta-graph.md, the README grep and `agentq task tests affected --run` (no output) all pass.
- fixer: left to the verifier: whole-suite `npx vitest run` (the role forbids running it here). The `verify:` line `npx vitest run test/docs/meta-graph-insights-example.test.ts` is the repro test and is green.
- fixer: denied by the allow-list, not run: `agentq task outcome check --file /tmp/B-T019-1-outcome.md`. The outcome block was not validated by that command; the conductor or verifier should run it.
