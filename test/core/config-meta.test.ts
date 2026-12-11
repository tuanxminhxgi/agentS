import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { AppConfigSchema, loadConfig } from '../../src/core/config/index.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const DEFAULTS = {
  graphApiVersion: 'v24.0',
  baseUrl: 'https://graph.facebook.com',
  requestTimeoutMs: 30_000,
  schedule: { minLeadMinutes: 10, maxLeadDays: 30, safetyMarginSeconds: 120 },
  retry: { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 60_000 },
  rateLimit: {
    slowDownAtPercent: 75,
    stopAtPercent: 95,
    slowDownMaxDelayMs: 5000,
    stopWaitMs: 60_000,
    maxWaitMs: 300_000,
  },
  photo: { maxBytes: 4_000_000 },
  status: { publishGraceMinutes: 15 },
  insights: {
    postMetrics: ['post_media_view', 'post_clicks', 'post_reactions_by_type_total'],
    pageMetrics: ['page_media_view', 'page_post_engagements', 'page_follows'],
  },
};

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('meta config', () => {
  it('fills every default when the block is omitted', () => {
    expect(AppConfigSchema.parse({}).meta).toEqual(DEFAULTS);
  });

  it('fills every default of an empty nested block', () => {
    const meta = {
      schedule: {},
      retry: {},
      rateLimit: {},
      photo: {},
      status: {},
      insights: {},
    };

    expect(AppConfigSchema.parse({ meta }).meta).toEqual(DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', () => {
    const { meta } = AppConfigSchema.parse({ meta: { retry: { maxAttempts: 2 } } });

    expect(meta).toEqual({ ...DEFAULTS, retry: { ...DEFAULTS.retry, maxAttempts: 2 } });
  });

  it.each([
    [{ graphApiVersion: '24' }, 'meta.graphApiVersion'],
    [{ baseUrl: 'http://graph.facebook.com' }, 'meta.baseUrl'],
    [{ baseUrl: 'https://graph.facebook.com/' }, 'meta.baseUrl'],
    [{ retry: { baseDelayMs: 2000, maxDelayMs: 1000 } }, 'meta.retry.maxDelayMs'],
    [
      { rateLimit: { slowDownAtPercent: 95, stopAtPercent: 95 } },
      'meta.rateLimit.slowDownAtPercent',
    ],
    [{ photo: { maxBytes: 10_000_001 } }, 'meta.photo.maxBytes'],
    [{ insights: { postMetrics: [] } }, 'meta.insights.postMetrics'],
    [{ insights: { pageMetrics: ['page-follows'] } }, 'meta.insights.pageMetrics.0'],
  ])('rejects %j', (meta, path) => {
    expect(issuePaths(AppConfigSchema.safeParse({ meta }))).toEqual([path]);
  });

  it.each([
    [{ graphVersion: 'v24.0' }, 'meta', 'graphVersion'],
    [{ retry: { attempts: 2 } }, 'meta.retry', 'attempts'],
  ])('rejects the unknown key in %j', (meta, path, key) => {
    const result = AppConfigSchema.safeParse({ meta });

    expect(issuePaths(result)).toEqual([path]);
    expect(result.error?.issues[0]?.message).toContain(key);
  });

  it('is written out in full in config/app.yaml', async () => {
    const raw = parse(await readFile(repoPath('config/app.yaml'), 'utf8')) as { meta: unknown };
    const { app } = await loadConfig(repoPath('config'));

    expect(raw.meta).toEqual(DEFAULTS);
    expect(app.meta).toEqual(DEFAULTS);
  });
});
