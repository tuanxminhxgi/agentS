import { describe, expect, it } from 'vitest';

import { PageProfileSchema, type PageProfile } from '../../src/core/config/page-schema.js';
import { asPageId, type PageId } from '../../src/core/ids.js';
import type { SensitivityFlag } from '../../src/ingest/types.js';
import { pickArticles } from '../../src/pipeline/pick.js';
import { planDaySlots } from '../../src/pipeline/slots.js';
import type { PlannableArticle, Playbook, Slot } from '../../src/pipeline/types.js';

const TZ = 'Asia/Ho_Chi_Minh';
const DATE = '2026-12-12';

/** Small seeded generator so a failure can be replayed. */
function generator(seed: number) {
  let state = seed;
  return (min: number, max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return min + Math.floor((state / 4294967296) * (max - min + 1));
  };
}

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

type Profile = PageProfile & { key: PageId };

function makeProfile(key: string, windows: [number, number][], postsPerDay: number): Profile {
  const parsed = PageProfileSchema.parse({
    facebookPageId: '1',
    name: key,
    niche: 'n',
    persona: 'p',
    voiceRules: ['v'],
    sources: [{ kind: 'rss', url: 'https://example.com/feed.xml' }],
    postingWindows: windows.map(([start, end]) => ({ start: clock(start), end: clock(end) })),
    postsPerDay,
    imageTemplates: ['headline-card'],
  });
  return { ...parsed, key: asPageId(key) };
}

const minuteOfDay = (at: Date) => ((at.getUTCHours() + 7) % 24) * 60 + at.getUTCMinutes();

describe('planDaySlots invariants over random configs', () => {
  it('keeps windows, gap, unique minutes and key numbers', () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const random = generator(seed);
      const gap = random(15, 180);
      const profiles = Array.from({ length: random(1, 50) }, (_, i) => {
        const windows: [number, number][] = Array.from({ length: random(1, 3) }, () => {
          const start = random(0, 1300);
          return [start, start + random(1, 139)];
        });
        return makeProfile(`p${String(i).padStart(2, '0')}`, windows, random(0, 10));
      });
      const result = planDaySlots(profiles, DATE, {
        timezone: TZ,
        minGapMinutes: gap,
        now: new Date('2026-01-01T00:00:00Z'),
        minLeadMinutes: 10,
      });
      const all: number[] = [];
      for (const profile of profiles) {
        const slots = result.get(profile.key) ?? [];
        expect(slots.length, `seed ${seed}`).toBeLessThanOrEqual(profile.postsPerDay);
        let previous = -Infinity;
        let previousNumber = 0;
        for (const slot of slots) {
          const minute = minuteOfDay(slot.at);
          const window = profile.postingWindows[slot.windowIndex];
          expect(window, `seed ${seed}`).toBeDefined();
          expect(clock(minute) >= (window?.start ?? ''), `seed ${seed}`).toBe(true);
          expect(clock(minute) < (window?.end ?? ''), `seed ${seed}`).toBe(true);
          expect(minute - previous, `seed ${seed}`).toBeGreaterThanOrEqual(gap);
          const number = Number(slot.key.split('#')[1]);
          expect(number, `seed ${seed}`).toBeGreaterThan(previousNumber);
          expect(number, `seed ${seed}`).toBeLessThanOrEqual(profile.postsPerDay);
          previous = minute;
          previousNumber = number;
          all.push(slot.at.getTime());
        }
      }
      expect(new Set(all).size, `seed ${seed}`).toBe(all.length);
    }
  });
});

describe('pickArticles invariants over random inputs', () => {
  it('fills every slot it can, once per article, never with a blocked flag', () => {
    const flags: SensitivityFlag[] = ['politics', 'minors'];
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = generator(seed);
      const slots: Slot[] = Array.from({ length: random(0, 10) }, (_, i) => ({
        key: `${DATE}#${i + 1}`,
        at: new Date(Date.UTC(2026, 11, 12, i)),
        windowIndex: 0,
      }));
      const candidates: PlannableArticle[] = Array.from({ length: random(0, 14) }, (_, i) => ({
        id: `a${i}`,
        title: 't',
        canonicalUrl: 'https://example.com',
        publishedAt: new Date(Date.UTC(2026, 11, random(1, 12))),
        fetchedAt: new Date(Date.UTC(2026, 11, 12)),
        relevance: random(0, 10),
        timeliness: random(0, 1) === 0 ? 'timely' : 'evergreen',
        sensitivity: random(0, 3) === 0 ? [flags[random(0, 1)] ?? 'politics'] : [],
        summary: 's',
        body: 'b',
      }));
      const playbook: Playbook = {
        version: null,
        timelyShare: random(0, 10) / 10,
        formats: ['quote'],
        hookStyles: ['direct'],
        imageTemplates: ['quote-card'],
        experiments: [],
        notes: [],
      };
      const picks = pickArticles(slots, candidates, playbook, {
        sensitivityAllowed: ['minors'],
        datingAfterDays: 7,
      });
      const eligible = candidates.filter((a) => !a.sensitivity.includes('politics'));
      const used = [...picks.values()].flatMap((p) => (p === null ? [] : [p.article]));
      expect(picks.size, `seed ${seed}`).toBe(slots.length);
      expect(used.length, `seed ${seed}`).toBe(Math.min(slots.length, eligible.length));
      expect(new Set(used.map((a) => a.id)).size, `seed ${seed}`).toBe(used.length);
      expect(used.some((a) => a.sensitivity.includes('politics'))).toBe(false);
      const wanted = Math.round(Number((slots.length * playbook.timelyShare).toFixed(6)));
      const timely = eligible.filter((a) => a.timeliness === 'timely').length;
      const evergreen = eligible.length - timely;
      if (timely >= wanted && evergreen >= slots.length - wanted) {
        expect(used.filter((a) => a.timeliness === 'timely').length, `seed ${seed}`).toBe(wanted);
      }
    }
  });
});
