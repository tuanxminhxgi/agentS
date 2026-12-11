import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { hammingDistance, simhash64 } from '../../src/ingest/dedupe.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/ingest/dedupe/${name}`, import.meta.url), 'utf8');

it('measures distances', () => {
  const print = (text: string): string => simhash64(text, { shingleWords: 4 });
  const story = fixture('story-a.txt');
  const copy = fixture('story-a-syndicated.txt');
  const base = print(story);
  const [, ...body] = story.split('\n');
  const [copyLead] = copy.split('\n');
  const words = body.join('\n').split(' ');

  const distances = words.map((_, index) => {
    const edited = words.map((word, i) => (i === index ? 'khác' : word)).join(' ');
    return hammingDistance(base, print(`${copyLead}\n${edited}`));
  });
  const within = (max: number): number => distances.filter((d) => d <= max).length;

  process.stdout.write(
    [
      `words=${story.split(/\s+/).length} variants=${distances.length}`,
      `copy=${hammingDistance(base, print(copy))}`,
      `other=${hammingDistance(base, print(fixture('story-b.txt')))}`,
      `leadOnly=${hammingDistance(base, print([copyLead, ...body].join('\n')))}`,
      `within3=${within(3)} within4=${within(4)} within6=${within(6)} within8=${within(8)}`,
      `min=${Math.min(...distances)} max=${Math.max(...distances)}`,
    ].join('\n') + '\n',
  );
});
