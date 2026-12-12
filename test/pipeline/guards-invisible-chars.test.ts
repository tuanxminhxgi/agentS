// Repro for B-T038-4: invisible format characters hide banned words, links and phone numbers.
import { describe, expect, it } from 'vitest';

import { PipelineConfigSchema } from '../../src/core/config/app-schema.js';
import type { PageContentPolicy } from '../../src/core/config/page-schema.js';
import { checkBanned, checkContact, checkLinks } from '../../src/pipeline/guards.js';
import { HOOK_STYLES, POST_FORMATS } from '../../src/pipeline/types.js';

const POLICY: PageContentPolicy = {
  minChars: 300,
  maxChars: 1500,
  hashtags: { max: 3, always: [] },
  links: 'none',
  timelyShare: 0.6,
  formats: [...POST_FORMATS],
  hookStyles: [...HOOK_STYLES],
  sensitivityAllowed: [],
  branding: { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: null },
};
const GUARDS = PipelineConfigSchema.parse({}).guards;
const BRIEF = { sourceName: 'Báo Thành Phố', sourceUrl: 'https://baothanhpho.example/bai' };

const rules = (findings: { rule: string }[]) => findings.map((finding) => finding.rule);

describe.each([
  ['zero-width space U+200B', '​'],
  ['soft hyphen U+00AD', '­'],
])('invisible character: %s', (_name, hidden) => {
  it('does not hide a banned word', () => {
    const text = `Chuyện cờ b${hidden}ạc ở đây.`;
    expect(rules(checkBanned(text, ['cờ bạc'], GUARDS))).toEqual(['banned']);
  });

  it('does not hide a bare domain', () => {
    expect(rules(checkLinks(`Vào abc${hidden}.vn nhé`, POLICY, BRIEF))).toEqual(['links']);
  });

  it('does not hide a phone number', () => {
    const phone = ['0912', '345', '678'].join(hidden);
    expect(rules(checkContact(`Gọi ${phone} nhé.`, BRIEF))).toEqual(['contact']);
  });
});
