import { describe, expect, it } from 'vitest';

import { asPageId, newRunId } from '../../src/core/ids.js';

describe('asPageId', () => {
  it.each(['a', 'tin-bong-da', 'page-01', 'a'.repeat(64)])('accepts %s', (value) => {
    expect(asPageId(value)).toBe(value);
  });

  it.each([
    '',
    'Tin-Bong-Da',
    'tin_bong_da',
    'tin bong da',
    '-tin',
    'tin-',
    'tin--bong',
    'bóng-đá',
    'tin\n',
    'a'.repeat(65),
  ])('rejects %j', (value) => {
    expect(() => asPageId(value)).toThrow(TypeError);
  });
});

describe('newRunId', () => {
  it('encodes the UTC time followed by 6 hex characters', () => {
    expect(newRunId(new Date('2026-01-02T03:04:05.678Z'))).toMatch(
      /^run-20260102-030405-[0-9a-f]{6}$/,
    );
  });

  it('uses the current time by default', () => {
    expect(newRunId()).toMatch(/^run-\d{8}-\d{6}-[0-9a-f]{6}$/);
  });
});
