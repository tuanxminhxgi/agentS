import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import satori from 'satori';

const require = createRequire(import.meta.url);
const text = 'Năm Đà Nẵng đón sớm';

async function font(subset: string, weight: 400 | 700) {
  const file = require.resolve(`@fontsource/be-vietnam-pro/files/be-vietnam-pro-${subset}-${weight}-normal.woff`);
  return { name: 'BVP', data: await readFile(file), weight, style: 'normal' as const };
}

for (const subsets of [['latin'], ['latin-ext'], ['vietnamese'], ['vietnamese', 'latin'], ['latin', 'latin-ext', 'vietnamese']]) {
  const fonts = [];
  for (const s of subsets) fonts.push(await font(s as string, 700));
  const svg = await satori(
    { type: 'div', props: { style: { display: 'flex', fontFamily: 'BVP', fontWeight: 700, fontSize: 40 }, children: text } } as never,
    { width: 600, height: 80, fonts },
  );
  const paths = (svg.match(/<path/g) ?? []).length;
  console.log(subsets.join('+'), 'paths:', paths, 'svg bytes', svg.length);
}
