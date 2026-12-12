import { describe, expect, it } from 'vitest';

import { AppConfigSchema, PageProfileSchema } from '../../src/core/config/index.js';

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

describe('pipeline config boundaries', () => {
  it('accepts the inclusive limits', () => {
    const { pipeline } = AppConfigSchema.parse({
      pipeline: {
        planning: { minGapMinutes: 15, minRelevance: 0 },
        review: { threshold: 10, maxRewrites: 0 },
        image: {
          maxBytes: 4_000_000,
          stock: { provider: 'pexels' },
          ai: { provider: 'fake' },
        },
      },
    });

    expect(pipeline.planning.minGapMinutes).toBe(15);
    expect(pipeline.review).toEqual({ threshold: 10, maxRewrites: 0 });
    expect(pipeline.image.maxBytes).toBe(4_000_000);
    expect(pipeline.image.stock.provider).toBe('pexels');
    expect(pipeline.image.ai.provider).toBe('fake');
  });

  it.each([
    [{ review: { threshold: 11 } }, 'pipeline.review.threshold'],
    [{ review: { maxRewrites: -1 } }, 'pipeline.review.maxRewrites'],
    [{ review: { threshold: 7.5 } }, 'pipeline.review.threshold'],
    [{ image: { maxBytes: 4_000_001 } }, 'pipeline.image.maxBytes'],
    [{ image: { outputDir: '' } }, 'pipeline.image.outputDir'],
    [{ image: { ai: { label: '' } }, }, 'pipeline.image.ai.label'],
    [{ guards: { bannedWords: [''] } }, 'pipeline.guards.bannedWords.0'],
    [{ planning: null }, 'pipeline.planning'],
  ])('rejects %j naming the path', (pipeline, path) => {
    expect(issuePaths(AppConfigSchema.safeParse({ pipeline }))).toEqual([path]);
  });

  it('does not share the bannedWords default between parses', () => {
    AppConfigSchema.parse({}).pipeline.guards.bannedWords.push('x');

    expect(AppConfigSchema.parse({}).pipeline.guards.bannedWords).toEqual([]);
  });
});

describe('page content edge cases', () => {
  it('accepts minChars equal to maxChars', () => {
    expect(
      PageProfileSchema.safeParse(profile({ content: { minChars: 400, maxChars: 400 } })).success,
    ).toBe(true);
  });

  it('rejects a raised minChars above the default maxChars at content.maxChars', () => {
    expect(issuePaths(PageProfileSchema.safeParse(profile({ content: { minChars: 2000 } })))).toEqual([
      'content.maxChars',
    ]);
  });

  it('rejects a lowered maxChars below the default minChars at content.maxChars', () => {
    expect(issuePaths(PageProfileSchema.safeParse(profile({ content: { maxChars: 200 } })))).toEqual([
      'content.maxChars',
    ]);
  });

  it('accepts lower-case hex colours and a null or set handle', () => {
    const { content } = PageProfileSchema.parse(
      profile({ content: { branding: { primary: '#0b5fff', handle: '@trang' } } }),
    );

    expect(content.branding.primary).toBe('#0b5fff');
    expect(content.branding.handle).toBe('@trang');
  });

  it.each([
    [{ branding: { handle: '' } }, 'content.branding.handle'],
    [{ branding: { text: '#GGGGGG' } }, 'content.branding.text'],
    [{ branding: { primary: '#0B5FFFAA' } }, 'content.branding.primary'],
    [{ minChars: 49 }, 'content.minChars'],
    [{ minChars: 300.5 }, 'content.minChars'],
    [{ timelyShare: -0.1 }, 'content.timelyShare'],
    [{ hashtags: { max: -1 } }, 'content.hashtags.max'],
    [{ branding: { unknownKey: 1 } }, 'content.branding'],
  ])('rejects %j naming the path', (content, path) => {
    expect(issuePaths(PageProfileSchema.safeParse(profile({ content })))).toEqual([path]);
  });

  it('rejects content: null', () => {
    expect(PageProfileSchema.safeParse(profile({ content: null })).success).toBe(false);
  });

  it('still rejects an unknown top-level profile key and an empty imageTemplates list', () => {
    expect(issuePaths(PageProfileSchema.safeParse(profile({ extra: 1 })))).toEqual(['']);
    expect(issuePaths(PageProfileSchema.safeParse(profile({ imageTemplates: [] })))).toEqual([
      'imageTemplates',
    ]);
  });
});
