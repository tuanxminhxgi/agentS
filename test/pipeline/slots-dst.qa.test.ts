import { describe, expect, it } from 'vitest';

import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { planDaySlots } from '../../src/pipeline/slots.js';

function page(key: string, start: string, end: string) {
  const parsed = PageProfileSchema.parse({
    facebookPageId: '1',
    name: key,
    niche: 'n',
    persona: 'p',
    voiceRules: ['v'],
    sources: [{ kind: 'rss', url: 'https://example.com/feed.xml' }],
    postingWindows: [{ start, end }],
    postsPerDay: 1,
    imageTemplates: ['headline-card'],
  });
  return { ...parsed, key: asPageId(key) };
}

describe('planDaySlots on a spring-forward day', () => {
  it('never gives two pages the same instant', () => {
    // 02:30 does not exist in New York on 2026-03-08; 03:30 does.
    const result = planDaySlots(
      [page('a', '02:30', '02:31'), page('b', '03:30', '03:31')],
      '2026-03-08',
      {
        timezone: 'America/New_York',
        minGapMinutes: 90,
        now: new Date('2026-01-01T00:00:00Z'),
        minLeadMinutes: 10,
      },
    );
    const times = [...result.values()].flat().map((slot) => slot.at.toISOString());
    expect(new Set(times).size).toBe(times.length);
  });
});
