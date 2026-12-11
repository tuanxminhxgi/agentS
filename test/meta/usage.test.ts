import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { MetaRateLimitError } from '../../src/meta/errors.js';
import { UsageGovernor, type UsageSnapshot, parseUsageHeaders } from '../../src/meta/usage.js';
import { loadMetaFixture } from '../helpers/graph-fake.js';

const HEADERS = loadMetaFixture<Record<string, Record<string, string>>>('http/usage-headers.json');
const parse = (name: string) => parseUsageHeaders(new Headers(HEADERS[name]));

const CONFIG = MetaConfigSchema.parse({}).rateLimit;

function snapshot(percent: number, regainAccessMinutes: number | null = null): UsageSnapshot {
  return {
    appPercent: percent,
    businessPercent: null,
    pagePercent: null,
    regainAccessMinutes,
    maxPercent: percent,
  };
}

function governor() {
  const slept: number[] = [];
  const clock = { now: 1_000_000 };
  const instance = new UsageGovernor(CONFIG, {
    now: () => clock.now,
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
  });
  return { instance, slept, clock };
}

describe('parseUsageHeaders', () => {
  it('reads the app header', () => {
    expect(parse('app')).toEqual({
      appPercent: 12,
      businessPercent: null,
      pagePercent: null,
      regainAccessMinutes: null,
      maxPercent: 12,
    });
  });

  it('takes the largest value over all business entries', () => {
    expect(parse('business')).toEqual({
      appPercent: null,
      businessPercent: 96,
      pagePercent: null,
      regainAccessMinutes: 3,
      maxPercent: 96,
    });
  });

  it('reads the page header', () => {
    expect(parse('page')).toMatchObject({ pagePercent: 41, maxPercent: 41 });
  });

  it('gives null fields for malformed headers', () => {
    expect(parse('malformed')).toEqual({
      appPercent: null,
      businessPercent: null,
      pagePercent: null,
      regainAccessMinutes: null,
      maxPercent: 0,
    });
  });

  it('is null without a usage header', () => {
    expect(parseUsageHeaders(new Headers({ 'content-type': 'application/json' }))).toBeNull();
  });
});

describe('UsageGovernor', () => {
  it.each([
    [0, 0],
    [74, 0],
    [75, 0],
    [80, 1250],
    [85, 2500],
    [94, 4750],
    [95, 60_000],
    [100, 60_000],
  ])('waits at %i%% usage: %i ms', async (percent, expected) => {
    const { instance, slept } = governor();
    instance.observe(snapshot(percent));
    await expect(instance.waitBeforeRequest()).resolves.toBe(expected);
    expect(slept).toEqual(expected === 0 ? [] : [expected]);
  });

  it('waits nothing before the first observation', async () => {
    await expect(governor().instance.waitBeforeRequest()).resolves.toBe(0);
  });

  it('waits the time Meta names for regaining access', async () => {
    const { instance } = governor();
    instance.observe(snapshot(100, 3));
    await expect(instance.waitBeforeRequest()).resolves.toBe(180_000);
  });

  it('throws without sleeping when the wait exceeds maxWaitMs', async () => {
    const { instance, slept, clock } = governor();
    instance.observe(snapshot(100, 30));
    await expect(instance.waitBeforeRequest()).rejects.toMatchObject({
      name: 'MetaRateLimitError',
      retryAfterMs: 1_800_000,
    });
    await expect(instance.waitBeforeRequest()).rejects.toBeInstanceOf(MetaRateLimitError);
    expect(slept).toEqual([]);

    // The block ends by itself.
    clock.now += 1_800_000;
    await expect(instance.waitBeforeRequest()).resolves.toBe(0);
  });

  it('counts the time already passed', async () => {
    const { instance, clock } = governor();
    instance.observe(snapshot(95));
    clock.now += 45_000;
    await expect(instance.waitBeforeRequest()).resolves.toBe(15_000);
  });

  it('keeps a block when a response has no readable usage, and lifts it on low usage', async () => {
    const { instance } = governor();
    instance.observe(snapshot(95));
    instance.observe(null);
    instance.observe(parse('malformed'));
    await expect(instance.waitBeforeRequest()).resolves.toBe(60_000);
    instance.observe(snapshot(10));
    await expect(instance.waitBeforeRequest()).resolves.toBe(0);
  });
});
