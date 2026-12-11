// Loose date parsing for feeds, sitemaps and Vietnamese news sites.

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
}

interface Parsed {
  parts: WallTime;
  /** Minutes east of UTC; null when the text names no zone. */
  offset: number | null;
}

const DAY_MS = 86_400_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const ISO =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:(?:T|\s+)(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const RFC_822 =
  /^(?:[a-z]+,?\s*)?(\d{1,2})[\s-]+([a-z]{3,})\.?[\s-]+(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*(Z|UT|(?:GMT|UTC)(?:\s*[+-]\d{1,2}(?::?\d{2})?)?|[+-]\d{2}:?\d{2}))?$/i;
const NAMED_ZONE = /\(?\s*\b(?:GMT|UTC)(\s*[+-]\d{1,2}(?::?\d{2})?)?\s*\)?/i;
const DAY_FIRST = /(?<!\d|\d[/.-])(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?!\d|[/.-]\d)/;
const CLOCK = /(?<![\d:])(\d{1,2})[:h](\d{2})(?::(\d{2}))?(?![\d:])/i;

function offsetMsAt(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return wall - Math.floor(instant / 1000) * 1000;
}

function asUtc({ year, month, day, hour = 0, minute = 0, second = 0 }: WallTime): number {
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

export function zonedTimeToUtc(parts: WallTime, timeZone: string): Date {
  const wall = asUtc(parts);
  // The second pass corrects a first guess that landed on the other side of a DST change.
  const guess = wall - offsetMsAt(wall, timeZone);
  return new Date(wall - offsetMsAt(guess, timeZone));
}

function exists({ year, month, day, hour = 0, minute = 0, second = 0 }: WallTime): boolean {
  if (hour > 23 || minute > 59 || second > 59) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function offsetMinutes(zone: string | undefined): number | null {
  if (zone === undefined) return null;
  const match = /([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(zone);
  if (!match) return 0; // Z, UT, GMT, UTC
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === '-' ? -minutes : minutes;
}

function wallTime(
  year: string | undefined,
  month: number,
  day: string | undefined,
  clock: (string | undefined)[],
): WallTime {
  const [hour, minute, second] = clock.map((value) => Number(value ?? 0));
  return { year: Number(year), month, day: Number(day), hour, minute, second };
}

function parseIso(text: string): Parsed | null {
  const m = ISO.exec(text);
  if (!m) return null;
  return {
    parts: wallTime(m[1], Number(m[2]), m[3], [m[4], m[5], m[6]]),
    offset: offsetMinutes(m[7]),
  };
}

function parseRfc822(text: string): Parsed | null {
  const m = RFC_822.exec(text);
  if (!m) return null;
  const month = MONTHS.indexOf((m[2] ?? '').slice(0, 3).toLowerCase()) + 1;
  return { parts: wallTime(m[3], month, m[1], [m[4], m[5], m[6]]), offset: offsetMinutes(m[7]) };
}

/** `dd/mm/yyyy` with an optional time before or after it, anywhere in the text. */
function parseDayFirst(text: string): Parsed | null {
  const zone = NAMED_ZONE.exec(text);
  const unzoned = zone ? text.replace(zone[0], ' ') : text;
  const date = DAY_FIRST.exec(unzoned);
  if (!date) return null;
  const clock = CLOCK.exec(unzoned.replace(date[0], ' '));
  return {
    parts: wallTime(date[4], Number(date[3]), date[1], [clock?.[1], clock?.[2], clock?.[3]]),
    offset: zone ? offsetMinutes(zone[1]) : null,
  };
}

/** Null for text that is not a date, or a date outside 1995-01-01 .. now + 1 day. */
export function parseLooseDate(
  text: string | null | undefined,
  opts: { timeZone: string; now?: Date },
): Date | null {
  const value = (text ?? '').trim();
  const parsed = parseIso(value) ?? parseRfc822(value) ?? parseDayFirst(value);
  if (!parsed || !exists(parsed.parts)) return null;

  const date =
    parsed.offset === null
      ? zonedTimeToUtc(parsed.parts, opts.timeZone)
      : new Date(asUtc(parsed.parts) - parsed.offset * 60_000);
  const earliest = zonedTimeToUtc({ year: 1995, month: 1, day: 1 }, opts.timeZone);
  const latest = (opts.now ?? new Date()).getTime() + DAY_MS;
  return date.getTime() >= earliest.getTime() && date.getTime() <= latest ? date : null;
}
