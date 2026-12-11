Fixed both QA bugs in `src/cli/commands/doctor.ts`. B-T009-2: a database name holding `/` or `@` now counts as an invalid URL, so the password is never printed. B-T009-1: the connection close is capped at 2 s, so a silent DB server no longer hangs `doctor`. The repro tests were left unedited and now pass; the doctor suite passes 13/13 with the DB-backed cases run, and typecheck and lint exit 0. `agentq task tests affected --run` printed nothing again, so the verifier should re-run it.

```outcome
outcome: done
summary: Fixed B-T009-2 (password no longer echoed for URLs with an unencoded / or @) and B-T009-1 (db.destroy is bounded to 2 s so a silent DB server cannot hang doctor). Repro tests pass; doctor suite 13/13 including DB-backed cases; typecheck and lint exit 0. tests affected --run printed nothing, left for the verifier.
```
