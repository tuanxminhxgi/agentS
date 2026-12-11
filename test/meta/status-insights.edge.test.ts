import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByFbId, markPostRemote } from '../../src/db/repositories/posts.js';
import {
  MetaAuthError,
  MetaInvalidRequestError,
  MetaNotFoundError,
  MetaPermissionError,
  MetaTransientError,
} from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import { getPageInsights, getPostInsights } from '../../src/meta/insights.js';
import { dbPostStore, memoryPostStore } from '../../src/meta/publish.js';
import { getPostStatus, refreshPostStatus } from '../../src/meta/status.js';
import { AccessToken } from '../../src/meta/token.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import { FAKE_APP_SECRET, type FakeRoute, graphFake, loadMetaFixture } from '../helpers/graph-fake.js';

const PAGE = asPageId('alpha-news');
const OTHER_PAGE = asPageId('beta-news');
const FB_PAGE = '1000000000000001';
const FB_POST = '1000000000000001_3000000000000001';
const SLOT = new Date('2026-01-02T08:00:00Z');
const SLOT_SECONDS = SLOT.getTime() / 1000;
const RANGE = { since: new Date('2026-01-01T00:00:00Z'), until: new Date('2026-01-04T00:00:00Z') };

const postPath = `/${FB_POST}`;
const postInsightsPath = `/${FB_POST}/insights`;
const pageInsightsPath = `/${FB_PAGE}/insights`;

const answer = (path: string, body: unknown): FakeRoute => ({ method: 'GET', path, body });
const graphError = (path: string, fixture: string): FakeRoute => ({
  method: 'GET',
  path,
  status: 400,
  body: loadMetaFixture<{ body: unknown }>(fixture).body,
});

function setup(
  routes: FakeRoute[],
  opts: { now?: Date; status?: { publishGraceMinutes: number } } = {},
) {
  const fake = graphFake(routes);
  const config = MetaConfigSchema.parse({ status: opts.status ?? {} });
  const graph = new GraphClient({
    config,
    appSecret: FAKE_APP_SECRET,
    fetch: fake.fetch,
    random: () => 0.5,
    sleep: () => Promise.resolve(),
  });
  const pages: string[] = [];
  const tokens = {
    tokenFor: (fbPageId: string) => {
      pages.push(fbPageId);
      return Promise.resolve(new AccessToken('EAAB-FAKE-PAGE-TOKEN-000000', 'page'));
    },
  };
  return { deps: { graph, tokens, config, now: () => opts.now ?? SLOT }, fake, pages };
}

async function scheduledStore() {
  const store = memoryPostStore();
  const { row } = await store.claim(PAGE, {
    idempotencyKey: 'alpha-1',
    draftId: null,
    scheduledAt: SLOT,
  });
  await store.markRemote(PAGE, row.id, { fbPostId: FB_POST, status: 'scheduled' });
  return store;
}

describe('getPostStatus edges', () => {
  const unpublished = { is_published: false, scheduled_publish_time: SLOT_SECONDS };

  it.each([
    [0, 0, 'scheduled'],
    [1, 0, 'failed'],
    [59, 60, 'scheduled'],
    [61, 60, 'failed'],
  ])('%i minutes after the slot with a grace of %i is %s', async (minutes, grace, status) => {
    const { deps } = setup([answer(postPath, unpublished)], {
      now: new Date(SLOT.getTime() + minutes * 60_000),
      status: { publishGraceMinutes: grace },
    });

    await expect(getPostStatus(deps, FB_POST)).resolves.toMatchObject({ status });
  });

  it('keeps the slot of a published post and gives null for fields Meta left out', async () => {
    const { deps } = setup([
      answer(postPath, { is_published: true, scheduled_publish_time: SLOT_SECONDS }),
    ]);

    await expect(getPostStatus(deps, FB_POST)).resolves.toEqual({
      fbPostId: FB_POST,
      status: 'published',
      scheduledAt: SLOT,
      publishedAt: null,
      permalink: null,
    });
  });

  it('throws on a permission error instead of calling the post deleted', async () => {
    const { deps } = setup([graphError(postPath, 'errors/200.json')]);

    await expect(getPostStatus(deps, FB_POST)).rejects.toThrow(MetaPermissionError);
  });
});

describe('refreshPostStatus edges', () => {
  it('records a deleted post and clears its permalink', async () => {
    const { deps } = setup([graphError(postPath, 'errors/100-33.json')]);
    const store = await scheduledStore();

    await expect(refreshPostStatus({ ...deps, store }, PAGE, FB_POST)).resolves.toMatchObject({
      status: 'deleted',
      updated: true,
    });

    expect(store.rows).toMatchObject([{ status: 'deleted', permalink: null }]);
  });

  it.each([
    ['an expired token', graphError(postPath, 'errors/190.json'), MetaAuthError],
    ['an answer without is_published', answer(postPath, { id: FB_POST }), MetaTransientError],
  ])('leaves the row alone on %s', async (_name, route, errorClass) => {
    const { deps } = setup([route]);
    const store = await scheduledStore();

    await expect(refreshPostStatus({ ...deps, store }, PAGE, FB_POST)).rejects.toThrow(errorClass);

    expect(store.rows).toMatchObject([{ status: 'scheduled', permalink: null }]);
  });

  it('does not touch the row of another page', async () => {
    const { deps } = setup([graphError(postPath, 'errors/100-33.json')]);
    const store = await scheduledStore();

    await expect(
      refreshPostStatus({ ...deps, store }, OTHER_PAGE, FB_POST),
    ).resolves.toMatchObject({ updated: false });

    expect(store.rows).toMatchObject([{ status: 'scheduled' }]);
  });
});

describe.skipIf(!hasTestDb())('refreshPostStatus writes each remote status to the database', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, { id: PAGE, fbPageId: FB_PAGE, name: PAGE, niche: 'news' });
    const { row } = await claimPost(testDb.db, PAGE, {
      idempotencyKey: 'alpha-1',
      draftId: null,
      scheduledAt: SLOT,
    });
    await markPostRemote(testDb.db, PAGE, row.id, { fbPostId: FB_POST, status: 'scheduled' });
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  const late = new Date(SLOT.getTime() + 3_600_000);

  it.each([
    ['scheduled', answer(postPath, { is_published: false, scheduled_publish_time: SLOT_SECONDS }), SLOT],
    ['failed', answer(postPath, { is_published: false, scheduled_publish_time: SLOT_SECONDS }), late],
    ['deleted', graphError(postPath, 'errors/100-33.json'), SLOT],
  ])('accepts %s', async (status, route, now) => {
    const { deps } = setup([route], { now });

    await expect(
      refreshPostStatus({ ...deps, store: dbPostStore(testDb.db) }, PAGE, FB_POST),
    ).resolves.toMatchObject({ status, updated: true });

    expect(await getPostByFbId(testDb.db, PAGE, FB_POST)).toMatchObject({ status });
  });
});

describe('insights edges', () => {
  const row = (name: string, value: unknown) => ({ name, values: [{ value }] });

  it('refuses a malformed post id before any call', async () => {
    const { deps, fake, pages } = setup([]);

    await expect(getPostInsights(deps, '1_2/comments')).rejects.toThrow(MetaInvalidRequestError);

    expect(pages).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it('keeps zero and empty-object values and leaves out a metric without values', async () => {
    const { deps, pages } = setup([
      answer(postInsightsPath, {
        data: [row('post_clicks', 0), row('post_reactions_by_type_total', {}), { name: 'empty' }],
      }),
    ]);

    const result = await getPostInsights(deps, FB_POST);

    expect(result.metrics).toStrictEqual({ post_clicks: 0, post_reactions_by_type_total: {} });
    expect(result.unsupported).toEqual([]);
    expect(pages).toEqual([FB_PAGE]);
  });

  it('returns the valid page series next to a rejected metric', async () => {
    const { deps, fake, pages } = setup([
      graphError(pageInsightsPath, 'errors/100.json'),
      graphError(pageInsightsPath, 'errors/100.json'),
      answer(pageInsightsPath, {
        data: [{ name: 'page_follows', values: [{ value: 9, end_time: '2026-01-02T08:00:00+0000' }] }],
      }),
    ]);

    await expect(
      getPageInsights(deps, FB_PAGE, RANGE, ['old_metric', 'page_follows']),
    ).resolves.toEqual({
      fbPageId: FB_PAGE,
      series: { page_follows: [{ endTime: SLOT, value: 9 }] },
      unsupported: ['old_metric'],
    });

    expect(pages).toEqual([FB_PAGE]);
    expect(fake.calls.map((call) => call.query.get('until'))).toEqual([
      '1767484800',
      '1767484800',
      '1767484800',
    ]);
  });

  it('throws on a missing page instead of listing its metrics as unsupported', async () => {
    const { deps, fake } = setup([graphError(pageInsightsPath, 'errors/100-33.json')]);

    await expect(getPageInsights(deps, FB_PAGE, RANGE)).rejects.toThrow(MetaNotFoundError);

    expect(fake.calls).toHaveLength(1);
  });
});
