import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'vitest';
import { asPageId } from '../../src/core/ids.js';
import { renderPostImage } from '../../src/pipeline/image/render.js';

const out = path.resolve(import.meta.dirname, '../.output/pipeline/probe');
const headline =
  'Năm 2019, Đà Nẵng đón kỷ lục khách quốc tế dịp lễ, nhiều khách sạn ven biển kín phòng sớm nhất';

it('probe', async () => {
  await mkdir(out, { recursive: true });
  const cases = { caps: headline.toUpperCase(), nfd: headline.normalize('NFD') };
  for (const [name, text] of Object.entries(cases)) {
    await renderPostImage(
      { outputDir: out, size: { width: 1200, height: 630 }, maxBytes: 3_000_000, stock: null, ai: null, aiLabel: 'x' },
      {
        pageKey: asPageId('probe'),
        draftId: name,
        brief: { headline: text, imageTemplate: 'quote-card', background: 'solid', keyFacts: [{ fact: text.slice(0, 130), passage: 'p' }], angle: 'a' },
        branding: { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: '@tinnong.vn' },
        pageName: 'Tin Nóng Đà Nẵng',
      },
    );
  }
});
