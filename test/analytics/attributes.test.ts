import { describe, expect, it } from 'vitest';

import {
  captionChars,
  hourBucket,
  lengthBucket,
  objectiveFor,
  parsePostAttributes,
  planningAttributes,
} from '../../src/analytics/attributes.js';
import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import type { Playbook } from '../../src/pipeline/types.js';

describe('hourBucket', () => {
  it.each([
    ['22:59', 'night'],
    ['23:00', 'morning'],
    ['03:59', 'morning'],
    ['04:00', 'midday'],
    ['06:59', 'midday'],
    ['07:00', 'afternoon'],
    ['10:59', 'afternoon'],
    ['11:00', 'evening'],
    ['14:59', 'evening'],
    ['15:00', 'late'],
    ['16:59', 'late'],
    ['17:00', 'night'],
  ])('%s UTC is %s in Asia/Ho_Chi_Minh', (utc, bucket) => {
    expect(hourBucket(new Date(`2026-03-20T${utc}:00Z`), 'Asia/Ho_Chi_Minh')).toBe(bucket);
  });

  it('uses the zone offset of that date across a DST change', () => {
    // 04:30 UTC is 05:30 in Berlin in winter (+1) and 06:30 in summer (+2).
    expect(hourBucket(new Date('2026-03-28T04:30:00Z'), 'Europe/Berlin')).toBe('night');
    expect(hourBucket(new Date('2026-03-30T04:30:00Z'), 'Europe/Berlin')).toBe('morning');
  });
});

describe('lengthBucket and captionChars', () => {
  it.each([
    [0, 'short'],
    [499, 'short'],
    [500, 'medium'],
    [999, 'medium'],
    [1000, 'long'],
    [null, null],
  ])('%s characters -> %s', (chars, bucket) => {
    expect(lengthBucket(chars)).toBe(bucket);
  });

  it('counts code points of the NFC form', () => {
    const nfc = 'Tiếng Việt 😀'.normalize('NFC');
    const nfd = nfc.normalize('NFD');

    expect(nfd.length).toBeGreaterThan(nfc.length);
    expect(captionChars(nfd)).toBe(captionChars(nfc));
    expect(captionChars(nfc)).toBe(12);
  });

  it('gives a decomposed caption the bucket of its NFC form', () => {
    const caption = 'ế'.repeat(499).normalize('NFD');

    expect(lengthBucket(captionChars(caption))).toBe('short');
  });
});

describe('objectiveFor', () => {
  const app = AppConfigSchema.parse({ analytics: { objective: 'engagement-rate' } });

  it('prefers the profile override', () => {
    expect(objectiveFor(app, { analytics: { objective: 'follower-growth' } })).toBe(
      'follower-growth',
    );
  });

  it('falls back to the app default', () => {
    expect(objectiveFor(app, {})).toBe('engagement-rate');
    expect(objectiveFor(app, { analytics: {} })).toBe('engagement-rate');
  });
});

const playbook = (over: Partial<Playbook> = {}): Playbook => ({
  version: '3',
  timelyShare: 0.6,
  formats: ['explainer'],
  hookStyles: ['question', 'number'],
  imageTemplates: ['headline-card'],
  experiments: [
    { name: 'format-test', arms: ['explainer', 'listicle'] },
    { name: 'hook-test', arms: ['a', 'b'] },
    { name: 'later-test', arms: ['b', 'c'] },
  ],
  notes: [],
  ...over,
});

const pick = (experimentArm: string | null) => ({
  slot: { at: new Date('2026-03-20T00:00:00Z') },
  format: 'explainer' as const,
  hookStyle: 'number' as const,
  imageTemplate: 'headline-card' as const,
  experimentArm,
  article: { timeliness: 'evergreen' as const },
});

describe('planningAttributes', () => {
  it('labels a pick with the first experiment holding its arm', () => {
    const attributes = planningAttributes(pick('b'), playbook(), 'Asia/Ho_Chi_Minh');

    expect(attributes).toEqual({
      v: 1,
      format: 'explainer',
      hookStyle: 'number',
      hourBucket: 'morning',
      imageTemplate: 'headline-card',
      timeliness: 'evergreen',
      experiment: 'hook-test',
      experimentArm: 'b',
      playbookVersion: 3,
    });
    expect(parsePostAttributes(attributes)).toEqual(attributes);
  });

  it('records no experiment without an arm, and no version for the profile playbook', () => {
    const attributes = planningAttributes(pick(null), playbook({ version: null }), 'UTC');

    expect(attributes).toMatchObject({
      experiment: null,
      experimentArm: null,
      playbookVersion: null,
    });
    expect(parsePostAttributes(attributes)).toEqual(attributes);
  });

  it('records neither when no experiment holds the arm', () => {
    expect(planningAttributes(pick('z'), playbook(), 'UTC')).toMatchObject({
      experiment: null,
      experimentArm: null,
    });
  });
});

describe('parsePostAttributes', () => {
  const valid = planningAttributes(pick('b'), playbook(), 'UTC');

  it.each([
    ['an empty object', {}],
    ['an unknown v', { ...valid, v: 2 }],
    ['a wrong type', { ...valid, playbookVersion: '3' }],
    ['an unknown format', { ...valid, format: 'poem' }],
    ['null', null],
    ['a string', 'x'],
    ['an array', []],
  ])('returns null for %s', (_name, value) => {
    expect(parsePostAttributes(value)).toBeNull();
  });
});
