import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { getPostByKey } from '../../src/db/repositories/posts.js';
import {
  MetaAuthError,
  MetaInvalidRequestError,
  MetaPublishInProgressError,
  MetaScheduleWindowError,
  MetaTransientError,
} from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import {
  type PostStore,
  type PublishRequest,
  createMetaPublisher,
  dbPostStore,
  memoryPostStore,
} from '../../src/meta/publish.js';
import { AccessToken } from '../../src/meta/token.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import { FAKE_APP_SECRET, type FakeRoute, graphFake, loadMetaFixture } from '../helpers/graph-fake.js';

const PAGE = asPageId('alpha-news');
const FB_PAGE = '1000000000000001';
const PAGE_TOKEN = 'EAAB-FAKE-PAGE-TOKEN-000000';
const NOW = new Date('2026-01-01T00:00:00.000Z');
const AT = new Date('2026-01-02T08:30:00.500Z');
const CAPTION = 'Caption that must stay out of the events';
const FB_POST = '1000000000000001_3000000000000001';

const photoPath = `/${FB_PAGE}/photos`;
const feedPath = `/${FB_PAGE}/feed`;
const photoOk: FakeRoute = { method: 'POST', path: photoPath, fixture: 'publish/photo.json' };
const feedOk: FakeRoute = { method: 'POST', path: feedPath, fixture: 'publish/feed.json' };
const serverError = (path: string): FakeRoute => ({
  method: 'POST',
  path,
  status: 500,
  body: { error: { message: 'server trouble', code: 1 } },
});
const expiredToken: FakeRoute = {
  method: 'POST',
  path: photoPath,
  status: 400,
  body: loadMetaFixture<{ body: unknown }>('errors/190.json').body,
};

let dir: string;
let request: PublishRequest;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'publish-test-'));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  await writeFile(join(dir, 'photo.jpg'), jpeg);
  await writeFile(join(dir, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
  await writeFile(join(dir, 'photo.gif'), Buffer.from('GIF89a'));
  await writeFile(join(dir, 'big.jpg'), Buffer.concat([jpeg, Buffer.alloc(200)]));
  request = {
    pageId: PAGE,
    fbPageId: FB_PAGE,
    idempotencyKey: 'alpha-2026-01-02-0830',
    imagePath: join(dir, 'photo.jpg'),
    caption: CAPTION,
    mode: { kind: 'scheduled', at: AT },
  };
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setup<S extends PostStore = ReturnType<typeof memoryPostStore>>(
  routes: FakeRoute[],
  opts: { store?: S; maxBytes?: number } = {},
) {
  const fake = graphFake(routes);
  const store = (opts.store ?? memoryPostStore()) as S;
  const config = MetaConfigSchema.parse(
    opts.maxBytes === undefined ? {} : { photo: { maxBytes: opts.maxBytes } },
  );
  const graph = new GraphClient({
    config,
    appSecret: FAKE_APP_SECRET,
    fetch: fake.fetch,
    random: () => 0.5,
    sleep: () => Promise.resolve(),
  });
  const publisher = createMetaPublisher({
    graph,
    tokens: { tokenFor: () => Promise.resolve(new AccessToken(PAGE_TOKEN, 'page')) },
    store,
    config,
    now: () => NOW,
  });
  const paths = () => fake.calls.map((call) => call.path);
  return { publisher, store, fake, paths };
}

const formOf = (form: FormData | URLSearchParams | null | undefined) =>
  Object.fromEntries(form?.entries() ?? []);

describe('publishPhotoPost', () => {
  it('uploads the photo unpublished, then creates the scheduled post', async () => {
    const { publisher, store, fake, paths } = setup([photoOk, feedOk]);

    await expect(publisher.publishPhotoPost(request)).resolves.toEqual({
      postId: '1',
      fbPostId: FB_POST,
      status: 'scheduled',
      scheduledAt: AT,
      reused: false,
    });

    expect(paths()).toEqual([photoPath, feedPath]);
    const [upload, feed] = fake.calls;
    expect(upload?.form).toBeInstanceOf(FormData);
    const { source, ...uploadFields } = formOf(upload?.form);
    expect(uploadFields).toEqual({ published: 'false', temporary: 'true' });
    expect(source).toBeInstanceOf(Blob);
    expect(source).toMatchObject({ type: 'image/jpeg', size: 8 });
    expect(formOf(feed?.form)).toEqual({
      message: CAPTION,
      attached_media: '[{"media_fbid":"2000000000000001"}]',
      published: 'false',
      scheduled_publish_time: String(Math.floor(AT.getTime() / 1000)),
    });
    expect(store.rows).toMatchObject([
      { fbPostId: FB_POST, status: 'scheduled', scheduledAt: AT },
    ]);
  });

  it('publishes at once without a time, from a PNG', async () => {
    const { publisher, store, fake } = setup([photoOk, feedOk]);
    const now: PublishRequest = {
      ...request,
      imagePath: join(dir, 'photo.png'),
      mode: { kind: 'now' },
    };

    await expect(publisher.publishPhotoPost(now)).resolves.toMatchObject({
      status: 'published',
      scheduledAt: null,
    });

    expect(formOf(fake.calls[0]?.form).temporary).toBeUndefined();
    expect(formOf(fake.calls[0]?.form).source).toMatchObject({ type: 'image/png' });
    expect(formOf(fake.calls[1]?.form)).toEqual({
      message: CAPTION,
      attached_media: '[{"media_fbid":"2000000000000001"}]',
      published: 'true',
    });
    expect(store.events.map((event) => event.type)).toEqual(['meta.post.published']);
  });

  it('makes no call for a key that was already published', async () => {
    const { publisher, paths } = setup([photoOk, feedOk]);
    const first = await publisher.publishPhotoPost(request);

    await expect(publisher.publishPhotoPost(request)).resolves.toEqual({
      ...first,
      reused: true,
    });

    expect(paths()).toHaveLength(2);
  });

  it('makes no call for a key that is still pending', async () => {
    const { publisher, store, paths } = setup([]);
    await store.claim(PAGE, {
      idempotencyKey: request.idempotencyKey,
      draftId: null,
      scheduledAt: AT,
    });

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaPublishInProgressError);

    expect(paths()).toEqual([]);
  });

  it('marks a rejected upload as failed and retries it on the next call', async () => {
    const { publisher, store, paths } = setup([expiredToken, photoOk, feedOk]);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaAuthError);
    expect(store.rows).toMatchObject([{ status: 'failed', fbPostId: null }]);
    expect(paths()).toEqual([photoPath]);

    const later = new Date('2026-01-03T09:00:00Z');
    await expect(
      publisher.publishPhotoPost({ ...request, mode: { kind: 'scheduled', at: later } }),
    ).resolves.toMatchObject({ fbPostId: FB_POST, reused: false });
    expect(store.rows).toMatchObject([{ status: 'scheduled', scheduledAt: later }]);
  });

  it('does not repeat a feed call that failed with a 500 and keeps the key', async () => {
    const { publisher, store, paths } = setup([photoOk, serverError(feedPath)]);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaTransientError);

    expect(paths()).toEqual([photoPath, feedPath]);
    expect(store.rows).toMatchObject([{ status: 'pending', fbPostId: null }]);
    expect(store.events.map((event) => event.type)).toEqual(['meta.post.uncertain']);
    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaPublishInProgressError);
    expect(paths()).toHaveLength(2);
  });

  it('keeps the key when the feed answer has no id', async () => {
    const { publisher, store } = setup([photoOk, { method: 'POST', path: feedPath, body: {} }]);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaTransientError);

    expect(store.rows).toMatchObject([{ status: 'pending' }]);
  });

  it('repeats a throttled feed call', async () => {
    const throttled: FakeRoute = {
      method: 'POST',
      path: feedPath,
      status: 400,
      fixture: 'http/error-613.json',
    };
    const { publisher, paths } = setup([photoOk, throttled, feedOk]);

    await expect(publisher.publishPhotoPost(request)).resolves.toMatchObject({ fbPostId: FB_POST });

    expect(paths()).toEqual([photoPath, feedPath, feedPath]);
  });

  it('repeats an upload that failed with a 500', async () => {
    const { publisher, paths } = setup([serverError(photoPath), photoOk, feedOk]);

    await expect(publisher.publishPhotoPost(request)).resolves.toMatchObject({ fbPostId: FB_POST });

    expect(paths()).toEqual([photoPath, photoPath, feedPath]);
  });

  it.each<[string, () => Partial<PublishRequest>, new (message: string) => Error]>([
    [
      'a time outside the window',
      () => ({ mode: { kind: 'scheduled', at: NOW } }),
      MetaScheduleWindowError,
    ],
    ['a missing file', () => ({ imagePath: join(dir, 'none.jpg') }), MetaInvalidRequestError],
    ['a GIF', () => ({ imagePath: join(dir, 'photo.gif') }), MetaInvalidRequestError],
    ['a file that is too large', () => ({ imagePath: join(dir, 'big.jpg') }), MetaInvalidRequestError],
    ['an empty caption', () => ({ caption: '  ' }), MetaInvalidRequestError],
    ['a caption that is too long', () => ({ caption: 'a'.repeat(63_207) }), MetaInvalidRequestError],
  ])('refuses %s before any claim or call', async (_name, change, errorClass) => {
    const { publisher, store, paths } = setup([], { maxBytes: 100 });

    await expect(publisher.publishPhotoPost({ ...request, ...change() })).rejects.toThrow(
      errorClass,
    );

    expect(store.rows).toEqual([]);
    expect(paths()).toEqual([]);
  });

  it('records events with the page, key and error kind, never the caption or a token', async () => {
    const { publisher, store } = setup([expiredToken, photoOk, feedOk]);
    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaAuthError);
    await publisher.publishPhotoPost(request);

    expect(store.events).toMatchObject([
      {
        pageId: PAGE,
        type: 'meta.post.failed',
        payload: { idempotencyKey: request.idempotencyKey, kind: 'auth' },
      },
      {
        pageId: PAGE,
        type: 'meta.post.scheduled',
        payload: { idempotencyKey: request.idempotencyKey, fbPostId: FB_POST },
      },
    ]);
    const text = JSON.stringify(store.events);
    expect(text).not.toContain(CAPTION);
    expect(text).not.toContain(PAGE_TOKEN);
  });
});

describe.skipIf(!hasTestDb())('publishPhotoPost with the database store', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, { id: PAGE, fbPageId: FB_PAGE, name: PAGE, niche: 'news' });
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('creates one remote post for the same key', async () => {
    const { publisher, paths } = setup([photoOk, feedOk], { store: dbPostStore(testDb.db) });

    const first = await publisher.publishPhotoPost(request);
    const second = await publisher.publishPhotoPost(request);

    expect(second).toEqual({ ...first, reused: true });
    expect(paths()).toHaveLength(2);
    expect(await getPostByKey(testDb.db, PAGE, request.idempotencyKey)).toMatchObject({
      fbPostId: FB_POST,
      status: 'scheduled',
    });
    expect(await listEvents(testDb.db, PAGE)).toMatchObject([{ type: 'meta.post.scheduled' }]);
  });
});
