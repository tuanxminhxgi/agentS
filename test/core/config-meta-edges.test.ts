import { describe, expect, it } from 'vitest';

import { AppConfigSchema } from '../../src/core/config/index.js';

const parseMeta = (meta: unknown) => AppConfigSchema.safeParse({ meta });

// [group (null = top level of meta), field, lowest allowed, highest allowed (null = no bound)]
const INT_BOUNDS: [string | null, string, number, number | null][] = [
  [null, 'requestTimeoutMs', 1000, 120_000],
  ['schedule', 'minLeadMinutes', 1, 1440],
  ['schedule', 'maxLeadDays', 1, 180],
  ['schedule', 'safetyMarginSeconds', 0, 3600],
  ['retry', 'maxAttempts', 1, 10],
  ['retry', 'baseDelayMs', 10, 60_000],
  ['rateLimit', 'slowDownMaxDelayMs', 0, null],
  ['rateLimit', 'stopWaitMs', 0, null],
  ['rateLimit', 'maxWaitMs', 0, null],
  ['photo', 'maxBytes', 1, 10_000_000],
  ['status', 'publishGraceMinutes', 0, 1440],
];

const block = (group: string | null, field: string, value: unknown) =>
  group === null ? { [field]: value } : { [group]: { [field]: value } };

describe('meta config bounds', () => {
  it.each(INT_BOUNDS)('%s.%s accepts %d..%s only, as an integer', (group, field, min, max) => {
    const accepts = (value: unknown) => parseMeta(block(group, field, value)).success;

    expect(accepts(min)).toBe(true);
    expect(accepts(min - 1)).toBe(false);
    expect(accepts(min + 0.5)).toBe(false);
    expect(accepts(String(min))).toBe(false);
    if (max !== null) {
      expect(accepts(max)).toBe(true);
      expect(accepts(max + 1)).toBe(false);
    }
  });

  it.each([
    [1, 100, true],
    [0, 100, false],
    [1, 101, false],
    [99, 100, true],
    [100, 100, false],
    [80, 70, false],
  ])('slowDown %d / stop %d percent is valid: %s', (slowDownAtPercent, stopAtPercent, valid) => {
    expect(parseMeta({ rateLimit: { slowDownAtPercent, stopAtPercent } }).success).toBe(valid);
  });

  // One side written, the other defaulted: the cross-field checks must still apply.
  it.each([
    [{ rateLimit: { slowDownAtPercent: 95 } }],
    [{ rateLimit: { stopAtPercent: 75 } }],
    [{ retry: { maxDelayMs: 999 } }],
  ])('checks a written value against the default of its pair in %j', (meta) => {
    expect(parseMeta(meta).success).toBe(false);
  });

  it('allows maxDelayMs equal to baseDelayMs', () => {
    expect(parseMeta({ retry: { baseDelayMs: 500, maxDelayMs: 500 } }).success).toBe(true);
  });

  it.each(['v24', '24.0', 'v24.0.1', 'V24.0', 'v24.0/', ''])(
    'rejects the version %j',
    (graphApiVersion) => {
      expect(parseMeta({ graphApiVersion }).success).toBe(false);
    },
  );

  it.each(['graph.facebook.com', 'ftp://graph.facebook.com', 'https://', ''])(
    'rejects the base URL %j',
    (baseUrl) => {
      expect(parseMeta({ baseUrl }).success).toBe(false);
    },
  );

  it.each([[['']], [['Post_Clicks']], [['a,b']], [['ok', 'not ok']]])(
    'rejects the metric names %j',
    (names) => {
      expect(parseMeta({ insights: { postMetrics: names } }).success).toBe(false);
      expect(parseMeta({ insights: { pageMetrics: names } }).success).toBe(false);
    },
  );

  it.each(['schedule', 'retry', 'rateLimit', 'photo', 'status', 'insights'])(
    'rejects an unknown key under meta.%s',
    (group) => {
      expect(parseMeta({ [group]: { nope: 1 } }).success).toBe(false);
    },
  );
});
