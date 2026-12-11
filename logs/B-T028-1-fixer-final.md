Backfill no longer overwrites the stored etag/last-modified of a source: ingestPage passes the row's stored validators to recordFetch in backfill mode.

```outcome
outcome: done
summary: In src/ingest/run.ts the recordFetch call keeps the row's stored etag and lastModified in backfill mode. The repro test passes, as do run, triage-pending and query-boundary tests, typecheck, lint and agentq tests affected.
```
