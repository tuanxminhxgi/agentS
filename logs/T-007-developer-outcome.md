Fixed QA's bug B-T007-1: a large `max_tokens` is now sent.

```outcome
outcome: done
summary: Fixed B-T007-1 by giving the Anthropic client an explicit 30-minute default timeout. Typecheck, lint, 36 gateway tests and the affected tests pass. The live API was not tried.
```
