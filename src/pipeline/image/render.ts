import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import type { PageContentPolicy } from '../../core/config/page-schema.js';
import type { PageId } from '../../core/ids.js';
import type {
  AiImageProvider,
  BriefContent,
  RenderedImage,
  StockBackgroundProvider,
} from '../types.js';
import {
  gradientBackground,
  solidBackground,
  stockBackground,
  type ResolvedBackground,
} from './backgrounds.js';
import { getFonts } from './fonts.js';
import { pngSize, sniffImage } from './png.js';
import { buildTemplate, isTemplateId } from './templates.js';

export class ImageTemplateError extends Error {}
export class ImageTooLargeError extends Error {}

export interface ImageDeps {
  outputDir: string;
  size: { width: number; height: number };
  maxBytes: number;
  stock: StockBackgroundProvider | null;
  ai: AiImageProvider | null;
  aiLabel: string;
}

type RenderArgs = {
  pageKey: PageId;
  draftId: string;
  brief: Pick<BriefContent, 'headline' | 'imageTemplate' | 'background' | 'keyFacts' | 'angle'>;
  branding: PageContentPolicy['branding'];
  pageName: string;
};

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;
const SUPPORT_MAX_CHARS = 140;

export async function renderPostImage(deps: ImageDeps, args: RenderArgs): Promise<RenderedImage> {
  // Both end up in a file path: refuse anything that could leave `outputDir`.
  for (const [label, value] of [['pageKey', args.pageKey], ['draftId', args.draftId]] as const) {
    if (!SAFE_SEGMENT.test(value)) throw new Error(`unsafe ${label} for an image path: ${JSON.stringify(value)}`);
  }
  const dir = path.join(deps.outputDir, args.pageKey);

  if (args.brief.background === 'ai' && deps.ai) return renderAiImage(deps, args, dir);
  return renderTemplateImage(deps, args, dir);
}

async function renderAiImage(deps: ImageDeps, args: RenderArgs, dir: string): Promise<RenderedImage> {
  const ai = deps.ai as AiImageProvider;
  const image = await ai.generate(`${args.brief.headline}\n${args.brief.angle}`, deps.size);
  const mime = sniffImage(image.bytes);
  if (!mime) throw new Error(`ai image provider ${ai.name} returned bytes that are neither PNG nor JPEG`);
  if (image.bytes.length > deps.maxBytes) {
    throw new ImageTooLargeError(
      `ai image from ${ai.name} is ${image.bytes.length} bytes, over the limit of ${deps.maxBytes}`,
    );
  }
  const size = mime === 'image/png' ? pngSize(image.bytes) : jpegSize(image.bytes);
  // The provider's bytes go to disk untouched: re-encoding would strip the provenance metadata.
  const file = await writeImage(dir, args.draftId, mime === 'image/png' ? 'png' : 'jpg', image.bytes);
  return {
    path: file,
    ...size,
    bytes: image.bytes.length,
    template: null,
    background: 'ai',
    attribution: null,
    aiGenerated: true,
  };
}

async function renderTemplateImage(deps: ImageDeps, args: RenderArgs, dir: string): Promise<RenderedImage> {
  const { brief, branding, pageName } = args;
  const template = brief.imageTemplate as string;
  if (!isTemplateId(template)) {
    throw new ImageTemplateError(`page ${args.pageKey}: unknown image template ${JSON.stringify(template)}`);
  }
  // The fonts cannot compose decomposed (NFD) Vietnamese: the accents would land beside their letters.
  const nfc = (text: string): string => text.normalize('NFC');
  const support = nfc(brief.keyFacts[0]?.fact.trim() ?? '');
  const input = {
    size: deps.size,
    headline: nfc(brief.headline),
    support: support !== '' && support.length <= SUPPORT_MAX_CHARS ? support : null,
    branding: { ...branding, handle: branding.handle === null ? null : nfc(branding.handle) },
    pageName: nfc(pageName),
  };

  const render = (chosen: ResolvedBackground): Promise<Buffer> =>
    toPng(buildTemplate(template, { ...input, background: chosen }), deps.size);

  let background = await chooseBackground(deps, args);
  let png: Buffer;
  try {
    png = await render(background);
  } catch (error) {
    if (background.kind !== 'stock') throw error;
    // Good magic bytes do not make a readable photo (e.g. a truncated download).
    background = gradientBackground(branding);
    png = await render(background);
  }
  if (png.length > deps.maxBytes && background.kind !== 'solid') {
    // One retry with the cheapest background to encode.
    background = solidBackground(branding);
    png = await render(background);
  }
  if (png.length > deps.maxBytes) {
    throw new ImageTooLargeError(
      `page ${args.pageKey}: rendered image is ${png.length} bytes, over the limit of ${deps.maxBytes}`,
    );
  }

  const file = await writeImage(dir, args.draftId, 'png', png);
  return {
    path: file,
    ...pngSize(png),
    bytes: png.length,
    template,
    background: background.kind,
    attribution: background.attribution,
    aiGenerated: false,
  };
}

/** Stock needs a provider and a usable photo; anything else (and `ai` without a provider) is a gradient. */
async function chooseBackground(deps: ImageDeps, args: RenderArgs): Promise<ResolvedBackground> {
  const { background } = args.brief;
  if (background === 'solid') return solidBackground(args.branding);
  if (background === 'stock' && deps.stock) {
    try {
      const found = await deps.stock.find(args.brief.angle || args.brief.headline, deps.size);
      if (found && sniffImage(found.bytes) && isDrawable(found)) {
        return stockBackground(found, args.branding, deps.size);
      }
    } catch {
      // A stock outage must not stop a post: fall through to the gradient.
    }
  }
  return gradientBackground(args.branding);
}

/**
 * resvg silently leaves out an image it cannot decode (e.g. a download cut off after the header), so draw the photo
 * alone on an empty canvas first: nothing painted means it must not be used, let alone credited.
 */
function isDrawable(image: { bytes: Uint8Array; mime: string }): boolean {
  const href = `data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><image width="8" height="8" preserveAspectRatio="none" href="${href}"/></svg>`;
  return new Resvg(svg).render().pixels.some((value, index) => index % 4 === 3 && value > 0);
}

async function toPng(tree: ReturnType<typeof buildTemplate>, size: { width: number; height: number }): Promise<Buffer> {
  const svg = await satori(tree as unknown as Parameters<typeof satori>[0], {
    width: size.width,
    height: size.height,
    fonts: await getFonts(),
  });
  return new Resvg(svg, { fitTo: { mode: 'width', value: size.width } }).render().asPng();
}

/** Write through a temp file so a failed write never leaves a half image, and re-rendering overwrites. */
async function writeImage(dir: string, draftId: string, ext: 'png' | 'jpg', bytes: Uint8Array): Promise<string> {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, `${draftId}.${ext}`);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  // A draft keeps one image: drop the file of the other format from an earlier render.
  await rm(path.join(dir, `${draftId}.${ext === 'png' ? 'jpg' : 'png'}`), { force: true });
  return target;
}

/** Size from the first start-of-frame marker of a JPEG. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error('not a JPEG: marker expected');
    const marker = bytes[offset + 1] as number;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    offset += 2 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset + 2);
  }
  throw new Error('not a JPEG: no frame header found');
}
