import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  AppConfigSchema,
  PageProfileSchema,
  parsePageProfile,
} from '../../src/core/config/index.js';
import { SECRET_ENV_NAMES } from '../../src/core/secrets.js';
import { SENSITIVITY_FLAGS } from '../../src/ingest/types.js';
import {
  GUARD_RULES,
  HOOK_STYLES,
  IMAGE_TEMPLATES,
  POST_FORMATS,
  REVIEW_ISSUE_KINDS,
} from '../../src/pipeline/types.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const PIPELINE_DEFAULTS = {
  paused: false,
  planning: { minGapMinutes: 90, minRelevance: 6, timelyMaxAgeDays: 3, datingAfterDays: 7 },
  review: { threshold: 8, maxRewrites: 2 },
  batch: { pollIntervalMs: 30_000, maxWaitMinutes: 60 },
  guards: {
    repetitionLookbackDays: 30,
    repetitionMaxHamming: 4,
    verbatimMaxWords: 12,
    bannedWords: [],
  },
  image: {
    width: 1080,
    height: 1080,
    maxBytes: 3_000_000,
    outputDir: 'data/images',
    stock: { provider: 'none' },
    ai: { provider: 'none', label: 'Ảnh minh họa được tạo bằng AI.' },
  },
};

const CONTENT_DEFAULTS = {
  minChars: 300,
  maxChars: 1500,
  hashtags: { max: 3, always: [] },
  links: 'none',
  timelyShare: 0.6,
  formats: [...POST_FORMATS],
  hookStyles: [...HOOK_STYLES],
  sensitivityAllowed: [],
  branding: { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: null },
};

const profile = (extra: Record<string, unknown> = {}) => ({
  facebookPageId: '1',
  name: 'Trang thử',
  niche: 'thử nghiệm',
  persona: 'Biên tập viên',
  voiceRules: ['Câu ngắn.'],
  sources: [{ kind: 'rss', url: 'https://example.com/feed.rss' }],
  postingWindows: [{ start: '07:00', end: '09:00' }],
  postsPerDay: 1,
  imageTemplates: ['headline-card'],
  ...extra,
});

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('pipeline seam: packages', () => {
  it('resolves satori and @resvg/resvg-js', async () => {
    const satori = await import('satori');
    const resvg = await import('@resvg/resvg-js');

    expect(typeof satori.default).toBe('function');
    expect(typeof resvg.Resvg).toBe('function');
  });

  it('ships the Vietnamese regular and bold font files', () => {
    for (const weight of [400, 700]) {
      const file = `node_modules/@fontsource/be-vietnam-pro/files/be-vietnam-pro-vietnamese-${weight}-normal.woff`;

      expect(existsSync(repoPath(file)), file).toBe(true);
    }
  });
});

describe('pipeline config', () => {
  it('fills every default when the block is omitted', () => {
    expect(AppConfigSchema.parse({}).pipeline).toEqual(PIPELINE_DEFAULTS);
  });

  it('fills every default of empty nested blocks', () => {
    const pipeline = {
      planning: {},
      review: {},
      batch: {},
      guards: {},
      image: { stock: {}, ai: {} },
    };

    expect(AppConfigSchema.parse({ pipeline }).pipeline).toEqual(PIPELINE_DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', () => {
    const { pipeline } = AppConfigSchema.parse({ pipeline: { review: { threshold: 9 } } });

    expect(pipeline).toEqual({
      ...PIPELINE_DEFAULTS,
      review: { ...PIPELINE_DEFAULTS.review, threshold: 9 },
    });
  });

  it.each([
    [{ review: { maxRewrites: 3 } }, 'pipeline.review.maxRewrites'],
    [{ image: { maxBytes: 5_000_000 } }, 'pipeline.image.maxBytes'],
    [{ image: { stock: { provider: 'flickr' } } }, 'pipeline.image.stock.provider'],
    [{ image: { ai: { provider: 'dalle' } } }, 'pipeline.image.ai.provider'],
    [{ planning: { minGapMinutes: 10 } }, 'pipeline.planning.minGapMinutes'],
    [{ planning: { minRelevance: 11 } }, 'pipeline.planning.minRelevance'],
    [{ guards: { verbatimMaxWords: 5 } }, 'pipeline.guards.verbatimMaxWords'],
    [{ batch: { pollIntervalMs: 10 } }, 'pipeline.batch.pollIntervalMs'],
    [{ image: { width: 100 } }, 'pipeline.image.width'],
    [{ paused: 'yes' }, 'pipeline.paused'],
    [{ unknownKey: 1 }, 'pipeline'],
    [{ image: { unknownKey: 1 } }, 'pipeline.image'],
  ])('rejects %j naming the path', (pipeline, path) => {
    expect(issuePaths(AppConfigSchema.safeParse({ pipeline }))).toEqual([path]);
  });

  it('validates the repo config/app.yaml with every default written out', async () => {
    const raw: unknown = parse(await readFile(repoPath('config/app.yaml'), 'utf8'));
    const app = AppConfigSchema.parse(raw);

    expect(app.pipeline).toEqual(PIPELINE_DEFAULTS);
    expect((raw as { pipeline: unknown }).pipeline).toEqual(PIPELINE_DEFAULTS);
  });
});

describe('page content block', () => {
  it('gives a profile without content every default', () => {
    expect(PageProfileSchema.parse(profile()).content).toEqual(CONTENT_DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', () => {
    const { content } = PageProfileSchema.parse(
      profile({ content: { minChars: 100, branding: { handle: '@trang' } } }),
    );

    expect(content).toEqual({
      ...CONTENT_DEFAULTS,
      minChars: 100,
      branding: { ...CONTENT_DEFAULTS.branding, handle: '@trang' },
    });
  });

  it('does not share the default arrays between parses', () => {
    const first = PageProfileSchema.parse(profile()).content;
    first.formats.pop();

    expect(PageProfileSchema.parse(profile()).content.formats).toEqual([...POST_FORMATS]);
  });

  it.each([
    [{ minChars: 800, maxChars: 500 }, 'content.maxChars'],
    [{ branding: { primary: 'blue' } }, 'content.branding.primary'],
    [{ branding: { secondary: '#FFF' } }, 'content.branding.secondary'],
    [{ links: 'all' }, 'content.links'],
    [{ formats: ['poem'] }, 'content.formats.0'],
    [{ hookStyles: ['shout'] }, 'content.hookStyles.0'],
    [{ sensitivityAllowed: ['gossip'] }, 'content.sensitivityAllowed.0'],
    [{ hashtags: { max: 11 } }, 'content.hashtags.max'],
    [{ timelyShare: 1.5 }, 'content.timelyShare'],
    [{ unknownKey: 1 }, 'content'],
  ])('rejects %j naming the path', (content, path) => {
    expect(issuePaths(PageProfileSchema.safeParse(profile({ content })))).toEqual([path]);
  });

  it('accepts a template id the renderer may not know yet', () => {
    expect(
      PageProfileSchema.safeParse(profile({ imageTemplates: ['tieu-de-lon'] })).success,
    ).toBe(true);
  });

  it('validates the page template with the built-in image templates', async () => {
    const file = 'config/pages/_template.yaml';
    const parsed = parsePageProfile('template', await readFile(repoPath(file), 'utf8'), file);

    expect(parsed.imageTemplates).toEqual(['headline-card', 'quote-card']);
    expect(parsed.content).toEqual(CONTENT_DEFAULTS);
  });
});

describe('pipeline seam: secrets and shared types', () => {
  it('registers the stock API keys as secrets', () => {
    expect(SECRET_ENV_NAMES).toContain('PEXELS_API_KEY');
    expect(SECRET_ENV_NAMES).toContain('UNSPLASH_ACCESS_KEY');
  });

  it('lists the members of the constant tuples', () => {
    expect(POST_FORMATS).toEqual(['news-brief', 'explainer', 'listicle', 'quote']);
    expect(HOOK_STYLES).toEqual(['question', 'number', 'surprising-fact', 'quote', 'direct']);
    expect(IMAGE_TEMPLATES).toEqual(['headline-card', 'quote-card']);
    expect(REVIEW_ISSUE_KINDS).toEqual([
      'ungrounded',
      'voice',
      'sensitivity',
      'misleading',
      'clickbait',
      'old-news-dating',
      'other',
    ]);
    expect(GUARD_RULES).toEqual([
      'length',
      'banned',
      'links',
      'contact',
      'repetition',
      'old-news-year',
      'verbatim',
      'source-credit',
      'hashtags',
      'ai-label',
    ]);
  });

  it('accepts every sensitivity flag in sensitivityAllowed', () => {
    const content = { sensitivityAllowed: [...SENSITIVITY_FLAGS] };

    expect(PageProfileSchema.parse(profile({ content })).content.sensitivityAllowed).toEqual([
      ...SENSITIVITY_FLAGS,
    ]);
  });
});
