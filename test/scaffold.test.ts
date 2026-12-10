import { readFileSync, statSync } from 'node:fs';

import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('package.json', () => {
  it('has every script with the exact command', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

    expect(pkg.scripts).toMatchObject({
      typecheck: 'tsc --noEmit',
      lint: 'eslint .',
      test: 'vitest run',
      check: 'npm run typecheck && npm run lint && npm run test',
      'db:migrate': 'tsx src/db/migrate.ts',
      cli: 'tsx src/cli/main.ts',
    });
  });
});

describe('module layout', () => {
  it.each(['core', 'db', 'llm', 'meta', 'ingest', 'pipeline', 'analytics', 'watchdog', 'cli'])(
    'has src/%s',
    (name) => {
      // db and llm hold only a .gitkeep until later tasks add their files.
      expect(statSync(new URL(`src/${name}`, root)).isDirectory()).toBe(true);
    },
  );
});

describe('import boundaries', () => {
  // The linted paths do not exist, so there is no type information for them.
  const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked });
  const code = "import Anthropic from '@anthropic-ai/sdk';\nexport const Client = Anthropic;\n";

  const lint = async (filePath: string) => {
    const [result] = await eslint.lintText(code, { filePath });
    return result?.messages.map((message) => message.ruleId);
  };

  it('forbids the Anthropic SDK in src/core', async () => {
    expect(await lint('src/core/virtual.ts')).toEqual(['no-restricted-imports']);
  }, 30_000);

  it('allows the Anthropic SDK in src/llm', async () => {
    expect(await lint('src/llm/virtual.ts')).toEqual([]);
  }, 30_000);
});

describe('.gitignore', () => {
  it('ignores .env and node_modules', () => {
    const lines = read('.gitignore').split('\n');

    expect(lines).toContain('.env');
    expect(lines).toContain('node_modules');
  });
});
