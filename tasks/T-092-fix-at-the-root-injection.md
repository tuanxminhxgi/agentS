---
id: T-092
title: "Fix at the root: injection"
status: draft
deps: [T-038]
gate: none
verify: []
manual: []
owner: null
updated: 2026-12-12T06:21:53.635Z
complexity: M
touches:
  - src/pipeline/guards.ts
followup-of: [T-038]
pattern: auto
context: null
---

# T-092 · Fix at the root: injection

File: `src/pipeline/guards.ts`

## Goal
Reviewer `security` reported this 5 times (highest severity medium; 5 pre-existing) in T-038. Findings do not block merging (A-021); this task is where they get fixed.

Fix rules for the planner and the developer:
- Fix the **whole class** of the problem, not only the lines below: search for the same pattern elsewhere.
- Add a check that fails if it comes back (a test, or a rule in an existing CI script), and put it in `verify:`.
- A finding that is wrong: record it as `false-positive` in `reports/resolutions.json` instead of changing code.

## Evidence (verbatim)
- **T-038** · medium · pre-existing · `src/pipeline/guards.ts:186` · injection — The lookbehind `'(?<![\\p{L}\\p{N}@._-])(?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?\\.)+'` rejects a bare domain that directly follows `.`, `_`, `-` or `@`. With `links: none`, `Xem tại...abc.vn`, `-abc.vn` (bullet without a space) and `Theo dõi @abc.vn` produce no links finding: the domain cannot start after those characters, and starting at `tại` fails because `..` is not a label. EMAIL_PATTERN needs a local part, so `@abc.vn` passes the contact rule too. Traced by hand, not run. The contract requires any URL or bare domain to fail.
- **T-038** · medium · pre-existing · `src/pipeline/guards.ts:236` · injection — Already reproduced as B-T038-3 and, by reading, still unfixed. `const NUMBER_RUN = /[+(]?\d(?:[\d ().-]*\d)?\)?/gu;` and the phone shapes (`[ .-]?`) accept only the ASCII space, dot and hyphen. A number separated by U+00A0, U+202F or U+2013 is split into short runs and none has a phone shape, so checkContact returns no finding. test/pipeline/guards-phone-separators.test.ts expects ['contact'].
- **T-038** · low · pre-existing · `src/pipeline/guards.ts:239` · injection — `const MOBILE_OR_LANDLINE = /^\(?0\d{1,3}\)?(?:[ .-]?\d{2,4}){2,3}$/u;` allows at most three groups after the prefix. `09 12 34 56 78` or `09.12.34.56.78` needs four, and every shorter window has fewer than 10 digits, so checkContact returns no finding. Traced by hand, not run.
- **T-038** · medium · pre-existing · `src/pipeline/guards.ts:291` · injection — Already reproduced as B-T038-2 and, by reading, still unfixed. `if (numbers[(match.index ?? 0) + match[0].length] === '%') continue;` skips the whole digit run, not only the percentage. NUMBER_RUN includes spaces, `-` and `()`, so in `Liên hệ 0912 345 678 - 50% hôm nay` or `Liên hệ 0912345678 (50%) hôm nay` the phone number is in the skipped run and checkContact returns no finding. test/pipeline/guards-phone-percent.test.ts expects ['contact'].
- **T-038** · low · pre-existing · `src/pipeline/guards.ts:526` · injection — `const present = squashSpaces(caption.normalize('NFC')).includes(squashSpaces(image.aiLabel.normalize('NFC')));` accepts the label text anywhere, including mid-sentence or negated by the words before it. An AI image can then pass without a label line. The contract says `aiGenerated` and the label line missing must fail, and checkSourceCredit does match a whole line.

## Orchestration analysis
1. End goal:
2. Subtasks:
3. Dependencies between subtasks:
4. Independent / parallel:
5. Expertise / tools:
6. Validation:
7. Done condition (same commands as verify):

## Handoff log
- Created by the conductor (A-095 follow-ups) from T-038. Planner: fill in the analysis and `verify:`.
