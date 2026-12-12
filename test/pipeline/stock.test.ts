import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger, type Logger } from '../../src/core/logger.js';
import { createStockProvider } from '../../src/pipeline/image/backgrounds.js';
import { createPexelsProvider } from '../../src/pipeline/image/stock.js';

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures/pipeline');
const API_KEY = 'test-pexels-key-0123456789';
const SIZE = { width: 1080, height: 1080 };
const QUERY = 'Da Nang beach tourism';

type SearchFixture = { photos: Record<string, unknown>[] };

async function searchFixture(): Promise<SearchFixture> {
  return JSON.parse(await readFile(path.join(FIXTURES, 'stock/search.json'), 'utf8')) as SearchFixture;
}

async function jpeg(): Promise<Buffer> {
  const hex = await readFile(path.join(FIXTURES, 'image/stock-background.jpg.hex'), 'utf8');
  return Buffer.from(hex.replace(/\s+/g, ''), 'hex');
}

interface Call {
  url: string;
  init: RequestInit;
}

/** A fake `fetch`: `search` answers the API host, `image` the download. */
async function fakeFetch(
  overrides: { search?: () => Response | Promise<Response>; image?: () => Response | Promise<Response> } = {},
): Promise<{ fetch: typeof fetch; calls: Call[] }> {
  const fixture = await searchFixture();
  const bytes = await jpeg();
  const search = overrides.search ?? (() => Response.json(fixture));
  const image = overrides.image ?? (() => new Response(new Uint8Array(bytes)));
  const calls: Call[] = [];
  const fake = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return url.startsWith('https://api.pexels.com/') ? search() : image();
  }) as typeof fetch;
  return { fetch: fake, calls };
}

/** The real logger writing into an array, so the assertions see exactly what would be written. */
function capture(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({ level: 'info', env: {}, destination: { write: (line) => void lines.push(line) } });
  return { logger, lines };
}

function withPhotos(photos: unknown[]): () => Response {
  return () => Response.json({ photos });
}

describe('createPexelsProvider', () => {
  it('searches with the key in the header only, then downloads without it', async () => {
    const { fetch, calls } = await fakeFetch();
    await createPexelsProvider({ fetch, apiKey: API_KEY }).find(QUERY, SIZE);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(
      'https://api.pexels.com/v1/search?query=Da+Nang+beach+tourism&orientation=square&per_page=15',
    );
    expect(calls[0]?.init.method ?? 'GET').toBe('GET');
    expect(calls[0]?.init.headers).toEqual({ Authorization: API_KEY });
    expect(calls[1]?.url.startsWith('https://images.pexels.com/photos/')).toBe(true);
    expect(calls[1]?.url).toContain('h=650&w=940');
    expect(calls[1]?.init.headers).toEqual({});
    expect(calls.map((call) => call.init.redirect)).toEqual(['error', 'error']);
    expect(calls.some((call) => call.url.includes(API_KEY))).toBe(false);
  });

  it('asks for landscape photos when the image is not square', async () => {
    const { fetch, calls } = await fakeFetch();
    await createPexelsProvider({ fetch, apiKey: API_KEY }).find(QUERY, { width: 1200, height: 630 });
    expect(calls[0]?.url).toContain('orientation=landscape');
  });

  it('returns the JPEG bytes with the photographer and photo page as attribution', async () => {
    const [, photo] = (await searchFixture()).photos;
    const { fetch } = await fakeFetch({ search: withPhotos([photo]) });
    const found = await createPexelsProvider({ fetch, apiKey: API_KEY }).find(QUERY, SIZE);
    expect(found?.mime).toBe('image/jpeg');
    expect(Buffer.from(found?.bytes ?? []).equals(await jpeg())).toBe(true);
    expect(found?.attribution).toEqual({
      author: 'An Nguyen',
      authorUrl: 'https://www.pexels.com/@an',
      sourceUrl: 'https://www.pexels.com/photo/beach-202/',
      license: 'Pexels License',
      provider: 'pexels',
    });
  });

  it('picks the same photo for the same seed, never a too small one, and varies across seeds', async () => {
    const authorFor = async (query: string): Promise<string | undefined> => {
      const { fetch } = await fakeFetch();
      return (await createPexelsProvider({ fetch, apiKey: API_KEY }).find(query, SIZE))?.attribution.author;
    };
    expect(await authorFor(QUERY)).toBe(await authorFor(QUERY));
    const picked = new Set<string | undefined>();
    for (let index = 0; index < 40; index += 1) picked.add(await authorFor(`query ${index}`));
    expect([...picked].sort()).toEqual(['An Nguyen', 'Binh Tran', 'Chi Le']);
  });

  it('falls back to src.original when there is no large2x', async () => {
    const original = 'https://images.pexels.com/photos/9/original.jpeg';
    const [, photo] = (await searchFixture()).photos;
    const { fetch, calls } = await fakeFetch({ search: withPhotos([{ ...photo, src: { original } }]) });
    await createPexelsProvider({ fetch, apiKey: API_KEY }).find(QUERY, SIZE);
    expect(calls[1]?.url).toBe(original);
  });

  it.each([
    ['no results', []],
    ['only photos smaller than the image', [{ ...{ url: 'u', photographer: 'p', src: {} }, width: 1079, height: 4000 }]],
    ['only photos without a photographer', [{ url: 'u', photographer: '', src: {}, width: 4000, height: 4000 }]],
  ])('returns null without a download or a warning for %s', async (_name, photos) => {
    const { fetch, calls } = await fakeFetch({ search: withPhotos(photos) });
    const { logger, lines } = capture();
    expect(await createPexelsProvider({ fetch, apiKey: API_KEY, logger }).find(QUERY, SIZE)).toBeNull();
    expect(calls).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it.each([
    ['search answers 429', { search: () => new Response('slow down', { status: 429 }) }, 'HTTP 429'],
    ['search answers 503', { search: () => new Response('down', { status: 503 }) }, 'HTTP 503'],
    ['search answers something else', { search: () => Response.json({ error: 'no' }) }, 'unexpected search response'],
    ['search answers invalid JSON', { search: () => new Response('<html>') }, 'SyntaxError'],
    ['download answers 500', { image: () => new Response('down', { status: 500 }) }, 'HTTP 500'],
    ['download is not an image', { image: () => new Response('<html>') }, 'download is not an image'],
    ['the network fails', { search: () => Promise.reject(new TypeError(`failed with ${API_KEY}`)) }, 'TypeError'],
  ])('returns null with one warning when %s', async (_name, overrides, reason) => {
    const { fetch } = await fakeFetch(overrides);
    const { logger, lines } = capture();
    expect(await createPexelsProvider({ fetch, apiKey: API_KEY, logger }).find(QUERY, SIZE)).toBeNull();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ level: 40, reason });
    expect(lines[0]).not.toContain(API_KEY);
  });

  it('gives up after timeoutMs with one warning', async () => {
    const hanging = ((_input: unknown, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        // AbortSignal.timeout does not keep the process alive, so a timer does while the test waits.
        const alive = setTimeout(() => reject(new Error('the signal never fired')), 2000);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(alive);
          reject(init.signal?.reason as Error);
        });
      })) as typeof fetch;
    const { logger, lines } = capture();
    const provider = createPexelsProvider({ fetch: hanging, apiKey: API_KEY, logger, timeoutMs: 20 });
    expect(await provider.find(QUERY, SIZE)).toBeNull();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ reason: 'TimeoutError' });
  });

  it('keeps a malformed key out of the log when the real header check quotes it', async () => {
    const apiKey = 'broken-key\nwith-a-second-line';
    const strict = ((_input: unknown, init: RequestInit) =>
      new Promise<Response>((resolve) => {
        new Headers(init.headers); // throws on the newline, quoting the value
        resolve(Response.json({ photos: [] }));
      })) as typeof fetch;
    const { logger, lines } = capture();
    expect(await createPexelsProvider({ fetch: strict, apiKey, logger }).find(QUERY, SIZE)).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('broken-key');
    expect(lines[0]).not.toContain('second-line');
  });

  it.each([
    'https://images.example.com/photo.jpeg',
    'http://images.pexels.com/photo.jpeg',
    'https://images.pexels.com.evil.example/photo.jpeg',
    'https://images.pexels.com@evil.example/photo.jpeg',
    'https://images.pexels.com:8443/photo.jpeg',
    'not a url',
  ])('does not download from %s', async (large2x) => {
    const [, photo] = (await searchFixture()).photos;
    const { fetch, calls } = await fakeFetch({ search: withPhotos([{ ...photo, src: { large2x } }]) });
    expect(await createPexelsProvider({ fetch, apiKey: API_KEY }).find(QUERY, SIZE)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('accepts an image of exactly maxBytes and refuses one byte more', async () => {
    const { length } = await jpeg();
    const { fetch } = await fakeFetch();
    const find = (maxBytes: number) => createPexelsProvider({ fetch, apiKey: API_KEY, maxBytes }).find(QUERY, SIZE);
    expect(await find(length)).not.toBeNull();
    expect(await find(length - 1)).toBeNull();
  });

  it('stops an endless download at maxBytes', async () => {
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(1024)),
      cancel: () => void (cancelled = true),
    });
    const { fetch } = await fakeFetch({ image: () => new Response(endless) });
    const provider = createPexelsProvider({ fetch, apiKey: API_KEY, maxBytes: 10_000 });
    expect(await provider.find(QUERY, SIZE)).toBeNull();
    expect(cancelled).toBe(true);
  });

  it('refuses a download that declares a length over maxBytes', async () => {
    const bytes = await jpeg();
    const { fetch } = await fakeFetch({
      image: () => new Response(new Uint8Array(bytes), { headers: { 'content-length': '3000001' } }),
    });
    expect(await createPexelsProvider({ fetch, apiKey: API_KEY }).find(QUERY, SIZE)).toBeNull();
  });
});

describe('createStockProvider', () => {
  it('returns the Pexels provider, with its logger and size limit passed on', async () => {
    const { fetch } = await fakeFetch();
    const { logger, lines } = capture();
    const provider = createStockProvider(
      { provider: 'pexels' },
      { fetch, env: { PEXELS_API_KEY: API_KEY }, logger, maxBytes: 10 },
    );
    expect(provider?.name).toBe('pexels');
    expect(await provider?.find(QUERY, SIZE)).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('image is over 10 bytes');
  });

  it('throws naming PEXELS_API_KEY when the key is missing or blank', async () => {
    const { fetch } = await fakeFetch();
    for (const env of [{}, { PEXELS_API_KEY: '' }, { PEXELS_API_KEY: '  ' }]) {
      expect(() => createStockProvider({ provider: 'pexels' }, { fetch, env })).toThrow('PEXELS_API_KEY');
    }
  });
});
