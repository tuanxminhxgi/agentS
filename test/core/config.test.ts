import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AppConfigSchema,
  ConfigError,
  loadConfig,
  PageProfileSchema,
  parsePageProfile,
} from '../../src/core/config/index.js';
import { asPageId } from '../../src/core/ids.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const fixture = (name: string) => repoPath(`test/fixtures/config/${name}`);

const readProfile = () => readFile(fixture('valid/pages/alpha-news.yaml'), 'utf8');

async function configError(dir: string): Promise<ConfigError> {
  const error: unknown = await loadConfig(dir).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ConfigError);
  return error as ConfigError;
}

const tempDirs: string[] = [];

async function configDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'config-'));
  tempDirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('loadConfig', () => {
  it('returns the typed app config and one profile per page', async () => {
    const { app, pages } = await loadConfig(fixture('valid'));

    expect(app).toEqual({
      timezone: 'Asia/Ho_Chi_Minh',
      llm: {
        auth: 'claude-code',
        defaultModel: 'claude-opus-5-5',
        models: { writer: 'claude-sonnet-5-5' },
        maxTokens: 4096,
      },
      log: { level: 'info' },
      ingest: AppConfigSchema.parse({}).ingest,
      watchdog: AppConfigSchema.parse({}).watchdog,
      runner: AppConfigSchema.parse({}).runner,
      meta: AppConfigSchema.parse({}).meta,
      pipeline: AppConfigSchema.parse({}).pipeline,
      analytics: AppConfigSchema.parse({}).analytics,
    });
    expect([...pages.keys()]).toEqual(['alpha-news', 'beta-tech']);
    expect(pages.get(asPageId('alpha-news'))).toMatchObject({
      key: 'alpha-news',
      language: 'vi',
      bannedTopics: [],
      autoPublish: false,
      postingWindows: [{ start: '07:00', end: '09:00' }],
    });
    expect(pages.get(asPageId('beta-tech'))).toMatchObject({ key: 'beta-tech', autoPublish: true });
  });

  it('lists every invalid field of every file', async () => {
    const { issues, message } = await configError(fixture('broken'));
    const page = 'broken/pages/broken-page.yaml';

    expect(issues.map(({ file, path }) => `${file}: ${path}`).sort()).toEqual([
      'broken/app.yaml: log.level',
      `${page}: (root)`,
      `${page}: postingWindows.0.start`,
      `${page}: postsPerDay`,
    ]);
    expect(message.split('\n')).toEqual(
      issues.map(({ file, path, message }) => `${file}: ${path} - ${message}`),
    );
    expect(message).toContain('autopublish');
  });

  it('rejects a file name that is not kebab-case', async () => {
    const dir = await configDir({ 'app.yaml': '{}', 'pages/Bad_Name.yaml': await readProfile() });

    const { issues } = await configError(dir);

    expect(issues).toHaveLength(1);
    expect(issues[0]?.file).toBe(`${basename(dir)}/pages/Bad_Name.yaml`);
    expect(issues[0]?.message).toContain('invalid page id');
  });

  it('reports a missing app.yaml and still checks the pages', async () => {
    const dir = await configDir({ 'pages/empty.yaml': '' });

    const { issues } = await configError(dir);

    expect(issues.map(({ file, path }) => `${file}: ${path}`)).toEqual([
      `${basename(dir)}/app.yaml: (root)`,
      `${basename(dir)}/pages/empty.yaml: (root)`,
    ]);
    expect(issues[0]?.message).toBe('file not found');
  });

  it('reports a YAML syntax error on one line', async () => {
    const dir = await configDir({ 'app.yaml': 'timezone: [unclosed\n' });

    const { issues, message } = await configError(dir);

    expect(issues).toHaveLength(1);
    expect(message.split('\n')).toHaveLength(1);
    expect(message).toContain(`${basename(dir)}/app.yaml: (root) - `);
  });

  it('accepts zero pages and skips files starting with "_"', async () => {
    const dir = await configDir({ 'app.yaml': '{}', 'pages/_draft.yaml': 'not: a profile' });

    expect((await loadConfig(dir)).pages.size).toBe(0);
  });
});

describe('schemas', () => {
  it.each([
    [{ timezone: 'Mars/Olympus' }, 'timezone'],
    [{ llm: { defaultModel: 'gpt-4' } }, 'llm.defaultModel'],
    [{ llm: { maxTokens: 100 } }, 'llm.maxTokens'],
  ])('rejects the app config %j', (input, path) => {
    const result = AppConfigSchema.safeParse(input);

    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual([path]);
  });

  it.each([
    [{ facebookPageId: '12a' }, 'facebookPageId'],
    [{ sources: [{ kind: 'rss', url: 'ftp://example.com/rss' }] }, 'sources.0.url'],
    [{ postingWindows: [{ start: '09:00', end: '09:00' }] }, 'postingWindows.0.end'],
  ])('rejects a profile with %j', async (override, path) => {
    const valid = parsePageProfile('alpha-news', await readProfile(), 'alpha-news.yaml');
    const profile: Record<string, unknown> = { ...valid, ...override };
    delete profile.key;

    const result = PageProfileSchema.safeParse(profile);

    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual([path]);
  });
});

describe('the config shipped in the repo', () => {
  it('validates config/app.yaml and the pages', async () => {
    const { app } = await loadConfig(repoPath('config'));

    expect(app.llm.defaultModel).toBe('claude-opus-5-5');
  });

  it('validates the page template', async () => {
    const file = 'config/pages/_template.yaml';
    const profile = parsePageProfile('template', await readFile(repoPath(file), 'utf8'), file);

    expect(profile.autoPublish).toBe(false);
  });
});
