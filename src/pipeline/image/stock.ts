import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Logger } from '../../core/logger.js';
import type { BackgroundImage, StockBackgroundProvider } from '../types.js';
import { sniffImage } from './png.js';

const SEARCH_URL = 'https://api.pexels.com/v1/search';
const IMAGE_ORIGIN = 'https://images.pexels.com';
const DEFAULT_TIMEOUT_MS = 10_000;
/** Same as the default of `pipeline.image.maxBytes`. */
const DEFAULT_MAX_BYTES = 3_000_000;

const SearchSchema = z.object({ photos: z.array(z.unknown()) });
const PhotoSchema = z.object({
  width: z.number(),
  height: z.number(),
  url: z.string().min(1),
  photographer: z.string().min(1),
  photographer_url: z.string().nullish(),
  src: z.object({ large2x: z.string().optional(), original: z.string().optional() }),
});

type Photo = z.infer<typeof PhotoSchema>;
type Size = { width: number; height: number };

/** A failure whose message is written here, so it is safe to log. */
class PexelsFailure extends Error {}

/** The same seed and results always give the same photo. */
function pickPhoto(photos: Photo[], seed: string): Photo | undefined {
  return photos[createHash('sha256').update(seed).digest().readUInt32BE(0) % photos.length];
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const tooLarge = new PexelsFailure(`image is over ${maxBytes} bytes`);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Leaving the loop early cancels the stream, so an oversized download stops here.
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > maxBytes) throw tooLarge;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Stock photos from the licensed Pexels API. `find` never throws: every failure is one warning and `null`, so the
 * renderer falls back to the gradient.
 */
export function createPexelsProvider(deps: {
  fetch: typeof fetch;
  apiKey: string;
  logger?: Logger;
  timeoutMs?: number;
  maxBytes?: number;
}): StockBackgroundProvider {
  if (!deps.apiKey.trim()) throw new Error('missing environment variable PEXELS_API_KEY');
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES;

  /** One GET with its own time limit. A redirect is an error: it could leave the two Pexels hosts. */
  async function get(url: string, headers: Record<string, string>): Promise<Response> {
    const response = await deps.fetch(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new PexelsFailure(`HTTP ${response.status}`);
    }
    return response;
  }

  async function search(query: string, size: Size): Promise<Photo[]> {
    const params = new URLSearchParams({
      query,
      orientation: size.width === size.height ? 'square' : 'landscape',
      per_page: '15',
    });
    const response = await get(`${SEARCH_URL}?${params.toString()}`, { Authorization: deps.apiKey });
    const body = SearchSchema.safeParse(await response.json());
    if (!body.success) throw new PexelsFailure('unexpected search response');
    return body.data.photos.flatMap((entry) => {
      const photo = PhotoSchema.safeParse(entry);
      return photo.success && photo.data.width >= size.width && photo.data.height >= size.height ? [photo.data] : [];
    });
  }

  async function download(link: string): Promise<{ bytes: Uint8Array; mime: BackgroundImage['mime'] }> {
    if (URL.parse(link)?.origin !== IMAGE_ORIGIN) throw new PexelsFailure('image link is not on images.pexels.com');
    // No `Authorization` here: the image host does not need the key.
    const bytes = await readCapped(await get(link, {}), maxBytes);
    const mime = sniffImage(bytes);
    if (!mime) throw new PexelsFailure('download is not an image');
    return { bytes, mime };
  }

  return {
    name: 'pexels',
    async find(query, size) {
      try {
        const photo = pickPhoto(await search(query, size), query);
        if (!photo) return null;
        const image = await download(photo.src.large2x || photo.src.original || '');
        return {
          ...image,
          attribution: {
            author: photo.photographer,
            authorUrl: photo.photographer_url || null,
            sourceUrl: photo.url,
            license: 'Pexels License',
            provider: 'pexels',
          },
        };
      } catch (error) {
        // Never log a foreign error message: it can quote the request headers, and with them the key.
        const reason =
          error instanceof PexelsFailure ? error.message : error instanceof Error ? error.name : 'unknown error';
        deps.logger?.warn({ provider: 'pexels', reason }, 'no stock background from Pexels');
        return null;
      }
    },
  };
}
