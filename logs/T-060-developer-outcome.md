I added `runDaily` and `summarizeRun` in `src/runner/daily.ts`, with tests and a three-page fixture config. Type check, lint, the task tests (30 pass) and the affected-tests command all succeed.

Choices the task did not cover:
- If writing a `run.stage` event fails (for example, a page in config that is not yet in the database), it is logged and the run continues. Without a logger this is silent, so the CLI task (T-062) should pass one.
- If a page's pause state cannot be read, its pipeline stage fails and nothing is published for it.
- A stage payload that would exceed 4 KB is stored with empty `counts`.

```outcome
outcome: done
summary: Added runDaily and summarizeRun with tests and fixtures; typecheck, lint, task tests and affected tests pass. A failed stage-event write is only logged, so T-062 should pass a logger.
```
