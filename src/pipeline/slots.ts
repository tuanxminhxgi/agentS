// Slot planner: pure and deterministic. Placement depends only on the date, the page keys and the
// profiles; `now` is only used afterwards to leave out slots that are too soon.
import type { PageId } from '../core/ids.js';
import type { PageProfile } from '../core/config/page-schema.js';
import type { Slot } from './types.js';

const MINUTE_MS = 60_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

type PlanProfile = PageProfile & { key: PageId };

export interface PlanOptions {
  timezone: string;
  minGapMinutes: number;
  now: Date;
  minLeadMinutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** The wall clock of `at` in `timezone`, read back as if it were UTC (milliseconds are dropped). */
function wallClockAsUtc(at: Date, timezone: string): { ms: number; date: string } {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(timezone).formatToParts(at)) parts[part.type] = part.value;
  const year = Number(parts['year']);
  const month = Number(parts['month']);
  const day = Number(parts['day']);
  const hour = Number(parts['hour']);
  const minute = Number(parts['minute']);
  const second = Number(parts['second']);
  const pad = (value: number, size: number) => String(value).padStart(size, '0');
  return {
    ms: Date.UTC(year, month - 1, day, hour, minute, second),
    date: `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`,
  };
}

/** The local calendar date (`YYYY-MM-DD`) of an instant in a time zone. */
export function localDate(at: Date, timezone: string): string {
  if (Number.isNaN(at.getTime())) throw new RangeError('localDate: invalid date');
  return wallClockAsUtc(at, timezone).date;
}

/**
 * The UTC instant at which the wall clock of `timezone` shows `minuteOfDay` on `date`.
 * No fixed offset is assumed: the offset is read at the instant itself, so a zone with DST works.
 * A wall time that does not exist (DST gap) lands on the instant just after the gap.
 */
export function zonedMinuteToUtc(date: string, minuteOfDay: number, timezone: string): Date {
  const match = DATE_PATTERN.exec(date);
  if (match === null) throw new TypeError(`expected a date as YYYY-MM-DD, got ${JSON.stringify(date)}`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const wall = Date.UTC(year, month - 1, day, 0, minuteOfDay);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  // A month or day that does not exist rolls over into another one.
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    throw new RangeError(`not a calendar date: ${date}`);
  }
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= 24 * 60) {
    throw new RangeError(`minuteOfDay must be an integer in 0..1439, got ${minuteOfDay}`);
  }
  let guess = wall;
  // The offset at the guess may differ from the offset at the answer around a DST change: iterate.
  for (let i = 0; i < 3; i += 1) {
    const offset = wallClockAsUtc(new Date(guess), timezone).ms - guess;
    const next = wall - offset;
    if (next === guess) break;
    guess = next;
  }
  // In a gap no instant shows `wall`, and east of UTC the loop can end before the gap: move over it.
  const shown = wallClockAsUtc(new Date(guess), timezone).ms;
  return new Date(shown < wall ? guess + wall - shown : guess);
}

/** False for a wall minute the clock skips (DST gap): it has no instant of its own. */
function onClock(date: string, minuteOfDay: number, timezone: string): boolean {
  const shown = wallClockAsUtc(zonedMinuteToUtc(date, minuteOfDay, timezone), timezone);
  return shown.ms === Date.parse(date) + minuteOfDay * MINUTE_MS;
}

/** FNV-1a, 32 bit. */
function hashSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(seed)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32: the first value of the stream, in [0, 1). */
function firstRandom(seed: string): number {
  let t = (hashSeed(seed) + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function randomInt(seed: string, min: number, max: number): number {
  return min + Math.floor(firstRandom(seed) * (max - min + 1));
}

function toMinutes(time: string): number {
  const [hour, minute] = time.split(':');
  return Number(hour) * 60 + Number(minute);
}

interface Win {
  index: number;
  /** First minute of the day that is inside the window. */
  start: number;
  /** Last minute of the day that is inside the window: the end itself is excluded. */
  last: number;
}

/** How many slots a window can hold on its own, `gap` minutes apart. */
function capacity(win: Win, gap: number): number {
  return Math.floor((win.last - win.start) / gap) + 1;
}

/**
 * Splits `total` slots over the windows in proportion to their length (largest remainder, ties to the
 * earlier window). A window never gets more than it can hold; what does not fit elsewhere is left out.
 */
function allocate(total: number, wins: Win[], gap: number): number[] {
  const lengths = wins.map((win) => win.last - win.start + 1);
  const sum = lengths.reduce((a, b) => a + b, 0);
  const caps = wins.map((win) => capacity(win, gap));
  const quotas = lengths.map((length) => (total * length) / sum);
  const counts = quotas.map((quota, i) => Math.min(Math.floor(quota), caps[i] ?? 0));
  let rest = total - counts.reduce((a, b) => a + b, 0);
  while (rest > 0) {
    let best = -1;
    let bestRemainder = -Infinity;
    for (let i = 0; i < wins.length; i += 1) {
      if ((counts[i] ?? 0) >= (caps[i] ?? 0)) continue;
      const remainder = (quotas[i] ?? 0) - (counts[i] ?? 0);
      if (remainder > bestRemainder) {
        best = i;
        bestRemainder = remainder;
      }
    }
    if (best === -1) break;
    counts[best] = (counts[best] ?? 0) + 1;
    rest -= 1;
  }
  return counts;
}

interface Placed {
  n: number;
  win: Win;
  minute: number;
}

/** The slots of one page before any collision with another page is resolved. */
function placePage(profile: PlanProfile, date: string, gap: number): Placed[] {
  const wins: Win[] = profile.postingWindows
    .map((window, index) => ({
      index,
      start: toMinutes(window.start),
      last: toMinutes(window.end) - 1,
    }))
    .sort((a, b) => a.start - b.start || a.index - b.index);
  if (profile.postsPerDay === 0 || wins.length === 0) return [];

  const counts = allocate(profile.postsPerDay, wins, gap);
  const placed: Placed[] = [];
  let n = 0;
  let previous = -Infinity;
  wins.forEach((win, w) => {
    const allocated = counts[w] ?? 0;
    const first = n + 1;
    n += allocated;
    // Windows may touch or overlap: the gap also holds from the last slot of the window before.
    // That can shorten this window, which then holds only as many of its slots as still fit.
    const low = Math.max(win.start, previous + gap);
    const count = low > win.last ? 0 : Math.min(allocated, capacity({ ...win, start: low }, gap));
    if (count === 0) return;
    const numbers = Array.from({ length: count }, (_, i) => first + i);
    const room = win.last - low - (count - 1) * gap;
    // Slot i takes a random offset out of its own share of the slack, so the slots are spread over
    // the window; offsets never decrease, which keeps every pair at least `gap` apart.
    numbers.forEach((slotNumber, i) => {
      const from = Math.floor((i * (room + 1)) / count);
      const to = Math.max(from, Math.floor(((i + 1) * (room + 1)) / count) - 1);
      const offset = randomInt(`${date}:${profile.key}:${slotNumber}`, from, to);
      const minute = low + offset + i * gap;
      placed.push({ n: slotNumber, win, minute });
      previous = minute;
    });
  });
  return placed;
}

/**
 * The slots of one local day for every page.
 *
 * - Slots are spread over a page's windows in proportion to window length; inside a window each slot
 *   gets a seeded random minute (seed `date:pageKey:n`), at least `minGapMinutes` from its neighbours.
 * - A window includes its start minute and excludes its end minute. A window that is too small for the
 *   gap holds fewer slots; the number of the slot that did not fit is not reused.
 * - Pages are handled in page-key order. A slot on a minute another page already has moves +1, -1, +2,
 *   -2 ... minutes, inside its window and gap; if no minute is free the slot is dropped.
 * - A minute the clock skips (DST gap) is never used: a slot there moves the same way.
 * - Slots earlier than `now + minLeadMinutes` are left out after placement; the others keep their number.
 */
export function planDaySlots(
  profiles: ReadonlyArray<PlanProfile>,
  date: string,
  opts: PlanOptions,
): Map<PageId, Slot[]> {
  const gap = Math.max(1, Math.floor(opts.minGapMinutes));
  const earliest = opts.now.getTime() + opts.minLeadMinutes * MINUTE_MS;
  const taken = new Set<number>();
  const result = new Map<PageId, Slot[]>();

  const ordered = [...profiles].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const profile of ordered) {
    const placed = placePage(profile, date, gap);
    const final: Placed[] = [];
    for (let i = 0; i < placed.length; i += 1) {
      const slot = placed[i];
      if (slot === undefined) continue;
      const before = final[final.length - 1]?.minute ?? -Infinity;
      const after = placed[i + 1]?.minute ?? Infinity;
      const fits = (minute: number) =>
        minute >= slot.win.start &&
        minute <= slot.win.last &&
        !taken.has(minute) &&
        minute - before >= gap &&
        after - minute >= gap &&
        onClock(date, minute, opts.timezone);
      let minute: number | null = null;
      const span = slot.win.last - slot.win.start;
      for (let step = 0; step <= span && minute === null; step += 1) {
        if (fits(slot.minute + step)) minute = slot.minute + step;
        else if (step > 0 && fits(slot.minute - step)) minute = slot.minute - step;
      }
      if (minute === null) continue;
      taken.add(minute);
      final.push({ ...slot, minute });
    }
    const slots: Slot[] = final
      .map((slot) => ({
        key: `${date}#${slot.n}`,
        at: zonedMinuteToUtc(date, slot.minute, opts.timezone),
        windowIndex: slot.win.index,
      }))
      .filter((slot) => slot.at.getTime() >= earliest);
    result.set(profile.key, slots);
  }
  return result;
}
