import { describe, expect, it } from 'vitest';

import { zonedMinuteToUtc } from '../../src/pipeline/slots.js';

describe('zonedMinuteToUtc with a month that does not exist', () => {
  it.each(['2026-13-05', '2026-00-05'])('rejects %s', (date) => {
    expect(() => zonedMinuteToUtc(date, 60, 'Asia/Ho_Chi_Minh')).toThrow(RangeError);
  });
});
