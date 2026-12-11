import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  findNearDuplicate,
  hammingDistance,
  normalizeForFingerprint,
  simhash64,
} from '../../src/ingest/dedupe.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/ingest/dedupe/${name}`, import.meta.url), 'utf8');

const fingerprint = (text: string): string => simhash64(text, { shingleWords: 4 });

const storyA = fixture('story-a.txt');
const printA = fingerprint(storyA);

describe('normalizeForFingerprint', () => {
  it('lower-cases, drops punctuation and symbols and collapses whitespace', () => {
    expect(normalizeForFingerprint('  Giá VÀNG: tăng +5%,\n\t"kỷ lục"!  ')).toBe(
      'giá vàng tăng 5 kỷ lục',
    );
  });

  it('keeps diacritics and composes decomposed input', () => {
    expect(normalizeForFingerprint('đã')).not.toBe(normalizeForFingerprint('da'));
    expect(normalizeForFingerprint('Đã'.normalize('NFD'))).toBe('đã'.normalize('NFC'));
  });
});

describe('simhash64', () => {
  it('returns the same 16 lower-case hex chars on every call', () => {
    expect(printA).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprint(storyA)).toBe(printA);
  });

  it('ignores changes of case, whitespace and punctuation', () => {
    const restyled = storyA.toUpperCase().replaceAll(' ', ' ,  \n- ').normalize('NFD');
    expect(hammingDistance(printA, fingerprint(restyled))).toBe(0);
  });

  it('fingerprints a text shorter than one shingle with FNV-1a 64', () => {
    // With a single shingle the simhash is that shingle's hash (published FNV-1a test vectors).
    expect(fingerprint('a')).toBe('af63dc4c8601ec8c');
    expect(fingerprint('foobar')).toBe('85944171f73967e8');
    expect(fingerprint('')).toBe('cbf29ce484222325');
  });

  it('keeps a syndicated copy close (measured 4; the default limit 3 misses it)', () => {
    const copy = fingerprint(fixture('story-a-syndicated.txt'));
    expect(hammingDistance(printA, copy)).toBeLessThanOrEqual(4);
  });

  it('separates another story on the same topic', () => {
    expect(hammingDistance(printA, fingerprint(fixture('story-b.txt')))).toBeGreaterThan(6);
  });
});

describe('hammingDistance', () => {
  it('counts differing bits', () => {
    expect(hammingDistance('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingDistance('000000000000000F', '0000000000000005')).toBe(2);
  });

  it.each(['', 'abc', '00000000000000000', '000000000000000g'])('rejects %j', (bad) => {
    expect(() => hammingDistance(bad, '0000000000000000')).toThrow(TypeError);
    expect(() => hammingDistance('0000000000000000', bad)).toThrow(TypeError);
  });
});

describe('findNearDuplicate', () => {
  const target = '0000000000000000';
  const existing = [
    { id: 'bad', fingerprint: 'not-a-fingerprint' },
    { id: 'three', fingerprint: '0000000000000007' },
    { id: 'one', fingerprint: '0000000000000001' },
    { id: 'far', fingerprint: 'ffffffffffffffff' },
  ];

  it('returns the closest match within the limit, skipping malformed entries', () => {
    expect(findNearDuplicate(target, existing, 3)).toEqual({ id: 'one', distance: 1 });
  });

  it('returns null when nothing is close enough', () => {
    expect(findNearDuplicate(target, existing, 0)).toBeNull();
    expect(findNearDuplicate(target, [], 3)).toBeNull();
  });
});
