Added `ingestPage`, `triagePending`, the public `src/ingest/index.ts`, the fixture site and tests for T-028.

```outcome
outcome: done
summary: Implemented ingestPage, triagePending and index.ts, plus fixture site and 24 passing DB tests for run, backfill, isolation and triage. typecheck and lint pass. query-boundary.test.ts fails on src/cli/commands/doctor.ts (T-009, a sql select 1 outside src/db), not on src/ingest; I left it as out of scope.
```
