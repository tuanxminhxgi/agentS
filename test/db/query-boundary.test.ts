import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ALLOWED_DIRS = ['src/db/', 'src/analytics/', 'src/watchdog/'];
// The last alternative also covers the typed form of the tag, sql<Row>`...`.
const QUERY_CODE = /\.(selectFrom|insertInto|updateTable|deleteFrom)\(|\bsql(<[^`]*>)?`/;

/** Paths of the files that build queries outside the allowed modules. */
export function findQueryViolations(files: { path: string; text: string }[]): string[] {
  return files
    .filter(({ path }) => !ALLOWED_DIRS.some((dir) => path.startsWith(dir)))
    .filter(({ text }) => QUERY_CODE.test(text))
    .map(({ path }) => path);
}

function readSources(): { path: string; text: string }[] {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  return readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({
      path: `src/${file.split(sep).join('/')}`,
      text: readFileSync(join(root, 'src', file), 'utf8'),
    }));
}

describe('query boundary', () => {
  it.each([
    "db.selectFrom('articles')",
    "db.insertInto('drafts')",
    "db\n  .updateTable('posts')",
    "db.deleteFrom('reviews')",
    'sql`select * from articles`',
    'sql<{ id: string }>`select id from articles`',
  ])('reports %j under src/pipeline', (text) => {
    const path = 'src/pipeline/fixture.ts';

    expect(findQueryViolations([{ path, text }])).toEqual([path]);
  });

  it.each(ALLOWED_DIRS)('allows query code under %s', (dir) => {
    const file = { path: `${dir}fixture.ts`, text: "db.selectFrom('articles')" };

    expect(findQueryViolations([file])).toEqual([]);
  });

  it('finds no query code outside the allowed modules in src', () => {
    const sources = readSources();

    expect(sources.map((file) => file.path)).toContain('src/db/repositories/scope.ts');
    expect(findQueryViolations(sources)).toEqual([]);
  });
});
