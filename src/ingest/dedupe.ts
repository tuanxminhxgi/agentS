// Near-duplicate detection: 64-bit simhash over word shingles. Pure functions, no I/O.

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const BITS = 64;
const FINGERPRINT = /^[0-9a-f]{16}$/i;

export function normalizeForFingerprint(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function fnv1a64(value: string): bigint {
  let hash = FNV_OFFSET;
  for (const byte of Buffer.from(value, 'utf8')) {
    hash = BigInt.asUintN(BITS, (hash ^ BigInt(byte)) * FNV_PRIME);
  }
  return hash;
}

/** A text shorter than one shingle is hashed as a single shingle. */
export function simhash64(text: string, opts: { shingleWords: number }): string {
  const words = normalizeForFingerprint(text).split(' ');
  const count = Math.max(1, words.length - opts.shingleWords + 1);
  const votes = new Array<number>(BITS).fill(0);

  for (let start = 0; start < count; start += 1) {
    const hash = fnv1a64(words.slice(start, start + opts.shingleWords).join(' '));
    for (let bit = 0; bit < BITS; bit += 1) {
      votes[bit] = (votes[bit] ?? 0) + ((hash >> BigInt(bit)) & 1n ? 1 : -1);
    }
  }

  let fingerprint = 0n;
  votes.forEach((vote, bit) => {
    if (vote > 0) fingerprint |= 1n << BigInt(bit);
  });
  return fingerprint.toString(16).padStart(16, '0');
}

export function hammingDistance(a: string, b: string): number {
  if (!FINGERPRINT.test(a) || !FINGERPRINT.test(b)) {
    throw new TypeError('a fingerprint must be 16 hex characters');
  }
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let distance = 0;
  while (diff > 0n) {
    diff &= diff - 1n;
    distance += 1;
  }
  return distance;
}

/** Closest stored fingerprint within `maxDistance`; malformed stored values are skipped. */
export function findNearDuplicate(
  fingerprint: string,
  existing: ReadonlyArray<{ id: string; fingerprint: string }>,
  maxDistance: number,
): { id: string; distance: number } | null {
  let best: { id: string; distance: number } | null = null;
  for (const entry of existing) {
    if (!FINGERPRINT.test(entry.fingerprint)) continue;
    const distance = hammingDistance(fingerprint, entry.fingerprint);
    if (distance <= maxDistance && (best === null || distance < best.distance)) {
      best = { id: entry.id, distance };
    }
  }
  return best;
}
