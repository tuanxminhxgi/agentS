import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import {
  MetaAuthError,
  MetaInvalidRequestError,
  MetaNotFoundError,
  MetaRateLimitError,
} from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import { getPageInsights, getPostInsights } from '../../src/meta/insights.js';
import { AccessToken } from '../../src/meta/token.js';
import { FAKE_APP_SECRET, type FakeRoute, graphFake, loadMetaFixture } from '../helpers/graph-fake.js';

const FB_PAGE = '1000000000000001';
const FB_POST = '1000000000000001_3000000000000001';
const NOW = new Date('2026-01-05T00:00:00Z');
const RANGE = {
  since: new Date('2026-01-01T00:00:00.900Z'),
  until: new Date('2026-01-04T00:00:00Z'),
};

const postPath = `/${FB_POST}/insights`;
const pagePath = `/${FB_PAGE}/insights`;
const ok = (fixture: string, path = postPath): FakeRoute => ({ method: 'GET', path, fixture });
const graphError = (fixture: string, path = postPath, times = 1): FakeRoute => ({
  method: 'GET',
  path,
  status: 400,
  body: loadMetaFixture<{ body: unknown }>(fixture).body,
  times,
});

function setup(routes: FakeRoute[], insights: Record<string, string[]> = {}) {
  const fake = graphFake(routes);
  const config = MetaConfigSchema.parse({ insights });
  const graph = new GraphClient({
    config,
    appSecret: FAKE_APP_SECRET,
    fetch: fake.fetch,
    random: () => 0.5,
    sleep: () => Promise.resolve(),
  });
  const tokens = {
    tokenFor: () => Promise.resolve(new AccessToken('EAAB-FAKE-PAGE-TOKEN-000000', 'page')),
  };
  const metricParams = () => fake.calls.map((call) => call.query.get('metric'));
  return { deps: { graph, tokens, config, now: () => NOW }, fake, metricParams };
}

describe('getPostInsights', () => {
  it('returns the configured metrics by name', async () => {
    const { deps, metricParams } = setup([ok('insights/post.json')]);

    await expect(getPostInsights(deps, FB_POST)).resolves.toEqual({
      fbPostId: FB_POST,
      metrics: {
        post_media_view: 1200,
        post_clicks: 34,
        post_reactions_by_type_total: { like: 3, love: 1 },
      },
      unsupported: [],
      fetchedAt: NOW,
    });

    expect(metricParams()).toEqual(['post_media_view,post_clicks,post_reactions_by_type_total']);
  });

  it('asks one metric at a time after a rejection and lists the rejected ones', async () => {
    const { deps, metricParams } = setup([
      graphError('errors/100.json'),
      ok('insights/post-media-view.json'),
      graphError('errors/100.json'),
      ok('insights/post-clicks.json'),
    ]);

    await expect(
      getPostInsights(deps, FB_POST, ['post_media_view', 'old_metric', 'post_clicks']),
    ).resolves.toMatchObject({
      metrics: { post_media_view: 1200, post_clicks: 34 },
      unsupported: ['old_metric'],
    });

    expect(metricParams()).toEqual([
      'post_media_view,old_metric,post_clicks',
      'post_media_view',
      'old_metric',
      'post_clicks',
    ]);
  });

  it.each([
    ['an expired token', 'errors/190.json', 1, MetaAuthError],
    ['a throttle that outlasts the retries', 'errors/613.json', 4, MetaRateLimitError],
    ['a missing post', 'errors/100-33.json', 1, MetaNotFoundError],
  ])('throws on %s', async (_name, fixture, times, errorClass) => {
    const { deps, fake } = setup([graphError(fixture, postPath, times)]);

    await expect(getPostInsights(deps, FB_POST)).rejects.toThrow(errorClass);

    fake.assertAllUsed();
    expect(fake.calls).toHaveLength(times);
  });

  it('throws when the error comes during the one-by-one calls', async () => {
    const { deps } = setup([graphError('errors/100.json'), graphError('errors/190.json')]);

    await expect(getPostInsights(deps, FB_POST)).rejects.toThrow(MetaAuthError);
  });
});

describe('getPageInsights', () => {
  it('asks daily values for the range and returns a series per metric', async () => {
    const { deps, fake, metricParams } = setup([ok('insights/page.json', pagePath)]);
    const day2 = new Date('2026-01-02T08:00:00Z');
    const day3 = new Date('2026-01-03T08:00:00Z');

    await expect(getPageInsights(deps, FB_PAGE, RANGE)).resolves.toEqual({
      fbPageId: FB_PAGE,
      series: {
        page_media_view: [
          { endTime: day2, value: 500 },
          { endTime: day3, value: 650 },
        ],
        page_post_engagements: [{ endTime: day2, value: 40 }],
        page_follows: [{ endTime: day2, value: 900 }],
      },
      unsupported: [],
    });

    const query = fake.calls[0]?.query;
    expect(query?.get('period')).toBe('day');
    expect(query?.get('since')).toBe('1767225600');
    expect(query?.get('until')).toBe('1767484800');
    expect(metricParams()).toEqual(['page_media_view,page_post_engagements,page_follows']);
  });

  it('keeps the range in the one-by-one calls', async () => {
    const { deps, fake } = setup(
      [graphError('errors/100.json', pagePath, 2)],
      { pageMetrics: ['old_metric'] },
    );

    await expect(getPageInsights(deps, FB_PAGE, RANGE)).resolves.toMatchObject({
      series: {},
      unsupported: ['old_metric'],
    });

    expect(fake.calls[1]?.query.get('period')).toBe('day');
    expect(fake.calls[1]?.query.get('since')).toBe('1767225600');
  });

  it('refuses an invalid date before any call', async () => {
    const { deps, fake } = setup([]);

    await expect(
      getPageInsights(deps, FB_PAGE, { ...RANGE, since: new Date('nonsense') }),
    ).rejects.toThrow(MetaInvalidRequestError);

    expect(fake.calls).toEqual([]);
  });
});
