---
id: T-027
title: Add near-duplicate detection - 64-bit simhash over word shingles and Hamming-distance matching
status: doing
deps: [T-001]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/ingest/dedupe.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-11T01:24:40.212Z
complexity: S
tier: light
domains: []
touches:
  - "src/ingest/dedupe.ts"
  - "test/ingest/dedupe.test.ts"
  - "test/fixtures/ingest/dedupe/**"
  - "test/ingest/zz-measure.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# T-027 · Add near-duplicate detection - 64-bit simhash over word shingles and Hamming-distance matching

Area: news-ingestion
Depends on: T-001
File: `src/ingest/dedupe.ts`
Requirement: `requirements/03-news-ingestion.md`

## Goal
Vietnamese news sites syndicate and republish the same story under different URLs. URL hashing alone misses
these copies, and a page that posts the same story twice looks spammy. A compact text fingerprint, stored per
article, lets ingestion drop near-identical copies within a page.

## Orchestration analysis
1. End goal: pure functions to fingerprint a text and find the closest stored fingerprint within a distance.
2. Subtasks: (a) normalisation + shingling; (b) a stable 64-bit hash and simhash; (c) Hamming distance + match;
   (d) fixtures + tests.
3. Dependencies between subtasks: (a) -> (b) -> (c); (d) last.
4. What can run independently or in parallel: no dependency on any other ingestion task (parameters come in as
   arguments), so it can run as soon as the workspace exists. T-027 calls it.
5. Expertise and tools: simhash (Charikar), FNV-1a 64-bit with `BigInt`, Unicode normalisation of Vietnamese text
   (keep diacritics), vitest.
6. Validation: `story-a.txt` vs the same text with changed case, whitespace and punctuation -> distance 0;
   `story-a-syndicated.txt` (same body, different first line naming another outlet, one changed word) -> distance
   <= 3 (the config default); `story-b.txt` (another story on the same topic) -> distance > 6; a text shorter than one
   shingle still gets a fingerprint; the fingerprint is 16 lower-case hex chars and identical across two calls;
   `findNearDuplicate` returns the closest match within the limit and `null` beyond it, and ignores malformed
   stored fingerprints.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/ingest/dedupe.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/ingest/dedupe.ts`:
  - `export function normalizeForFingerprint(text: string): string` - NFC, lower-case, punctuation and symbols to
    spaces (Unicode classes `\p{P}` / `\p{S}`), whitespace collapsed. Diacritics are kept (`đã` != `da`).
  - `export function simhash64(text: string, opts: { shingleWords: number }): string` - word shingles of
    `shingleWords` words over the normalised text, each hashed with FNV-1a 64-bit, standard simhash bit voting,
    returned as 16-char zero-padded hex.
  - `export function hammingDistance(a: string, b: string): number` (throws `TypeError` unless both are 16 hex chars).
  - `export function findNearDuplicate(fingerprint: string, existing: ReadonlyArray<{ id: string; fingerprint: string }>, maxDistance: number): { id: string; distance: number } | null`.
- Assumption (planner): simhash over word shingles, not MinHash/Jaccard. Why: one 64-bit value fits the existing
  `articles.fingerprint text` column and compares in O(n) over a 30-day window per page (a few thousand rows).
  Alternatives: MinHash signatures (more storage, a second table); exact body hashes only (misses edited copies).

## Work
- [ ] Write `dedupe.ts`.
- [ ] Write the three dedupe fixtures (invented Vietnamese-like text, about 300-500 words each) and `test/ingest/dedupe.test.ts`.
- [ ] Run typecheck, lint and the test. If the syndicated fixture needs a different default distance, do NOT change
      `config/app.yaml`; write the measured distances in the Handoff log.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/ingest/dedupe.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Read config, the DB or the network here (pure functions only).
- Add a dependency for hashing.

## Handoff log
- planner 2026-12-10: split from requirement 03. Assumption: 64-bit simhash in the existing `fingerprint` column.
