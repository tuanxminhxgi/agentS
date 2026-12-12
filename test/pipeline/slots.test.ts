import { describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { PageProfileSchema, type PageProfile } from '../../src/core/config/page-schema.js';
import { localDate, planDaySlots, zonedMinuteToUtc } from '../../src/pipeline/slots.js';

const TZ = 'Asia/Ho_Chi_Minh';
const DATE = '2026-12-12';
const LONG_AGO = new Date('2026-01-01T00:00:00Z');

type Profile = PageProfile & { key: PageId };

function profile(
  key: string,
  overrides: { postingWindows?: { start: string; end: string }[]; postsPerDay?: number } = {},
): Profile {
  const parsed = PageProfileSchema.parse({
    facebookPageId: '123456789',
    name: key,
    niche: 'tin tức',
    persona: 'p',
    voiceRules: ['ngắn gọn'],
    sources: [{ kind: 'rss', url: 'https://example.com/feed.xml' }],
    postingWindows: overrides.postingWindows ?? [{ start: '09:00', end: '11:00' }],
    postsPerDay: overrides.postsPerDay ?? 1,
    imageTemplates: ['headline-card'],
  });
  return { ...parsed, key: asPageId(key) };
}

const opts = (over: Partial<Parameters<typeof planDaySlots>[2]> = {}) => ({
  timezone: TZ,
  minGapMinutes: 90,
  now: LONG_AGO,
  minLeadMinutes: 10,
  ...over,
});

/** Minute of the local day of a slot in Asia/Ho_Chi_Minh (UTC+7, no DST). */
const minuteOfDay = (at: Date) => ((at.getUTCHours() + 7) % 24) * 60 + at.getUTCMinutes();

function plan(profiles: Profile[], over: Partial<Parameters<typeof planDaySlots>[2]> = {}) {
  return planDaySlots(profiles, DATE, opts(over));
}

describe('time zone helpers', () => {
  it('converts a wall time in a zone without DST', () => {
    expect(zonedMinuteToUtc(DATE, 9 * 60, TZ).toISOString()).toBe('2026-12-12T02:00:00.000Z');
    expect(zonedMinuteToUtc(DATE, 0, TZ).toISOString()).toBe('2026-12-11T17:00:00.000Z');
  });

  it('does not assume a fixed offset (DST zone)', () => {
    expect(zonedMinuteToUtc('2026-07-01', 9 * 60, 'America/New_York').toISOString()).toBe(
      '2026-07-01T13:00:00.000Z',
    );
    expect(zonedMinuteToUtc('2026-12-12', 9 * 60, 'America/New_York').toISOString()).toBe(
      '2026-12-12T14:00:00.000Z',
    );
    // 02:30 does not exist on 2026-03-08 in New York: the result is after the gap, never before it.
    expect(zonedMinuteToUtc('2026-03-08', 2 * 60 + 30, 'America/New_York').toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
  });

  it('reads the local date of an instant', () => {
    expect(localDate(new Date('2026-12-12T16:59:00Z'), TZ)).toBe('2026-12-12');
    expect(localDate(new Date('2026-12-12T17:00:00Z'), TZ)).toBe('2026-12-13');
  });

  it('rejects a malformed date or minute', () => {
    expect(() => zonedMinuteToUtc('12/12/2026', 60, TZ)).toThrow(TypeError);
    expect(() => zonedMinuteToUtc('2026-02-30', 60, TZ)).toThrow(RangeError);
    expect(() => zonedMinuteToUtc(DATE, 24 * 60, TZ)).toThrow(RangeError);
  });
});

describe('planDaySlots', () => {
  const windows = [
    { start: '09:00', end: '11:00' },
    { start: '19:00', end: '21:00' },
  ];

  it('places the slots inside the windows, sorted, numbered, at least the gap apart', () => {
    const slots = plan([profile('tin-nong', { postingWindows: windows, postsPerDay: 3 })]).get(
      asPageId('tin-nong'),
    );
    expect(slots).toHaveLength(3);
    expect(slots?.map((s) => s.key)).toEqual([`${DATE}#1`, `${DATE}#2`, `${DATE}#3`]);
    const minutes = (slots ?? []).map((s) => minuteOfDay(s.at));
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    minutes.forEach((minute, i) => {
      const window = windows[(slots ?? [])[i]?.windowIndex ?? -1];
      expect(window).toBeDefined();
      const [start, end] = [window?.start, window?.end].map((t) => {
        const [h, m] = (t ?? '0:0').split(':').map(Number);
        return (h ?? 0) * 60 + (m ?? 0);
      }) as [number, number];
      expect(minute).toBeGreaterThanOrEqual(start);
      expect(minute).toBeLessThan(end);
      if (i > 0) expect(minute - (minutes[i - 1] ?? 0)).toBeGreaterThanOrEqual(90);
    });
    // Two thirds of the length is in window 0 only if it is the larger share; both are equal, so the
    // extra slot goes to the earlier window.
    expect((slots ?? []).map((s) => s.windowIndex)).toEqual([0, 0, 1]);
  });

  it('splits slots over windows in proportion to their length', () => {
    const slots = plan(
      [
        profile('ti-le', {
          postingWindows: [
            { start: '08:00', end: '10:00' },
            { start: '14:00', end: '20:00' },
          ],
          postsPerDay: 4,
        }),
      ],
      { minGapMinutes: 30 },
    ).get(asPageId('ti-le'));
    expect((slots ?? []).map((s) => s.windowIndex)).toEqual([0, 1, 1, 1]);
  });

  it('is the same on a second run and different on another date', () => {
    const profiles = [profile('a-page', { postsPerDay: 1, postingWindows: [{ start: '08:00', end: '20:00' }] })];
    const first = plan(profiles);
    expect(plan(profiles)).toEqual(first);
    const dates = ['2026-12-13', '2026-12-14', '2026-12-15'];
    const others = dates.map((date) =>
      minuteOfDay(planDaySlots(profiles, date, opts()).get(asPageId('a-page'))?.[0]?.at ?? new Date(0)),
    );
    const today = minuteOfDay(first.get(asPageId('a-page'))?.[0]?.at ?? new Date(0));
    expect(others.some((minute) => minute !== today)).toBe(true);
  });

  it('does not depend on the order of the profiles', () => {
    const profiles = ['p-c', 'p-a', 'p-b'].map((key) =>
      profile(key, { postsPerDay: 2, postingWindows: [{ start: '09:00', end: '12:00' }] }),
    );
    expect(plan([...profiles].reverse())).toEqual(plan(profiles));
  });

  it('plans nothing for postsPerDay 0 but still lists the page', () => {
    const result = plan([profile('im-lang', { postsPerDay: 0 })]);
    expect(result.get(asPageId('im-lang'))).toEqual([]);
  });

  it('leaves out slots that are too soon but keeps the numbers of the others', () => {
    const profiles = [profile('som-muon', { postingWindows: windows, postsPerDay: 3 })];
    const all = plan(profiles).get(asPageId('som-muon')) ?? [];
    const first = all[0]?.at ?? new Date(0);
    // Exactly at the lead limit the slot is kept; one minute later it is left out.
    const atLimit = plan(profiles, { now: new Date(first.getTime() - 10 * 60_000) });
    expect(atLimit.get(asPageId('som-muon'))?.map((s) => s.key)).toEqual(all.map((s) => s.key));
    const later = plan(profiles, { now: new Date(first.getTime() - 9 * 60_000) });
    const kept = later.get(asPageId('som-muon')) ?? [];
    expect(kept.map((s) => s.key)).toEqual([`${DATE}#2`, `${DATE}#3`]);
    expect(kept).toEqual(all.slice(1));
  });

  it('gives 100 distinct minutes to 50 pages with the same window and 2 posts each', () => {
    const profiles = Array.from({ length: 50 }, (_, i) =>
      profile(`trang-${String(i).padStart(2, '0')}`, {
        postsPerDay: 2,
        postingWindows: [{ start: '08:00', end: '18:00' }],
      }),
    );
    const result = plan(profiles);
    const times = [...result.values()].flat().map((s) => s.at.getTime());
    expect(times).toHaveLength(100);
    expect(new Set(times).size).toBe(100);
    for (const slots of result.values()) {
      expect(slots).toHaveLength(2);
      const [a, b] = slots;
      expect(((b?.at.getTime() ?? 0) - (a?.at.getTime() ?? 0)) / 60_000).toBeGreaterThanOrEqual(90);
    }
  });

  it('changes nobody else when a page that sorts last is added, and few when one sorts in the middle', () => {
    const make = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        profile(`trang-${String(i * 2).padStart(2, '0')}`, {
          postsPerDay: 2,
          postingWindows: [{ start: '08:00', end: '18:00' }],
        }),
      );
    const base = plan(make(50));
    const extra = (key: string) =>
      profile(key, { postsPerDay: 2, postingWindows: [{ start: '08:00', end: '18:00' }] });

    const withLast = plan([...make(50), extra('trang-zz')]);
    for (const [key, slots] of base) expect(withLast.get(key)).toEqual(slots);

    const withMiddle = plan([...make(50), extra('trang-51')]);
    let changed = 0;
    for (const [key, slots] of base) if (JSON.stringify(withMiddle.get(key)) !== JSON.stringify(slots)) changed += 1;
    expect(changed).toBeLessThanOrEqual(10);
    const all = [...withMiddle.values()].flat().map((s) => s.at.getTime());
    expect(new Set(all).size).toBe(102);
  });

  it('moves a colliding slot to the nearest free minute inside the window', () => {
    // The window holds 6 minutes; with a gap of 1 every page has to find its own minute.
    const narrow = { postsPerDay: 1, postingWindows: [{ start: '10:00', end: '10:06' }] };
    const profiles = Array.from({ length: 6 }, (_, i) => profile(`chen-${i}`, narrow));
    const times = [...plan(profiles, { minGapMinutes: 1 }).values()].flat().map((s) => minuteOfDay(s.at));
    expect([...times].sort((a, b) => a - b)).toEqual([600, 601, 602, 603, 604, 605]);
    // A seventh page finds no free minute: it gets no slot rather than a slot outside its window.
    const crowded = plan([...profiles, profile('chen-6', narrow)], { minGapMinutes: 1 });
    expect(crowded.get(asPageId('chen-6'))).toEqual([]);
  });

  it('puts fewer slots in a window that is too small for the gap, never outside it', () => {
    const slots =
      plan([
        profile('cua-so-nho', { postsPerDay: 3, postingWindows: [{ start: '09:00', end: '09:30' }] }),
      ]).get(asPageId('cua-so-nho')) ?? [];
    expect(slots).toHaveLength(1);
    const minute = minuteOfDay(slots[0]?.at ?? new Date(0));
    expect(minute).toBeGreaterThanOrEqual(9 * 60);
    expect(minute).toBeLessThan(9 * 60 + 30);
  });

  it('keeps the gap between slots of two windows that touch', () => {
    const slots =
      plan([
        profile('lien-ke', {
          postsPerDay: 4,
          postingWindows: [
            { start: '09:00', end: '10:00' },
            { start: '10:00', end: '11:00' },
          ],
        }),
      ], { minGapMinutes: 30 }).get(asPageId('lien-ke')) ?? [];
    const minutes = slots.map((s) => minuteOfDay(s.at));
    expect(minutes.length).toBeGreaterThan(0);
    minutes.forEach((minute, i) => {
      expect(minute).toBeGreaterThanOrEqual(540);
      expect(minute).toBeLessThan(660);
      if (i > 0) expect(minute - (minutes[i - 1] ?? 0)).toBeGreaterThanOrEqual(30);
    });
  });

  it('gives whole minutes', () => {
    const slots = plan([profile('phut-tron', { postsPerDay: 3, postingWindows: windows })]).get(
      asPageId('phut-tron'),
    );
    for (const slot of slots ?? []) expect(slot.at.getTime() % 60_000).toBe(0);
  });

  it('does not read the clock', () => {
    const profiles = [profile('dong-ho', { postsPerDay: 2, postingWindows: windows })];
    const early = plan(profiles, { now: new Date('2026-01-01T00:00:00Z') });
    const late = plan(profiles, { now: new Date('2026-12-11T00:00:00Z') });
    expect(late).toEqual(early);
  });
});
