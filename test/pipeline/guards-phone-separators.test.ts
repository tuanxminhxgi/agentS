// Repro for B-T038-3: phone numbers written with non-breaking spaces or en dashes pass.
import { describe, expect, it } from 'vitest';

import { checkContact } from '../../src/pipeline/guards.js';

const BRIEF = { sourceName: 'Báo Thành Phố' };

describe('contact: phone number with non-ASCII separators', () => {
  it.each([
    ['no-break space U+00A0', ' '],
    ['narrow no-break space U+202F', ' '],
    ['en dash U+2013', '–'],
  ])('finds a phone number separated by %s', (_name, separator) => {
    const phone = ['0912', '345', '678'].join(separator);
    const findings = checkContact(`Liên hệ ${phone} để đặt chỗ.`, BRIEF);
    expect(findings.map((finding) => finding.rule)).toEqual(['contact']);
  });
});
