I did not implement T-022. My first listing command (a read-only `ls`) was denied, and the task rules say to log a denied command and stop without working around it. The exact command is in the task file's `## Handoff log`. No code or tests were written and no verify command was run.

```outcome
outcome: failed
summary: Nothing implemented: a read-only compound `ls` command was denied and the rules require stopping. The exact command is in the Handoff log. A rerun can list files with Glob instead.
```
