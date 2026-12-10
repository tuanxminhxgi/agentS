import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  AppConfigSchema,
  loadConfig,
  PageProfileSchema,
  parsePageProfile,
} from '../../src/core/config/index.js';
import { SENSITIVITY_FLAGS } from '../../src/ingest/types.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const DEFAULTS = {
  userAgent: 'Mozilla/5.0 (compatible; NewsReader/1.0)',
  robotsAgent: 'NewsReader',
  requestTimeoutMs: 15000,
  domainDelayMs: 3000,
  maxCrawlDelayMs: 30000,
  maxResponseBytes: 5000000,
  maxRedirects: 5,
  maxItemsPerSource: 30,
  runLookbackDays: 3,
  minTextChars: 400,
  dedupe: { shingleWords: 4, maxHammingDistance: 3, lookbackDays: 30 },
  triage: { enabled: true, maxBodyChars: 8000, maxPerRun: 100 },
  backfill: { maxRangeDays: 366, maxListingPages: 60, maxArticles: 200 },
};

const profile = (source: Record<string, unknown>) => ({
  facebookPageId: '1',
  name: 'Trang thử',
  niche: 'thử nghiệm',
  persona: 'Biên tập viên',
  voiceRules: ['Câu ngắn.'],
  sources: [source],
  postingWindows: [{ start: '07:00', end: '09:00' }],
  postsPerDay: 1,
  imageTemplates: ['mau'],
});

const html = {
  kind: 'html',
  url: 'https://example.vn/tin-moi',
  selectors: { item: 'article', link: 'a' },
};

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('ingest packages', () => {
  it.each(['@mozilla/readability', 'jsdom', 'fast-xml-parser', 'robots-parser'])(
    'resolves %s',
    async (name) => {
      await expect(import(name)).resolves.toBeDefined();
    },
  );
});

describe('ingest config', () => {
  it('fills every default when the block is omitted', () => {
    expect(AppConfigSchema.parse({}).ingest).toEqual(DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', () => {
    const { ingest } = AppConfigSchema.parse({ ingest: { dedupe: { shingleWords: 5 } } });

    expect(ingest).toEqual({ ...DEFAULTS, dedupe: { ...DEFAULTS.dedupe, shingleWords: 5 } });
  });

  it.each([
    [{ domainDelayMs: 100 }, 'ingest.domainDelayMs'],
    [{ domainDelayMs: 5000, maxCrawlDelayMs: 4000 }, 'ingest.maxCrawlDelayMs'],
    [{ robotsAgent: 'a b' }, 'ingest.robotsAgent'],
    [{ triage: { maxPerRun: 0 } }, 'ingest.triage.maxPerRun'],
  ])('rejects %j', (ingest, path) => {
    expect(issuePaths(AppConfigSchema.safeParse({ ingest }))).toEqual([path]);
  });

  it('rejects an unknown key, naming it under ingest', () => {
    const result = AppConfigSchema.safeParse({ ingest: { userAgnet: 'x' } });

    expect(issuePaths(result)).toEqual(['ingest']);
    expect(result.error?.issues[0]?.message).toContain('userAgnet');
  });

  it('is written out in full in config/app.yaml', async () => {
    const { app } = await loadConfig(repoPath('config'));

    expect(app.ingest).toEqual(DEFAULTS);
  });
});

describe('source options', () => {
  it('enables a source by default', () => {
    const parsed = PageProfileSchema.parse(profile(html));

    expect(parsed.sources[0]).toEqual({ ...html, enabled: true });
  });

  it('accepts enabled, maxItems and archiveUrl', () => {
    const source = {
      ...html,
      enabled: false,
      maxItems: 500,
      archiveUrl: 'https://example.vn/tin-tuc?page={page}',
    };

    expect(PageProfileSchema.parse(profile(source)).sources[0]).toEqual(source);
  });

  it.each([
    [{ ...html, archiveUrl: 'https://example.vn/tin-tuc' }, 'sources.0.archiveUrl'],
    [{ ...html, archiveUrl: 'ftp://example.vn/{yyyy}' }, 'sources.0.archiveUrl'],
    [{ ...html, maxItems: 0 }, 'sources.0.maxItems'],
    [{ kind: 'rss', url: 'https://example.vn/rss', archiveUrl: 'x' }, 'sources.0'],
  ])('rejects %j', (source, path) => {
    expect(issuePaths(PageProfileSchema.safeParse(profile(source)))).toEqual([path]);
  });

  it('shows an html archive source in the page template', async () => {
    const file = 'config/pages/_template.yaml';
    const { sources } = parsePageProfile('template', await readFile(repoPath(file), 'utf8'), file);

    expect(sources.map((source) => source.kind)).toEqual(['rss', 'sitemap', 'html']);
    expect(sources[2]).toMatchObject({
      archiveUrl: 'https://example.vn/tin-tuc/{yyyy}/{mm}/{dd}',
    });
  });
});

describe('shared ingest types', () => {
  it('lists the five sensitivity flags', () => {
    expect(SENSITIVITY_FLAGS).toEqual([
      'politics',
      'crime_victims',
      'health_claims',
      'finance_advice',
      'minors',
    ]);
  });
});
