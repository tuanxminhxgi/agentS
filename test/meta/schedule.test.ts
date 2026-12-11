import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { MetaScheduleWindowError } from '../../src/meta/errors.js';
import { assertSchedulable, schedulableWindow, toUnixSeconds } from '../../src/meta/schedule.js';

const cfg = MetaConfigSchema.parse({}).schedule;
const now = new Date('2026-01-01T00:00:00.000Z');
// 10 minutes lead plus the 120 s margin; 30 days.
const EARLIEST = new Date('2026-01-01T00:12:00.000Z');
const LATEST = new Date('2026-01-31T00:00:00.000Z');

const shifted = (date: Date, ms: number) => new Date(date.getTime() + ms);

describe('schedule window', () => {
  it('computes both bounds from the config', () => {
    expect(schedulableWindow(now, cfg)).toEqual({ earliest: EARLIEST, latest: LATEST });
  });

  it.each([
    ['the earliest time', EARLIEST],
    ['the latest time', LATEST],
  ])('accepts %s', (_name, at) => {
    expect(() => assertSchedulable(at, now, cfg)).not.toThrow();
  });

  it.each([
    ['too early', shifted(EARLIEST, -1)],
    ['in the past', shifted(now, -60_000)],
    ['too late', shifted(LATEST, 1)],
    ['an invalid date', new Date('nope')],
  ])('rejects a time that is %s, naming both bounds', (_name, at) => {
    expect(() => assertSchedulable(at, now, cfg)).toThrow(MetaScheduleWindowError);
    expect(() => assertSchedulable(at, now, cfg)).toThrow(
      `${EARLIEST.toISOString()} .. ${LATEST.toISOString()}`,
    );
  });

  it('floors to unix seconds and rejects an invalid date', () => {
    expect(toUnixSeconds(new Date('2026-01-01T00:00:01.999Z'))).toBe(1_767_225_601);
    expect(() => toUnixSeconds(new Date('nope'))).toThrow(MetaScheduleWindowError);
  });
});
