Moved the `select 1` ping out of doctor.ts into `pingDb` in src/db/connection.ts.

```outcome
outcome: done
summary: Added pingDb(db) in src/db/connection.ts and doctor.ts now calls it, so no sql tag remains outside src/db. query-boundary test, test/cli, typecheck, lint, the parent's vitest line and agentq tests affected all pass.
```
