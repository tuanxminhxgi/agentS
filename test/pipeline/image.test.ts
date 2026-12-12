import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';
import { afterEach, describe, expect, it } from 'vitest';
import { asPageId } from '../../src/core/ids.js';
import {
  createAiProvider,
  createStockProvider,
} from '../../src/pipeline/image/backgrounds.js';
import { pngSize, sniffImage } from '../../src/pipeline/image/png.js';
import {
  ImageTemplateError,
  ImageTooLargeError,
  renderPostImage,
  type ImageDeps,
} from '../../src/pipeline/image/render.js';
import { estimateLines, fitFontSize } from '../../src/pipeline/image/templates.js';
import type {
  AiImage,
  AiImageProvider,
  Attribution,
  BackgroundImage,
  BriefContent,
  ImageTemplateId,
  StockBackgroundProvider,
} from '../../src/pipeline/types.js';

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures/pipeline/image');
const MANUAL_OUTPUT = path.resolve(import.meta.dirname, '../.output/pipeline/image');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const pageKey = asPageId('tin-nong');
const branding = { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: '@tinnong.vn' };
const LONG_HEADLINE =
  'Năm 2019, Đà Nẵng đón kỷ lục khách quốc tế dịp lễ, nhiều khách sạn ven biển kín phòng sớm nhất';

type BriefPick = Pick<BriefContent, 'headline' | 'imageTemplate' | 'background' | 'keyFacts' | 'angle'>;

function brief(overrides: Partial<BriefPick> = {}): BriefPick {
  return {
    headline: 'Năm 2019, Đà Nẵng đón kỷ lục khách quốc tế',
    imageTemplate: 'headline-card',
    background: 'gradient',
    keyFacts: [{ fact: 'Thành phố đón hơn 8 triệu lượt khách trong năm.', passage: 'hơn 8 triệu lượt khách' }],
    angle: 'Du lịch Đà Nẵng bứt phá',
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

async function stockJpeg(): Promise<Uint8Array> {
  const hex = (await readFile(path.join(FIXTURES, 'stock-background.jpg.hex'), 'utf8')).replace(/\s+/g, '');
  return Buffer.from(hex, 'hex');
}

/** A PNG with a tEXt chunk, like the provenance metadata a real image generator embeds. */
async function aiPngWithMetadata(): Promise<Buffer> {
  const svg = await readFile(path.join(FIXTURES, 'ai-source.svg'), 'utf8');
  const png = new Resvg(svg).render().asPng();
  const data = Buffer.from('Software\0fake-image-model 1.0 (AI generated)', 'latin1');
  const type = Buffer.from('tEXt', 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  const ihdrEnd = 8 + 4 + 4 + 13 + 4;
  return Buffer.concat([png.subarray(0, ihdrEnd), length, type, data, crc, png.subarray(ihdrEnd)]);
}

let workDir: string;
let calls = 0;

function deps(overrides: Partial<ImageDeps> = {}): ImageDeps {
  return {
    outputDir: workDir,
    size: { width: 1080, height: 1080 },
    maxBytes: 3_000_000,
    stock: null,
    ai: null,
    aiLabel: 'Ảnh minh họa được tạo bằng AI.',
    ...overrides,
  };
}

async function filesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Keep the renders where a person can open them (the manual check of the task). */
async function keepForManualCheck(file: string, name: string): Promise<void> {
  await mkdir(MANUAL_OUTPUT, { recursive: true });
  await copyFile(file, path.join(MANUAL_OUTPUT, name));
}

type Region = { left: number; top: number; right: number; bottom: number };

const decoded = new Map<string, { width: number; pixels: Buffer }>();

async function decode(file: string): Promise<{ width: number; pixels: Buffer }> {
  const known = decoded.get(file);
  if (known) return known;
  const png = await readFile(file);
  const { width, height } = pngSize(png);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
  const image = { width, pixels: new Resvg(svg).render().pixels };
  decoded.set(file, image);
  return image;
}

/** Pixels close to white (the text colour) inside a region. The backgrounds used here are never near white. */
async function textPixels(file: string, region: Region): Promise<number> {
  const { width, pixels } = await decode(file);
  let count = 0;
  for (let y = region.top; y < region.bottom; y += 1) {
    for (let x = region.left; x < region.right; x += 1) {
      const i = (y * width + x) * 4;
      if ([0, 1, 2].every((c) => (pixels[i + c] as number) > 225)) count += 1;
    }
  }
  return count;
}

/** The text stays inside the padding, and both the headline and the footer are drawn. */
async function expectReadableText(file: string): Promise<void> {
  const { width, height } = pngSize(await readFile(file));
  const pad = Math.round(Math.min(width, height) * 0.07);
  const footerTop = height - pad - Math.round(Math.min(width, height) * 0.06);
  expect(await textPixels(file, { left: width - pad, top: 0, right: width, bottom: height })).toBe(0);
  expect(await textPixels(file, { left: 0, top: height - pad, right: width, bottom: height })).toBe(0);
  expect(await textPixels(file, { left: pad, top: pad, right: width - pad, bottom: footerTop })).toBeGreaterThan(500);
  // Page name on the left of the footer, handle on the right.
  expect(await textPixels(file, { left: pad, top: footerTop, right: width / 2, bottom: height - pad })).toBeGreaterThan(100);
  expect(await textPixels(file, { left: width / 2, top: footerTop, right: width - pad, bottom: height - pad })).toBeGreaterThan(100);
}

afterEach(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

async function freshDir(): Promise<void> {
  workDir = await mkdtemp(path.join(tmpdir(), 'agents-image-'));
}

describe('renderPostImage - templates', () => {
  for (const template of ['headline-card', 'quote-card'] as const satisfies readonly ImageTemplateId[]) {
    it(`${template} renders a PNG at the configured size under the byte limit`, async () => {
      await freshDir();
      const result = await renderPostImage(deps(), {
        pageKey,
        draftId: '17',
        brief: brief({ imageTemplate: template, headline: LONG_HEADLINE }),
        branding,
        pageName: 'Tin Nóng Đà Nẵng',
      });
      const bytes = await readFile(result.path);
      expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
      expect(pngSize(bytes)).toEqual({ width: 1080, height: 1080 });
      expect(bytes.length).toBeLessThanOrEqual(3_000_000);
      expect(result).toMatchObject({
        width: 1080,
        height: 1080,
        bytes: bytes.length,
        template,
        background: 'gradient',
        attribution: null,
        aiGenerated: false,
      });
      await keepForManualCheck(result.path, `${template}-1080.png`);
      await expectReadableText(result.path);
    });

    it(`${template} renders at 1200x630`, async () => {
      await freshDir();
      const result = await renderPostImage(deps({ size: { width: 1200, height: 630 } }), {
        pageKey,
        draftId: '18',
        brief: brief({ imageTemplate: template, headline: LONG_HEADLINE }),
        branding,
        pageName: 'Tin Nóng Đà Nẵng',
      });
      expect(pngSize(await readFile(result.path))).toEqual({ width: 1200, height: 630 });
      expect(result).toMatchObject({ width: 1200, height: 630 });
      await keepForManualCheck(result.path, `${template}-1200x630.png`);
      await expectReadableText(result.path);
    });
  }

  it('renders a solid background and a handle-less page', async () => {
    await freshDir();
    const result = await renderPostImage(deps(), {
      pageKey,
      draftId: '19',
      brief: brief({ background: 'solid' }),
      branding: { ...branding, handle: null },
      pageName: 'Tin Nóng',
    });
    expect(result.background).toBe('solid');
    expect(pngSize(await readFile(result.path))).toEqual({ width: 1080, height: 1080 });
  });

  it('renders decomposed (NFD) Vietnamese exactly like composed text', async () => {
    await freshDir();
    const render = async (draftId: string, form: 'NFC' | 'NFD') => {
      const result = await renderPostImage(deps(), {
        pageKey,
        draftId,
        brief: brief({
          imageTemplate: 'quote-card',
          headline: LONG_HEADLINE.normalize(form),
          keyFacts: [{ fact: 'Thành phố đón khách sớm nhất.'.normalize(form), passage: 'p' }],
        }),
        branding: { ...branding, handle: '@đànẵng'.normalize(form) },
        pageName: 'Tin Nóng Đà Nẵng'.normalize(form),
      });
      return readFile(result.path);
    };
    expect((await render('23', 'NFD')).equals(await render('24', 'NFC'))).toBe(true);
  });

  it('does not cut the stacked accents off capitals on the first line', async () => {
    await freshDir();
    const result = await renderPostImage(deps(), {
      pageKey,
      draftId: '25',
      brief: brief({ background: 'solid', headline: 'ẴỂỖẤỒẰỄỔ ẴỂỖẤỒẰỄỔ' }),
      branding,
      pageName: 'Tin Nóng',
    });
    // Two identical lines: whatever the second one draws, the first one must draw too.
    const rows: number[] = [];
    for (let y = 120; y < 920; y += 1) {
      rows.push(await textPixels(result.path, { left: 0, top: y, right: 1080, bottom: y + 1 }));
    }
    const inked = rows.slice(rows.findIndex((n) => n > 0), rows.findLastIndex((n) => n > 0) + 1);
    const sum = (part: number[]): number => part.reduce((a, b) => a + b, 0);
    const half = Math.floor(inked.length / 2);
    const first = sum(inked.slice(0, half));
    const second = sum(inked.slice(half));
    expect(second).toBeGreaterThan(1000);
    expect(Math.abs(first - second) / second).toBeLessThan(0.01);
  });

  it('steps the font size down for a long headline', () => {
    const box = { width: 936, height: 700 };
    const limits = { max: 108, min: 38 };
    const long = 'Đà Nẵng đón kỷ lục khách quốc tế dịp lễ, nhiều khách sạn ven biển kín phòng sớm nhất cả nước từ năm ngoái';
    expect(long.length).toBeGreaterThan(90);
    const shortSize = fitFontSize('Đà Nẵng đón kỷ lục khách', box, limits);
    const longSize = fitFontSize(long, box, limits);
    expect(shortSize).toBe(108);
    expect(longSize).toBeLessThan(shortSize);
    expect(longSize).toBeGreaterThanOrEqual(limits.min);
    expect(estimateLines(long, longSize, box.width) * longSize * 1.25).toBeLessThanOrEqual(box.height);
  });

  it('rejects an unknown template naming the page and the template', async () => {
    await freshDir();
    const promise = renderPostImage(deps(), {
      pageKey,
      draftId: '20',
      brief: brief({ imageTemplate: 'poster' as ImageTemplateId }),
      branding,
      pageName: 'Tin Nóng',
    });
    await expect(promise).rejects.toBeInstanceOf(ImageTemplateError);
    await expect(promise).rejects.toThrow(/tin-nong.*poster/);
  });

  it('throws ImageTooLargeError and leaves no file when the limit is too small', async () => {
    await freshDir();
    await expect(
      renderPostImage(deps({ maxBytes: 1000 }), {
        pageKey,
        draftId: '21',
        brief: brief(),
        branding,
        pageName: 'Tin Nóng',
      }),
    ).rejects.toBeInstanceOf(ImageTooLargeError);
    expect(await filesIn(path.join(workDir, pageKey))).toEqual([]);
  });

  it('writes <outputDir>/<pageKey>/<draftId>.png and overwrites on a second render', async () => {
    await freshDir();
    const args = { pageKey, draftId: '22', brief: brief(), branding, pageName: 'Tin Nóng' };
    const first = await renderPostImage(deps(), args);
    const second = await renderPostImage(deps(), args);
    expect(first.path).toBe(path.join(workDir, 'tin-nong', '22.png'));
    expect(second.path).toBe(first.path);
    expect(await filesIn(path.join(workDir, 'tin-nong'))).toEqual(['22.png']);
  });

  it('refuses a draft id that could leave the output directory', async () => {
    await freshDir();
    for (const draftId of ['../escape', 'a/b', '', '1.png']) {
      await expect(
        renderPostImage(deps(), { pageKey, draftId, brief: brief(), branding, pageName: 'x' }),
      ).rejects.toThrow(/unsafe draftId/);
    }
  });
});

describe('renderPostImage - stock background', () => {
  function stockProvider(find: StockBackgroundProvider['find']): StockBackgroundProvider {
    return { name: 'fake-stock', find };
  }

  it('uses the stock photo and passes its attribution through', async () => {
    await freshDir();
    const bytes = await stockJpeg();
    expect(sniffImage(bytes)).toBe('image/jpeg');
    const queries: string[] = [];
    const stock = stockProvider((query): Promise<BackgroundImage | null> => {
      queries.push(query);
      return Promise.resolve({ bytes, mime: 'image/jpeg', attribution });
    });
    const result = await renderPostImage(deps({ stock }), {
      pageKey,
      draftId: '30',
      brief: brief({ background: 'stock' }),
      branding,
      pageName: 'Tin Nóng',
    });
    expect(queries).toEqual(['Du lịch Đà Nẵng bứt phá']);
    expect(result.background).toBe('stock');
    expect(result.attribution).toEqual(attribution);
    expect(pngSize(await readFile(result.path))).toEqual({ width: 1080, height: 1080 });
    await keepForManualCheck(result.path, 'headline-card-stock.png');
    await expectReadableText(result.path);
  });

  it.each([
    ['returns null', () => Promise.resolve(null)],
    ['throws', () => Promise.reject(new Error('stock API down'))],
    ['returns bytes that are not an image', () =>
      Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), mime: 'image/jpeg' as const, attribution })],
  ])('falls back to the gradient when the provider %s', async (_name, find) => {
    await freshDir();
    const result = await renderPostImage(deps({ stock: stockProvider(find) }), {
      pageKey,
      draftId: '31',
      brief: brief({ background: 'stock' }),
      branding,
      pageName: 'Tin Nóng',
    });
    expect(result.background).toBe('gradient');
    expect(result.attribution).toBeNull();
  });

  it.each([
    ['before the pixel data', (whole: Buffer) => whole.indexOf(Buffer.from('ffda', 'hex'))],
    ['halfway through the pixel data', (whole: Buffer) => (whole.indexOf(Buffer.from('ffda', 'hex')) + whole.length) >> 1],
  ])('falls back to the gradient for a JPEG cut off %s', async (_name, end) => {
    await freshDir();
    const whole = Buffer.from(await stockJpeg());
    const bytes = whole.subarray(0, end(whole));
    const stock = stockProvider(() => Promise.resolve({ bytes, mime: 'image/jpeg', attribution }));
    const result = await renderPostImage(deps({ stock }), {
      pageKey,
      draftId: '33',
      brief: brief({ background: 'stock' }),
      branding,
      pageName: 'Tin Nóng',
    });
    expect(result).toMatchObject({ background: 'gradient', attribution: null });
  });

  it('falls back to the gradient when no stock provider is configured', async () => {
    await freshDir();
    const result = await renderPostImage(deps(), {
      pageKey,
      draftId: '32',
      brief: brief({ background: 'stock' }),
      branding,
      pageName: 'Tin Nóng',
    });
    expect(result.background).toBe('gradient');
  });
});

describe('renderPostImage - AI image', () => {
  function aiProvider(image: AiImage): AiImageProvider {
    return {
      name: 'fake-ai',
      generate: () => {
        calls += 1;
        return Promise.resolve(image);
      },
    };
  }

  it("writes the provider's bytes unchanged, metadata chunk included", async () => {
    await freshDir();
    const bytes = await aiPngWithMetadata();
    expect(bytes.includes(Buffer.from('tEXt'))).toBe(true);
    const result = await renderPostImage(
      deps({ ai: aiProvider({ bytes, mime: 'image/png', provider: 'fake-ai', model: 'fake-1' }) }),
      { pageKey, draftId: '40', brief: brief({ background: 'ai' }), branding, pageName: 'Tin Nóng' },
    );
    const written = await readFile(result.path);
    expect(written.equals(bytes)).toBe(true);
    expect(written.includes(Buffer.from('fake-image-model 1.0'))).toBe(true);
    expect(result).toMatchObject({
      template: null,
      background: 'ai',
      attribution: null,
      aiGenerated: true,
      width: 64,
      height: 64,
      bytes: bytes.length,
    });
    expect(path.basename(result.path)).toBe('40.png');
  });

  it('rejects bytes that are not an image, and an image over the limit', async () => {
    await freshDir();
    const args = { pageKey, draftId: '41', brief: brief({ background: 'ai' }), branding, pageName: 'Tin Nóng' };
    await expect(
      renderPostImage(deps({ ai: aiProvider({ bytes: new Uint8Array([9, 9, 9]), mime: 'image/png', provider: 'p', model: 'm' }) }), args),
    ).rejects.toThrow(/neither PNG nor JPEG/);
    const bytes = await aiPngWithMetadata();
    await expect(
      renderPostImage(deps({ maxBytes: 100, ai: aiProvider({ bytes, mime: 'image/png', provider: 'p', model: 'm' }) }), args),
    ).rejects.toBeInstanceOf(ImageTooLargeError);
    expect(await filesIn(path.join(workDir, pageKey))).toEqual([]);
  });

  it('never calls an AI provider when the configured provider is none', async () => {
    await freshDir();
    const before = calls;
    const ai = createAiProvider({ provider: 'none', label: 'x' }, {});
    expect(ai).toBeNull();
    const result = await renderPostImage(deps({ ai }), {
      pageKey,
      draftId: '42',
      brief: brief({ background: 'ai' }),
      branding,
      pageName: 'Tin Nóng',
    });
    expect(calls).toBe(before);
    expect(result).toMatchObject({ aiGenerated: false, background: 'gradient', template: 'headline-card' });
  });
});

describe('provider factories and png helpers', () => {
  const stockDeps = { fetch: (() => Promise.reject(new Error('no network'))) as typeof fetch, env: {} };

  it('createStockProvider: none -> null, real providers are not built yet', () => {
    expect(createStockProvider({ provider: 'none' }, stockDeps)).toBeNull();
    expect(() => createStockProvider({ provider: 'pexels' }, stockDeps)).toThrow(
      'stock provider pexels is not implemented yet (T-041)',
    );
    expect(() => createStockProvider({ provider: 'unsplash' }, stockDeps)).toThrow(
      'stock provider unsplash is not implemented yet (T-041)',
    );
  });

  it('createAiProvider: fake needs deps.fake', () => {
    const fake: AiImageProvider = { name: 'fake', generate: () => Promise.reject(new Error('unused')) };
    expect(() => createAiProvider({ provider: 'fake', label: 'x' }, {})).toThrow(/deps\.fake/);
    expect(createAiProvider({ provider: 'fake', label: 'x' }, { fake })).toBe(fake);
  });

  it('sniffImage and pngSize read the magic bytes', async () => {
    const png = await aiPngWithMetadata();
    expect(sniffImage(png)).toBe('image/png');
    expect(sniffImage(await stockJpeg())).toBe('image/jpeg');
    expect(sniffImage(new Uint8Array([0, 1, 2, 3]))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
    expect(pngSize(png)).toEqual({ width: 64, height: 64 });
    expect(() => pngSize(new Uint8Array([1, 2, 3]))).toThrow(/not a PNG/);
    expect(() => pngSize(PNG_SIGNATURE)).toThrow(/not a PNG/);
  });
});
