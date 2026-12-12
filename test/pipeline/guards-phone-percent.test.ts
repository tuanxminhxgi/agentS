// Repro for B-T038-2: a percentage after a phone number hides the phone number.
import { describe, expect, it } from 'vitest';

import { checkContact } from '../../src/pipeline/guards.js';

const BRIEF = { sourceName: 'Báo Thành Phố' };

describe('contact: phone number followed by a percentage', () => {
  it.each(['Liên hệ 0912 345 678 - 50% hôm nay', 'Liên hệ 0912345678 (50%) hôm nay'])(
    'finds the phone number in: %s',
    (text) => {
      expect(checkContact(text, BRIEF).map((finding) => finding.rule)).toEqual(['contact']);
    },
  );
});
