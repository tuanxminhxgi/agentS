import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Font } from 'satori';

// Satori reads TTF/OTF/WOFF, not WOFF2. Each subset only covers part of the glyphs. Satori picks ONE font per
// family name and weight, so same-named subsets never fall back to each other: each subset gets its own family
// name and `FONT_FAMILY` lists them all, which satori does resolve per character.
const SUBSETS = ['latin', 'vietnamese', 'latin-ext'] as const;
const WEIGHTS = [400, 700] as const;

const familyOf = (subset: (typeof SUBSETS)[number]): string => `be-vietnam-pro-${subset}`;

export const FONT_FAMILY = SUBSETS.map(familyOf).join(', ');

const require = createRequire(import.meta.url);
let cached: Promise<Font[]> | null = null;

async function loadFonts(): Promise<Font[]> {
  const fonts: Font[] = [];
  for (const subset of SUBSETS) {
    for (const weight of WEIGHTS) {
      const file = require.resolve(
        `@fontsource/be-vietnam-pro/files/be-vietnam-pro-${subset}-${weight}-normal.woff`,
      );
      const data = await readFile(file);
      fonts.push({ name: familyOf(subset), data, weight, style: 'normal' });
    }
  }
  return fonts;
}

/** The Be Vietnam Pro fonts, read from disk once per process. A failed read is not cached. */
export function getFonts(): Promise<Font[]> {
  cached ??= loadFonts().catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached;
}
