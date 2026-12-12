import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asPageId } from '../../src/core/ids.js';
import { createLogger, type Logger } from '../../src/core/logger.js';
import { renderPostImage, type ImageDeps } from '../../src/pipeline/image/render.js';
import { createPexelsProvider } from '../../src/pipeline/image/stock.js';

const API_KEY = 'qa-pexels-key-abcdef';
const SIZE = { width: 1080, height: 1080 };
const PHOTO = {
  width: 1080,
  height: 1080,
  url: 'https://www.pexels.com/photo/qa-1/',
  photographer: 'Dung Pham',
  photographer_url: 'https://www.pexels.com/@dung',
  src: { large2x: 'https://images.pexels.com/photos/1/a.jpeg' },
};

async function jpeg(): Promise<Uint8Array<ArrayBuffer>> {
  const file = path.resolve(import.meta.dirname, '../fixtures/pipeline/image/stock-background.jpg.hex');
  return new Uint8Array(Buffer.from((await readFile(file, 'utf8')).replace(/\s+/g, ''), 'hex'));
}

function fakeFetch(search: () => Response, image: (init: RequestInit) => Response): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fake = ((url: string, init: RequestInit = {}) => {
    urls.push(url);
    return Promise.resolve(url.startsWith('https://api.pexels.com/') ? search() : image(init));
  }) as typeof fetch;
  return { fetch: fake, urls };
}

const found = (...photos: unknown[]) => (): Response => Response.json({ photos });

function capture(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({ level: 'info', env: {}, destination: { write: (line) => void lines.push(line) } });
  return { logger, lines };
}

describe('createPexelsProvider edge cases (QA)', () => {
  it('skips junk entries and accepts a photo exactly as large as the image', async () => {
    const bytes = await jpeg();
    const { fetch } = fakeFetch(
      found(null, 'junk', 7, {}, { ...PHOTO, src: null }, { ...PHOTO, height: 1079 }, PHOTO),
      () => new Response(bytes),
    );
    for (let index = 0; index < 10; index += 1) {
      const image = await createPexelsProvider({ fetch, apiKey: API_KEY }).find(`seed ${index}`, SIZE);
      expect(image?.attribution.author).toBe('Dung Pham');
    }
  });

  it('gives authorUrl null when the photo has no photographer_url', async () => {
    const bytes = await jpeg();
    for (const photographer_url of [undefined, null, '']) {
      const { fetch } = fakeFetch(found({ ...PHOTO, photographer_url }), () => new Response(bytes));
      const image = await createPexelsProvider({ fetch, apiKey: API_KEY }).find('q', SIZE);
      expect(image?.attribution.authorUrl).toBeNull();
    }
  });

  it('reports image/png for PNG bytes, whatever the server claims', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const { fetch } = fakeFetch(found(PHOTO), () => new Response(png, { headers: { 'content-type': 'image/jpeg' } }));
    expect((await createPexelsProvider({ fetch, apiKey: API_KEY }).find('q', SIZE))?.mime).toBe('image/png');
  });

  it('encodes a Vietnamese query with reserved characters without adding parameters', async () => {
    const query = 'Du lịch Đà Nẵng & biển #1 ?per_page=80';
    const { fetch, urls } = fakeFetch(found(), () => new Response());
    await createPexelsProvider({ fetch, apiKey: API_KEY }).find(query, SIZE);
    const params = new URL(urls[0] ?? '').searchParams;
    expect([...params.keys()]).toEqual(['query', 'orientation', 'per_page']);
    expect(params.get('query')).toBe(query);
    expect(params.get('per_page')).toBe('15');
  });

  it.each([500, 502, 504])('returns null with one warning on HTTP %i', async (status) => {
    const { fetch } = fakeFetch(
      () => new Response('x', { status }),
      () => new Response(),
    );
    const { logger, lines } = capture();
    expect(await createPexelsProvider({ fetch, apiKey: API_KEY, logger }).find('q', SIZE)).toBeNull();
    expect(lines).toHaveLength(1);
  });

  it('times out a download that stalls after its headers', async () => {
    const { fetch } = fakeFetch(found(PHOTO), (init) => {
      let alive: NodeJS.Timeout;
      const stalled = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff]));
          alive = setTimeout(() => controller.error(new Error('the signal never fired')), 2000);
          init.signal?.addEventListener('abort', () => {
            clearTimeout(alive);
            controller.error(init.signal?.reason as Error);
          });
        },
      });
      return new Response(stalled);
    });
    const { logger, lines } = capture();
    const provider = createPexelsProvider({ fetch, apiKey: API_KEY, logger, timeoutMs: 20 });
    expect(await provider.find('q', SIZE)).toBeNull();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ reason: 'TimeoutError' });
  });
});

describe('renderPostImage with the Pexels provider (QA)', () => {
  let outputDir: string;
  beforeEach(async () => {
    outputDir = await mkdtemp(path.join(tmpdir(), 'agents-stock-qa-'));
  });
  afterEach(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  async function render(fakePexels: typeof fetch) {
    const deps: ImageDeps = {
      outputDir,
      size: SIZE,
      maxBytes: 3_000_000,
      stock: createPexelsProvider({ fetch: fakePexels, apiKey: API_KEY }),
      ai: null,
      aiLabel: 'AI',
    };
    return renderPostImage(deps, {
      pageKey: asPageId('tin-nong'),
      draftId: '1',
      brief: {
        headline: 'Đà Nẵng đón kỷ lục khách quốc tế',
        imageTemplate: 'headline-card',
        background: 'stock',
        keyFacts: [],
        angle: 'Du lịch Đà Nẵng bứt phá',
      },
      branding: { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: null },
      pageName: 'Tin Nóng',
    });
  }

  it('draws the photo and returns its attribution', async () => {
    const bytes = await jpeg();
    const { fetch } = fakeFetch(found(PHOTO), () => new Response(bytes));
    const result = await render(fetch);
    expect(result.background).toBe('stock');
    expect(result.attribution).toEqual({
      author: 'Dung Pham',
      authorUrl: 'https://www.pexels.com/@dung',
      sourceUrl: 'https://www.pexels.com/photo/qa-1/',
      license: 'Pexels License',
      provider: 'pexels',
    });
  });

  it('falls back to the gradient with no attribution when Pexels rate-limits', async () => {
    const { fetch } = fakeFetch(
      () => new Response('slow down', { status: 429 }),
      () => new Response(),
    );
    const result = await render(fetch);
    expect(result.background).toBe('gradient');
    expect(result.attribution).toBeNull();
  });
});
