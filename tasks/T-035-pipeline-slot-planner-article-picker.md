---
id: T-035
title: Add the slot planner and article picker - jittered deterministic slots per page with no shared minute, and a timely/evergreen article mix per the playbook
status: doing
deps: [T-033]
gate: none
verify:
  - npm run typecheck
  - npm run lint
  - npx vitest run test/pipeline/slots.test.ts test/pipeline/pick.test.ts
  - agentq task tests affected --run
manual: []
owner: worker:w2
updated: 2026-12-12T06:16:08.100Z
complexity: M
tier: standard
domains: []
touches:
  - "src/pipeline/slots.ts"
  - "src/pipeline/pick.ts"
  - "src/pipeline/playbook.ts"
  - "test/pipeline/slots.test.ts"
  - "test/pipeline/pick.test.ts"
  - "test/pipeline/slots-adjacent-windows.qa.test.ts"
  - "test/pipeline/slots-bad-month.qa.test.ts"
  - "test/pipeline/slots-dst.qa.test.ts"
  - "test/pipeline/slots-invariants.qa.test.ts"
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: content-pipeline
workflow: null
---

# T-035 · Add the slot planner and article picker - jittered deterministic slots per page with no shared minute, and a timely/evergreen article mix per the playbook

Area: content-pipeline
Depends on: T-033
File: `src/pipeline/slots.ts`
Requirement: `requirements/04-content-pipeline.md`

## Goal
Each page posts inside its own posting windows at slightly random times, no two pages ever post on the same
minute, and a re-run of the day computes the same slots. Each slot gets the best unused article for the page with
the timely/evergreen mix its playbook asks for, never a sensitive or undated one.

## Orchestration analysis
1. End goal: `planDaySlots` (pure, deterministic) and `pickArticles` (pure) plus `profilePlaybook`.
2. Subtasks: (a) seeded RNG + slot placement per page; (b) cross-page minute collision resolution; (c) playbook from
   profile; (d) picker; (e) tests.
3. Dependencies between subtasks: (a) before (b); (c) before (d); tests last.
4. What can run independently or in parallel: pure code, no DB, no LLM - parallel with T-034, T-036..T-040.
5. Expertise and tools: time zones with `Intl.DateTimeFormat` (no new dependency; `Asia/Ho_Chi_Minh` has no DST
   but the code must not assume a fixed offset), seeded PRNG (e.g. mulberry32 over an FNV-1a hash), vitest.
6. Validation:
   - slots: two windows, `postsPerDay: 3` -> 3 slots inside the windows, sorted, keys `YYYY-MM-DD#1..3`, gaps >=
     `minGapMinutes`; the same inputs twice -> identical output; another date -> different minutes; `postsPerDay: 0`
     -> none; slots before `now + meta.schedule.minLeadMinutes` are left out but keep their key numbers (the others
     do not shift); 50 fixture pages with the same window and 2 posts each -> 100 distinct minutes; adding page 51
     changes nobody else's slots unless a collision forces a shift; a window too small for the gap -> fewer slots,
     never a slot outside a window; slot times are whole minutes.
   - picker: timelyShare 0.6 and 3 slots with enough of both kinds -> 2 timely + 1 evergreen (rounding documented);
     not enough timely -> filled with evergreen and vice versa; an article with a flag not in `sensitivityAllowed` is
     never picked, an allowed flag is; one article never fills two slots; ties broken by relevance then recency, so the
     result is deterministic; each pick carries `mustStateDate`/`publishedYear` from `datingAfterDays` relative to the
     slot; no candidates -> `null` for the slot.
   - experiment arms: with one experiment `{ name: 'hook', arms: ['a','b'] }` the arm alternates deterministically by
     slot key; no experiments -> `null`.
7. Done condition (same as the verify commands): `npm run typecheck`; `npm run lint`;
   `npx vitest run test/pipeline/slots.test.ts test/pipeline/pick.test.ts`; `agentq task tests affected --run`.

## Contract
- `src/pipeline/slots.ts`:
  - `export function planDaySlots(profiles: ReadonlyArray<PageProfile & { key: PageId }>, date: string /* YYYY-MM-DD local */, opts: { timezone: string; minGapMinutes: number; now: Date; minLeadMinutes: number }): Map<PageId, Slot[]>`
  - Placement: slots are spread over the windows in proportion to window length; within a window each slot gets a
    seeded random minute (seed = `${date}:${pageKey}:${n}`) respecting `minGapMinutes`. Collisions across pages are
    resolved in page-key order by moving the later page's slot +1, -1, +2, -2 ... minutes, staying inside its window
    and gap. Past/too-soon slots are filtered after placement, so placement never depends on `now`.
  - `export function localDate(at: Date, timezone: string): string` and `export function zonedMinuteToUtc(date: string, minuteOfDay: number, timezone: string): Date`.
- `src/pipeline/playbook.ts`:
  - `export function profilePlaybook(profile): Playbook` - `version: null`, `timelyShare`, `formats`, `hookStyles`
    from `profile.content`, `imageTemplates` = the profile's ids that are in `IMAGE_TEMPLATES`, `experiments: []`, `notes: []`.
  - `export const profilePlaybookProvider = (profiles: Map<PageId, ...>): PlaybookProvider` (requirement 05 replaces it).
- `src/pipeline/pick.ts`:
  - `export interface SlotPick { slot: Slot; article: PlannableArticle; mustStateDate: boolean; publishedYear: number; format: PostFormat; hookStyle: HookStyle; imageTemplate: ImageTemplateId; experimentArm: string | null }`
  - `export function pickArticles(slots: Slot[], candidates: PlannableArticle[], playbook: Playbook, policy: { sensitivityAllowed: SensitivityFlag[]; datingAfterDays: number }): Map<string /* slot key */, SlotPick | null>`
  - Format, hook style and image template rotate deterministically through the playbook lists by slot number, so a
    day's posts vary and requirement 05 can compare them.
- Assumption (planner): slots are computed from config for all pages at once (no DB read), seeded by date and page
  key. Why: "pages never post on the same minute" needs every page's slots, a cross-page DB read is forbidden outside
  analytics/watchdog, and determinism makes re-runs safe. Alternatives: store taken minutes in a global table; a
  fixed minute offset per page.
- Assumption (planner): format, hook style and image template are chosen by code, not by the LLM. Why: experiment
  attributes must be assigned, not self-selected, for requirement 05's comparisons. Alternatives: let the brief LLM pick.

## Work
- [ ] Write `slots.ts` + `test/pipeline/slots.test.ts` (50-page fixture built in the test).
- [ ] Write `playbook.ts`, `pick.ts` + `test/pipeline/pick.test.ts`.
- [ ] Run typecheck, lint and the tests.

## Done when (each item checkable by a command)
- [ ] `npx vitest run test/pipeline/slots.test.ts test/pipeline/pick.test.ts` exits 0
- [ ] `npm run typecheck` and `npm run lint` exit 0

## Do not
- Use `Math.random()` or the current time inside placement (inject `now`; only filtering uses it).
- Read the DB or call an LLM.
- Edit `src/pipeline/types.ts` (T-033).

## Handoff log
- planner 2026-12-10: split from requirement 04. Assumptions: deterministic config-only slots across all pages; code
  assigns format/hook/template/arm.
- developer 2026-12-12: added `slots.ts` (planDaySlots, localDate, zonedMinuteToUtc), `playbook.ts`, `pick.ts` and the two test files (37 tests). typecheck, lint, the two vitest files and `agentq task tests affected --run` all pass; no whole-suite line in `verify:`.
  Decisions: a window includes its start minute and excludes its end; a slot that does not fit (small window, no free minute) is dropped and its number is not reused; the mix is `round(n*timelyShare)` halves up, timely slots first, a second pass fills leftovers with the other kind. `publishedYear` is the UTC year. The experiment arm rotates by date+number (not number alone) so a 1-post/day page still sees every arm; only the first experiment with arms is used.
  Denied command (needs approval, so not run): `agentq task outcome check --file /tmp/T-035-outcome.md` - the outcome block was not machine-checked.
  Left for T-044/req 05: the picker policy has no `minRelevance`/`timelyMaxAgeDays` (the contract fixes its shape), so the caller must pre-filter candidates by those. Format/hook/template rotate by slot number only (per the contract), so a 1-post/day page always gets `formats[0]` - req 05 may want a day offset.
- qa 2026-12-12: added 4 `*.qa.test.ts` files; filed B-T035-1 (adjacent window loses all slots, medium), B-T035-2 (month 00/13 accepted, low), B-T035-3 (DST same instant, low). typecheck and lint pass; `test/pipeline`: 60 pass, 4 repro failures. Report: `reports/T-035.qa.json`.
  Not filed, planner to decide: `publishedYear` is the UTC year, so early 1 January Vietnam time reads as the previous year; a fix needs a time zone the contract does not pass.
  Denied command (no retry, no further commands run): `agentq task tests affected --run; echo "exit=$?"; git rev-parse --short HEAD`. The affected tests ran once earlier, before the QA tests, printing nothing; exit code unconfirmed. Full `verify:` line left to the verifier.
