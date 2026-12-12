// QA edge cases for T-040: what the contract mentions and image.test.ts does not cover.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asPageId } from '../../src/core/ids.js';
import { renderPostImage, type ImageDeps } from '../../src/pipeline/image/render.js';
import type {
  AiImageProvider,
  Attribution,
  BriefContent,
  ImageTemplateId,
  StockBackgroundProvider,
} from '../../src/pipeline/types.js';

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures/pipeline/image');
const LOOK = path.resolve(import.meta.dirname, '../.output/pipeline/qa');
const pageKey = asPageId('tin-nong');
const branding = { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: '@tinnong.vn' };

type BriefPick = Pick<BriefContent, 'headline' | 'imageTemplate' | 'background' | 'keyFacts' | 'angle'>;

function brief(overrides: Partial<BriefPick> = {}): BriefPick {
  return {
    headline: 'Đà Nẵng đón kỷ lục khách quốc tế',
    imageTemplate: 'headline-card',
    background: 'gradient',
    keyFacts: [{ fact: 'Thành phố đón hơn 8 triệu lượt khách.', passage: 'p' }],
    angle: 'Du lịch Đà Nẵng',
    ...overrides,
  };
}

const attribution: Attribution = {
  author: 'An Nguyen',
  authorUrl: 'https://stock.example/an',
  sourceUrl: 'https://stock.example/photo/1',
  license: 'Stock License',
  provider: 'fake-stock',
};

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'agents-image-qa-'));
});
afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function deps(overrides: Partial<ImageDeps> = {}): ImageDeps {
  return {
    outputDir: workDir,
    size: { width: 1080, height: 1080 },
    maxBytes: 3_000_000,
    stock: null,
    ai: null,
    aiLabel: 'x',
    ...overrides,
  };
}

function args(draftId: string, b: BriefPick) {
  return { pageKey, draftId, brief: b, branding, pageName: 'Tin Nóng Đà Nẵng' };
}

function stockOf(bytes: Uint8Array, mime: 'image/jpeg' | 'image/png' = 'image/jpeg'): StockBackgroundProvider {
  return { name: 'fake-stock', find: () => Promise.resolve({ bytes, mime, attribution }) };
}

async function stockJpeg(): Promise<Buffer> {
  const hex = (await readFile(path.join(FIXTURES, 'stock-background.jpg.hex'), 'utf8')).replace(/\s+/g, '');
  return Buffer.from(hex, 'hex');
}

/** Just enough JPEG for a size reader: APP0, DHT (not a frame), then a progressive frame header 640x480. */
const JPEG_640_480 = Buffer.from('ffd8ffe000040000ffc400040000ffc2000b0801e00280010111 00ffd9'.replace(/ /g, ''), 'hex');

describe('stock photo that is broken', () => {
  it.each([
    ['only the JPEG signature', () => Promise.resolve(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))],
    ['a truncated download', async () => (await stockJpeg()).subarray(0, 40)],
  ])('falls back to the gradient for %s', async (_name, load) => {
    const result = await renderPostImage(deps({ stock: stockOf(await load()) }), args('1', brief({ background: 'stock' })));
    expect(result.background).toBe('gradient');
    expect(result.attribution).toBeNull();
  });
});

describe('byte limit', () => {
  it('re-renders once on a solid background when only the richer one is too large', async () => {
    const solid = await renderPostImage(deps(), args('solid', brief({ background: 'solid' })));
    const gradient = await renderPostImage(deps(), args('gradient', brief()));
    expect(gradient.bytes).toBeGreaterThan(solid.bytes);
    const result = await renderPostImage(deps({ maxBytes: solid.bytes }), args('limited', brief()));
    expect(result).toMatchObject({ background: 'solid', bytes: solid.bytes, attribution: null });
  });

  it('drops the stock attribution when the solid re-render replaces the photo', async () => {
    const solid = await renderPostImage(deps(), args('solid', brief({ background: 'solid' })));
    const stock = stockOf(await stockJpeg());
    const withPhoto = await renderPostImage(deps({ stock }), args('photo', brief({ background: 'stock' })));
    // Only meaningful when the photo render really is the heavier one.
    if (withPhoto.bytes <= solid.bytes) return;
    const result = await renderPostImage(deps({ stock, maxBytes: solid.bytes }), args('limited', brief({ background: 'stock' })));
    expect(result).toMatchObject({ background: 'solid', attribution: null });
  });
});

describe('AI image as JPEG', () => {
  const ai: AiImageProvider = {
    name: 'fake-ai',
    generate: () => Promise.resolve({ bytes: JPEG_640_480, mime: 'image/jpeg', provider: 'fake-ai', model: 'm' }),
  };

  it('is written unchanged as .jpg with its own size, replacing an earlier PNG of the draft', async () => {
    await renderPostImage(deps(), args('7', brief()));
    const result = await renderPostImage(deps({ ai }), args('7', brief({ background: 'ai' })));
    expect(result).toMatchObject({ width: 640, height: 480, aiGenerated: true, template: null });
    expect((await readFile(result.path)).equals(JPEG_640_480)).toBe(true);
    expect(await readdir(path.join(workDir, pageKey))).toEqual(['7.jpg']);
  });

  it('is not asked for a brief whose background is not ai', async () => {
    const result = await renderPostImage(deps({ ai }), args('8', brief()));
    expect(result).toMatchObject({ aiGenerated: false, background: 'gradient' });
  });
});

describe('a 90-char headline in capitals is not cut off', () => {
  const headlines = {
    vietnamese: 'NĂM 2019, ĐÀ NẴNG ĐÓN KỶ LỤC KHÁCH QUỐC TẾ DỊP LỄ, NHIỀU KHÁCH SẠN VEN BIỂN KÍN PHÒNG',
    wide: 'MƯỜI NGÔI NHÀ MỚI Ở QUẢNG NGÃI ĐƯỢC TRAO CHO NGƯỜI DÂN MIỀN NÚI SAU MÙA MƯA LŨ LỚN NĂM NAY',
  };
  const templates: ImageTemplateId[] = ['headline-card', 'quote-card'];
  const sizes = [
    { width: 1080, height: 1080 },
    { width: 1200, height: 630 },
  ];

  for (const [name, headline] of Object.entries(headlines)) {
    for (const imageTemplate of templates) {
      for (const size of sizes) {
        it(`${name} ${imageTemplate} ${size.width}x${size.height}: the last word reaches the picture`, async () => {
          const render = async (draftId: string, text: string): Promise<Buffer> => {
            const b = brief({ imageTemplate, headline: text, background: 'solid' });
            return readFile((await renderPostImage(deps({ size }), args(draftId, b))).path);
          };
          const full = await render('a', headline);
          await mkdir(LOOK, { recursive: true });
          await writeFile(path.join(LOOK, `${name}-${imageTemplate}-${size.width}.png`), full);
          // Swap the last word for another one of similar width: a hidden tail would give identical pixels.
          const changed = await render('b', headline.replace(/\S+$/, 'XOX'));
          expect(full.equals(changed)).toBe(false);
        });
      }
    }
  }
});
