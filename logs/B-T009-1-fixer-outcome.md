B-T009-1 fixer round: the silent-database hang is fixed in src/cli/commands/doctor.ts (db.destroy() bounded to 2 s, already committed in bcaac70). The repro test passes, and it fails with the bug's assertion when the bound is removed.

```outcome
outcome: done
summary: B-T009-1 fix (db.destroy bounded to 2 s) is in place. Repro test test/cli/doctor.hang.test.ts passes, and fails with the bug's assertion when the bound is removed. Typecheck and lint print no errors, doctor.test.ts 6/6. agentq task tests affected --run printed nothing, left for the verifier.
```
