import type { PageContentPolicy } from '../../core/config/page-schema.js';
import type { PipelineConfig } from '../../core/config/app-schema.js';
import type { Logger } from '../../core/logger.js';
import type { Attribution, AiImageProvider, StockBackgroundProvider } from '../types.js';
import { createPexelsProvider } from './stock.js';

export type Branding = PageContentPolicy['branding'];

/** A satori element: a plain object, no React runtime needed. */
export interface Node {
  type: string;
  props: { style?: Record<string, string | number>; children?: Node | string | (Node | string)[]; [key: string]: unknown };
}

export interface ResolvedBackground {
  kind: 'solid' | 'gradient' | 'stock';
  /** Style entries for the root element of a template. */
  style: Record<string, string>;
  /** Absolutely positioned children that must come first inside the root element. */
  layers: Node[];
  attribution: Attribution | null;
}

/** News sources are never an image source; the stock provider is a licensed API (T-041). */
export function createStockProvider(
  cfg: PipelineConfig['image']['stock'],
  deps: { fetch: typeof fetch; env: NodeJS.ProcessEnv; logger?: Logger; maxBytes?: number },
): StockBackgroundProvider | null {
  if (cfg.provider === 'none') return null;
  if (cfg.provider === 'pexels') {
    const { fetch, env, logger, maxBytes } = deps;
    return createPexelsProvider({ fetch, apiKey: env.PEXELS_API_KEY ?? '', logger, maxBytes });
  }
  throw new Error(`stock provider ${cfg.provider} is not implemented yet (T-041)`);
}

/** AI images are off by default. `fake` exists for tests and needs the provider handed in. */
export function createAiProvider(
  cfg: PipelineConfig['image']['ai'],
  deps: { fake?: AiImageProvider },
): AiImageProvider | null {
  if (cfg.provider === 'none') return null;
  if (!deps.fake) throw new Error('ai image provider fake needs deps.fake (tests only)');
  return deps.fake;
}

export function solidBackground(branding: Branding): ResolvedBackground {
  return { kind: 'solid', style: { backgroundColor: branding.primary }, layers: [], attribution: null };
}

export function gradientBackground(branding: Branding): ResolvedBackground {
  return {
    kind: 'gradient',
    style: {
      backgroundColor: branding.primary,
      backgroundImage: `linear-gradient(135deg, ${branding.primary} 0%, ${branding.secondary} 100%)`,
    },
    layers: [],
    attribution: null,
  };
}

/** The photo covers the canvas; a dark overlay keeps light text readable on any photo. */
export function stockBackground(
  image: { bytes: Uint8Array; mime: string; attribution: Attribution },
  branding: Branding,
  size: { width: number; height: number },
): ResolvedBackground {
  const dataUri = `data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}`;
  const cover = { position: 'absolute', top: 0, left: 0, width: size.width, height: size.height } as const;
  return {
    kind: 'stock',
    style: { backgroundColor: branding.primary },
    layers: [
      { type: 'img', props: { src: dataUri, width: size.width, height: size.height, style: { ...cover, objectFit: 'cover' } } },
      { type: 'div', props: { style: { ...cover, backgroundColor: 'rgba(0, 0, 0, 0.58)' } } },
    ],
    attribution: image.attribution,
  };
}
