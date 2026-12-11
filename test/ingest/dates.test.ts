import { describe, expect, it } from 'vitest';

import { parseLooseDate, zonedTimeToUtc } from '../../src/ingest/dates.js';

const opts = { timeZone: 'Asia/Ho_Chi_Minh', now: new Date('2024-12-31T00:00:00Z') };
const iso = (text: string) => parseLooseDate(text, opts)?.toISOString() ?? null;

describe('parseLooseDate', () => {
  it.each([
    ['Mon, 09 Dec 2024 14:30:00 +0700', '2024-12-09T07:30:00.000Z'],
    ['Mon, 09 Dec 2024 07:30:00 GMT', '2024-12-09T07:30:00.000Z'],
    ['2024-12-09T14:30:00+07:00', '2024-12-09T07:30:00.000Z'],
    ['2024-12-09T07:30Z', '2024-12-09T07:30:00.000Z'],
    ['2024-12-09T14:30:00', '2024-12-09T07:30:00.000Z'],
    ['2024-12-09 14:30', '2024-12-09T07:30:00.000Z'],
    ['2024-12-09', '2024-12-08T17:00:00.000Z'],
    ['09/12/2024 14:30', '2024-12-09T07:30:00.000Z'],
    ['9/12/2024', '2024-12-08T17:00:00.000Z'],
    ['13/12/2024', '2024-12-12T17:00:00.000Z'],
    ['Thứ hai, 9/12/2024, 14:30 (GMT+7)', '2024-12-09T07:30:00.000Z'],
    ['14:30 | 09-12-2024', '2024-12-09T07:30:00.000Z'],
    ['Cập nhật: 9/12/2024.', '2024-12-08T17:00:00.000Z'],
  ])('reads %s', (text, expected) => {
    expect(iso(text)).toBe(expected);
  });

  it.each([
    '12/31/2024',
    '31/02/2024',
    '9/12/2024 25:00',
    'hôm qua',
    '',
    'garbage',
    '31/12/1994',
    '02/01/2025',
  ])('returns null for "%s"', (text) => {
    expect(iso(text)).toBeNull();
  });

  it('returns null for a missing value', () => {
    expect(parseLooseDate(null, opts)).toBeNull();
    expect(parseLooseDate(undefined, opts)).toBeNull();
  });
});

describe('zonedTimeToUtc', () => {
  it('follows the offset of the zone on that date', () => {
    const at = (month: number) =>
      zonedTimeToUtc({ year: 2024, month, day: 15, hour: 12 }, 'Europe/Paris').toISOString();
    expect(at(1)).toBe('2024-01-15T11:00:00.000Z');
    expect(at(7)).toBe('2024-07-15T10:00:00.000Z');
  });
});
