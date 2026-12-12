// QA repro for B-T040-2: a stock photo that keeps its header but loses its pixel data.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asPageId } from '../../src/core/ids.js';
import { renderPostImage } from '../../src/pipeline/image/render.js';

const FIXTURE = path.resolve(import.meta.dirname, '../fixtures/pipeline/image/stock-background.jpg.hex');

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'agents-image-truncated-'));
});
afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function stockJpeg(): Promise<Buffer> {
  return Buffer.from((await readFile(FIXTURE, 'utf8')).replace(/\s+/g, ''), 'hex');
}

function renderWith(photo: Uint8Array) {
  return renderPostImage(
    {
      outputDir: workDir,
      size: { width: 1080, height: 1080 },
      maxBytes: 3_000_000,
      stock: {
        name: 'fake-stock',
        find: () =>
          Promise.resolve({
            bytes: photo,
            mime: 'image/jpeg' as const,
            attribution: {
              author: 'An Nguyen',
              authorUrl: 'https://stock.example/an',
              sourceUrl: 'https://stock.example/photo/1',
              license: 'Stock License',
              provider: 'fake-stock',
            },
          }),
      },
      ai: null,
      aiLabel: 'x',
    },
    {
      pageKey: asPageId('tin-nong'),
      draftId: '1',
      brief: {
        headline: 'Đà Nẵng đón kỷ lục khách quốc tế',
        imageTemplate: 'headline-card',
        background: 'stock',
        keyFacts: [{ fact: 'Thành phố đón hơn 8 triệu lượt khách.', passage: 'p' }],
        angle: 'Du lịch Đà Nẵng',
      },
      branding: { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: '@tinnong.vn' },
      pageName: 'Tin Nóng Đà Nẵng',
    },
  );
}

/** RGB of one pixel inside the padding, where only the background shows. */
async function cornerPixel(file: string): Promise<number[]> {
  const png = await readFile(file);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080"><image width="1080" height="1080" href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
  const start = (5 * 1080 + 5) * 4;
  return [...new Resvg(svg).render().pixels.subarray(start, start + 3)];
}

// The fixture photo is grey, the branding primary under the overlay is blue: the corner tells them apart.
const isGrey = ([r, , b]: number[]): boolean => Math.abs((r as number) - (b as number)) < 10;

describe('stock photo cut off after its header', () => {
  it('control: the whole photo is visible', async () => {
    const result = await renderWith(await stockJpeg());
    expect(result.background).toBe('stock');
    expect(isGrey(await cornerPixel(result.path))).toBe(true);
  });

  it.each([
    ['after the frame header', 'ffc4'],
    ['before the pixel data', 'ffda'],
  ])('never credits a photo that is not in the picture: cut %s', async (_name, marker) => {
    const whole = await stockJpeg();
    const result = await renderWith(whole.subarray(0, whole.indexOf(Buffer.from(marker, 'hex'))));
    // Either the photo is really shown, or the result says gradient and credits nobody.
    if (result.background === 'stock') {
      const corner = await cornerPixel(result.path);
      const seen = `background=stock attribution=${result.attribution?.provider} corner rgb=${corner.join(',')}`;
      expect(isGrey(corner), seen).toBe(true);
    } else {
      expect(result).toMatchObject({ background: 'gradient', attribution: null });
    }
  });
});
