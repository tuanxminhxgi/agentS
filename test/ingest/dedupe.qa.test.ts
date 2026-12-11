// QA edge cases for T-027. Expected hashes come from an independent FNV-1a 64 below.
import { describe, expect, it } from 'vitest';
import {
  findNearDuplicate,
  hammingDistance,
  normalizeForFingerprint,
  simhash64,
} from '../../src/ingest/dedupe.js';

const fnv = (value: string): bigint =>
  [...new TextEncoder().encode(value)].reduce(
    (hash, byte) => ((hash ^ BigInt(byte)) * 1099511628211n) % (1n << 64n),
    14695981039346656037n,
  );

const hex = (value: bigint): string => value.toString(16).padStart(16, '0');
const print = (text: string, shingleWords = 4): string => simhash64(text, { shingleWords });

describe('normalizeForFingerprint edge cases', () => {
  it('returns an empty string for empty, blank and punctuation-only input', () => {
    for (const text of ['', ' \n\t ', '... !!! — “” + = $ ₫']) {
      expect(normalizeForFingerprint(text)).toBe('');
    }
  });

  it('turns punctuation inside words into a space and treats non-breaking spaces as spaces', () => {
    expect(normalizeForFingerprint('TP.HCM tăng—giảm　nhẹ…')).toBe(
      'tp hcm tăng giảm nhẹ',
    );
  });

  it('returns NFC output that is stable when normalised again', () => {
    const once = normalizeForFingerprint('H̱ İstanbul ĐƯỜNG PHỐ'.normalize('NFD'));
    expect(once).toBe(once.normalize('NFC'));
    expect(normalizeForFingerprint(once)).toBe(once);
  });
});

describe('simhash64 shingling and voting', () => {
  it('hashes exactly shingleWords words as one shingle over UTF-8 bytes', () => {
    expect(print('Đường phố ngập sâu')).toBe(hex(fnv('đường phố ngập sâu')));
  });

  it('hashes a Vietnamese text shorter than one shingle as a single shingle', () => {
    expect(print('Ngập, sâu!')).toBe(hex(fnv('ngập sâu')));
  });

  it('clears a bit on a tied vote (two shingles give the AND of both hashes)', () => {
    expect(print('một hai ba bốn năm')).toBe(
      hex(fnv('một hai ba bốn') & fnv('hai ba bốn năm')),
    );
  });

  it('takes the bit-wise majority of three shingles', () => {
    const [a, b, c] = [fnv('a b'), fnv('b c'), fnv('c d')] as const;
    expect(print('a b c d', 2)).toBe(hex((a & b) | (a & c) | (b & c)));
  });

  it('zero-pads a fingerprint with leading zero nibbles to 16 chars', () => {
    const words = Array.from({ length: 500 }, (_, i) => `w${i}`);
    const small = words.find((word) => fnv(word) < 1n << 60n);
    expect(small).toBeDefined();
    expect(print(small ?? '')).toBe(hex(fnv(small ?? '')));
    expect(print(small ?? '')).toMatch(/^0[0-9a-f]{15}$/);
  });
});

describe('hammingDistance edge cases', () => {
  it('is symmetric, zero for the same value in another case, and reaches the top bit', () => {
    expect(hammingDistance('ABCDEF0123456789', 'abcdef0123456789')).toBe(0);
    expect(hammingDistance('8000000000000000', '0000000000000000')).toBe(1);
    expect(hammingDistance('0000000000000000', '8000000000000000')).toBe(1);
  });

  it.each(['0x00000000000000', ' 000000000000000', '000000000000000\n', '0000000000000000\n'])(
    'rejects %j',
    (bad) => {
      expect(() => hammingDistance(bad, '0000000000000000')).toThrow(TypeError);
    },
  );
});

describe('findNearDuplicate limits', () => {
  const target = '0000000000000000';

  it('includes a match exactly at the limit and excludes one bit beyond it', () => {
    const existing = [{ id: 'three', fingerprint: '0000000000000007' }];
    expect(findNearDuplicate(target, existing, 3)).toEqual({ id: 'three', distance: 3 });
    expect(findNearDuplicate(target, existing, 2)).toBeNull();
  });

  it('finds an exact match at limit 0 and keeps the first of two equal distances', () => {
    const existing = [
      { id: 'first', fingerprint: target },
      { id: 'second', fingerprint: target },
    ];
    expect(findNearDuplicate(target, existing, 0)).toEqual({ id: 'first', distance: 0 });
  });

  it('returns null when every stored value is malformed', () => {
    const existing = [
      { id: 'empty', fingerprint: '' },
      { id: 'long', fingerprint: '00000000000000000' },
    ];
    expect(findNearDuplicate(target, existing, 64)).toBeNull();
  });
});
