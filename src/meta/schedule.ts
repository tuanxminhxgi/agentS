// The window in which Facebook accepts a scheduled post, checked before any call is made.
import type { MetaConfig } from '../core/config/app-schema.js';
import { MetaScheduleWindowError } from './errors.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Both bounds are allowed. The margin covers the time the upload takes before Meta sees the time. */
export function schedulableWindow(
  now: Date,
  cfg: MetaConfig['schedule'],
): { earliest: Date; latest: Date } {
  const lead = cfg.minLeadMinutes * MINUTE_MS + cfg.safetyMarginSeconds * 1000;
  return {
    earliest: new Date(now.getTime() + lead),
    latest: new Date(now.getTime() + cfg.maxLeadDays * DAY_MS),
  };
}

export function assertSchedulable(at: Date, now: Date, cfg: MetaConfig['schedule']): void {
  const { earliest, latest } = schedulableWindow(now, cfg);
  const time = at.getTime();
  // An invalid date is NaN, which no comparison would catch.
  if (Number.isNaN(time) || time < earliest.getTime() || time > latest.getTime()) {
    const given = Number.isNaN(time) ? 'an invalid date' : at.toISOString();
    throw new MetaScheduleWindowError(
      `schedule time ${given} is outside the window ` +
        `${earliest.toISOString()} .. ${latest.toISOString()}`,
    );
  }
}

export function toUnixSeconds(d: Date): number {
  const time = d.getTime();
  if (Number.isNaN(time)) throw new MetaScheduleWindowError('schedule time is an invalid date');
  return Math.floor(time / 1000);
}
