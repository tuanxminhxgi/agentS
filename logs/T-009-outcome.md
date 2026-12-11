T-009 implemented: `doctor` runs config, database and migrations checks, registered in the command registry, with tests.

```outcome
outcome: done
summary: Added `doctor` (src/cli/commands/doctor.ts) and registered it. Typecheck and lint pass, and test/cli/doctor.test.ts passes 6/6 including the two DB-backed cases against TEST_DATABASE_URL. The no-flag `agentq task tests affected` was denied, so the verifier should re-run the affected-tests line.
```
