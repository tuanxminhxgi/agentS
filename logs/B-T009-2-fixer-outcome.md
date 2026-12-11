B-T009-2 fixer round: `describeTarget` in src/cli/commands/doctor.ts now rejects URLs whose password would be split into the host, port or database name (raw `/`, `?` or `#` before the last `@`, or `/` or `@` in the database name). The repro test passes. Typecheck and lint are clean, doctor.test and doctor.edge pass, and agentq task tests affected --run printed nothing.

```outcome
outcome: done
summary: B-T009-2 fixed. describeTarget rejects URLs where an unencoded / ? or # splits the password into host, port or database, so the password is never printed. Repro doctor.password passes; doctor.test and doctor.edge pass; typecheck and lint exit 0; tests affected --run printed nothing. Change is uncommitted; verifier re-runs the parent verify lines.
```
