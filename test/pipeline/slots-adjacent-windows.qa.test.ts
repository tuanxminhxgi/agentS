import { describe, expect, it } from 'vitest';

import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { planDaySlots } from '../../src/pipeline/slots.js';

const KEY = asPageId('lien-ke');

function plan(postsPerDay: number) {
  const parsed = PageProfileSchema.parse({
    facebookPageId: '1',
    name: 'n',
    niche: 'n',
    persona: 'p',
    voiceRules: ['v'],
    sources: [{ kind: 'rss', url: 'https://example.com/feed.xml' }],
    postingWindows: [
      { start: '09:00', end: '11:00' },
      { start: '11:00', end: '12:31' },
    ],
    postsPerDay,
    imageTemplates: ['headline-card'],
  });
  return (
    planDaySlots([{ ...parsed, key: KEY }], '2026-12-12', {
      timezone: 'Asia/Ho_Chi_Minh',
      minGapMinutes: 90,
      now: new Date('2026-01-01T00:00:00Z'),
      minLeadMinutes: 10,
    }).get(KEY) ?? []
  );
}

describe('a window shortened by the slot of the window before', () => {
  it('still holds the slots that fit instead of none', () => {
    // Window 2 always starts late here (its predecessor ends at 10:45-10:59), so only one of its two
    // allocated slots fits: 3 slots in total, as with postsPerDay 3.
    expect(plan(3)).toHaveLength(3);
    expect(plan(4)).toHaveLength(3);
  });
});
