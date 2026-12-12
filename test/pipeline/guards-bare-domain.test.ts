// Repro for B-T038-1: bare domains outside a fixed TLD list pass the links guard.
import { describe, expect, it } from 'vitest';

import type { PageContentPolicy } from '../../src/core/config/page-schema.js';
import { checkLinks } from '../../src/pipeline/guards.js';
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
const BRIEF = { sourceName: 'Báo Thành Phố', sourceUrl: 'https://baothanhpho.example/bai' };

describe('links: bare domains with any TLD', () => {
  it.each(['discord.gg/abc', 'youtu.be/xyz', 'abc.cc', 'abc.vip', 'abc.bet', 'abc.win', 'abc.live'])(
    'fails %s with links: none and links: source',
    (domain) => {
      for (const links of ['none', 'source'] as const) {
        const findings = checkLinks(`Vào ${domain} nhé`, { ...POLICY, links }, BRIEF);
        expect(findings.map((finding) => finding.rule)).toEqual(['links']);
      }
    },
  );
});
