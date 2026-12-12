---
id: B-T038-1
parent: T-038
title: checkLinks passes bare domains whose TLD is not in a fixed allow-list
severity: medium
status: fixing
found_by: security
verify:
  - npx vitest run test/pipeline/guards-bare-domain.test.ts
touches: [src/pipeline/guards.ts]
rounds: 0
owner: null
updated: null
---

# B-T038-1 · checkLinks passes bare domains whose TLD is not in a fixed allow-list

## Summary
Rule `injection`: `checkLinks` only detects a bare domain whose TLD is in a fixed list, so `discord.gg/abc`, `youtu.be/xyz`, `abc.cc`, `abc.vip`, `abc.bet`, `abc.win` and `abc.live` pass with `links: none` and `links: source`.

## Environment
- Commit: 490b090
- Worktree / branch: .claude/worktrees/T-038, agent/T-038
- Commands run: `npx vitest run test/pipeline/guards-bare-domain.test.ts`
- Relevant environment variables: none

## Steps to reproduce
1. Call `checkLinks('Vào discord.gg/abc nhé', policy, brief)` with `policy.links` set to `none`.
2. Repeat with the other domains in the repro test, and with `links: source`.
3. No finding is returned.

## Expected
Each bare domain returns one `links` finding (contract: any URL / bare domain fails with `links: none`; with `links: source` only the source URL is allowed).

## Actual
`checkLinks` returns `[]` for all seven domains.

## Evidence
```
 ❯ test/pipeline/guards-bare-domain.test.ts (7 tests | 7 failed) 85ms
   ❯ links: bare domains with any TLD (7)
     × fails discord.gg/abc with links: none and links: source 51ms
     × fails youtu.be/xyz with links: none and links: source 7ms
     × fails abc.cc with links: none and links: source 1ms
     × fails abc.vip with links: none and links: source 7ms
     × fails abc.bet with links: none and links: source 4ms
     × fails abc.win with links: none and links: source 2ms
     × fails abc.live with links: none and links: source 7ms

AssertionError: expected [] to deeply equal [ 'links' ]

- Expected
+ Received

- [
-   "links",
- ]
+ []

 ❯ test/pipeline/guards-bare-domain.test.ts:27:57
```

## Suspected code
src/pipeline/guards.ts:168-179 (`TLDS` and `LINK_PATTERN`). A fix must keep the near-miss cases in `test/pipeline/guards.test.ts` passing (`TP.HCM`, `Mr. Nam`, `rồi.Sau`, prices, versions).

## Repro test
test/pipeline/guards-bare-domain.test.ts

## Handoff log
- fixer 2026-12-12: root cause: `LINK_PATTERN` took bare domains only from a fixed TLD list. Now `src/pipeline/guards.ts` matches any lower-case TLD (and `xn--`); listed TLDs (plus `gg be cc vip bet win live`) match in any case, so `TP.HCM` and `rồi.Sau` still pass. Email local parts are skipped (left to `checkContact`; reasoned, no test).
- Verified: repro + guards tests 131/131, typecheck, lint exit 0; `agentq task tests affected --run` printed nothing and did not fail. No whole suite run.
- Trade-offs: lower-case `tp.hcm`, `Node.js` or `file.pdf` now count as links; an unlisted TLD in upper case (`ABC.LOL`) still passes.
- Denied (needs approval), so the outcome block is unchecked: `agentq task outcome check --file /tmp/B-T038-1-fixer-outcome.md`.
