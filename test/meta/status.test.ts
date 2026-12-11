import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByFbId, markPostRemote } from '../../src/db/repositories/posts.js';
import {
  MetaAuthError,
  MetaInvalidRequestError,
  MetaTransientError,
} from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import { dbPostStore, memoryPostStore } from '../../src/meta/publish.js';
import { getPostStatus, pageIdOfPost, refreshPostStatus } from '../../src/meta/status.js';
import { AccessToken } from '../../src/meta/token.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import { FAKE_APP_SECRET, type FakeRoute, graphFake, loadMetaFixture } from '../helpers/graph-fake.js';

const PAGE = asPageId('alpha-news');
const FB_PAGE = '1000000000000001';
const FB_POST = '1000000000000001_3000000000000001';
const PERMALINK = 'https://www.facebook.com/1000000000000001/posts/3000000000000001';
const SLOT = new Date('2026-01-02T08:00:00Z');

const path = `/${FB_POST}`;
const published: FakeRoute = { method: 'GET', path, fixture: 'status/published.json' };
const scheduled: FakeRoute = { method: 'GET', path, fixture: 'status/scheduled.json' };
const graphError = (fixture: string): FakeRoute => ({
  method: 'GET',
  path,
  status: 400,
  body: loadMetaFixture<{ body: unknown }>(fixture).body,
});

const minutesAfterSlot = (minutes: number) => new Date(SLOT.getTime() + minutes * 60_000);

function setup(routes: FakeRoute[], now = SLOT) {
  const fake = graphFake(routes);
  const config = MetaConfigSchema.parse({});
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
  return { deps: { graph, tokens, config, now: () => now }, fake, pages };
}

describe('pageIdOfPost', () => {
  it('returns the part before the underscore', () => {
    expect(pageIdOfPost(FB_POST)).toBe(FB_PAGE);
  });

  it.each(['', '3000000000000001', '_3', '1_', '1_2_3', '1_2/comments'])(
    'refuses %j',
    (id) => {
      expect(() => pageIdOfPost(id)).toThrow(MetaInvalidRequestError);
    },
  );
});

describe('getPostStatus', () => {
  it('reports a published post with its permalink and time, using the page token', async () => {
    const { deps, fake, pages } = setup([published]);

    await expect(getPostStatus(deps, FB_POST)).resolves.toEqual({
      fbPostId: FB_POST,
      status: 'published',
      scheduledAt: null,
      publishedAt: new Date('2026-01-02T08:00:05Z'),
      permalink: PERMALINK,
    });

    expect(pages).toEqual([FB_PAGE]);
    expect(fake.calls[0]?.query.get('fields')).toBe(
      'id,is_published,scheduled_publish_time,created_time,permalink_url',
    );
  });

  it.each([
    ['before its time', -60, 'scheduled'],
    ['within the grace period', 14, 'scheduled'],
    ['after the grace period', 16, 'failed'],
  ])('reports an unpublished post %s', async (_name, minutes, status) => {
    const { deps } = setup([scheduled], minutesAfterSlot(minutes));

    await expect(getPostStatus(deps, FB_POST)).resolves.toEqual({
      fbPostId: FB_POST,
      status,
      scheduledAt: SLOT,
      publishedAt: null,
      permalink: PERMALINK,
    });
  });

  it('reports a missing post as deleted', async () => {
    const { deps } = setup([graphError('errors/100-33.json')]);

    await expect(getPostStatus(deps, FB_POST)).resolves.toEqual({
      fbPostId: FB_POST,
      status: 'deleted',
      scheduledAt: null,
      publishedAt: null,
      permalink: null,
    });
  });

  it('throws on an expired token', async () => {
    const { deps } = setup([graphError('errors/190.json')]);

    await expect(getPostStatus(deps, FB_POST)).rejects.toThrow(MetaAuthError);
  });

  it('does not call an answer without is_published a failed post', async () => {
    const { deps } = setup([{ method: 'GET', path, body: { id: FB_POST } }]);

    await expect(getPostStatus(deps, FB_POST)).rejects.toThrow(MetaTransientError);
  });

  it('refuses a malformed id before any call', async () => {
    const { deps, fake, pages } = setup([]);

    await expect(getPostStatus(deps, '3000000000000001')).rejects.toThrow(MetaInvalidRequestError);

    expect(pages).toEqual([]);
    expect(fake.calls).toEqual([]);
  });
});

describe('refreshPostStatus', () => {
  it('writes status and permalink to the local row', async () => {
    const { deps } = setup([published]);
    const store = memoryPostStore();
    const { row } = await store.claim(PAGE, {
      idempotencyKey: 'alpha-1',
      draftId: null,
      scheduledAt: SLOT,
    });
    await store.markRemote(PAGE, row.id, { fbPostId: FB_POST, status: 'scheduled' });

    await expect(refreshPostStatus({ ...deps, store }, PAGE, FB_POST)).resolves.toMatchObject({
      status: 'published',
      updated: true,
    });

    expect(store.rows).toMatchObject([{ status: 'published', permalink: PERMALINK }]);
  });

  it('says that there is no local row', async () => {
    const { deps } = setup([published]);

    await expect(
      refreshPostStatus({ ...deps, store: memoryPostStore() }, PAGE, FB_POST),
    ).resolves.toMatchObject({ status: 'published', updated: false });
  });
});

describe.skipIf(!hasTestDb())('refreshPostStatus with the database store', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, { id: PAGE, fbPageId: FB_PAGE, name: PAGE, niche: 'news' });
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('updates the row once it exists', async () => {
    const { deps } = setup([published, published]);
    const withStore = { ...deps, store: dbPostStore(testDb.db) };

    await expect(refreshPostStatus(withStore, PAGE, FB_POST)).resolves.toMatchObject({
      updated: false,
    });

    const { row } = await claimPost(testDb.db, PAGE, {
      idempotencyKey: 'alpha-1',
      draftId: null,
      scheduledAt: SLOT,
    });
    await markPostRemote(testDb.db, PAGE, row.id, { fbPostId: FB_POST, status: 'scheduled' });

    await expect(refreshPostStatus(withStore, PAGE, FB_POST)).resolves.toMatchObject({
      updated: true,
    });
    expect(await getPostByFbId(testDb.db, PAGE, FB_POST)).toMatchObject({
      status: 'published',
      permalink: PERMALINK,
    });
  });
});
