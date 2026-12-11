// QA edge cases for the publish flow: concurrency, the failure classes of `/feed`, input bounds.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByKey } from '../../src/db/repositories/posts.js';
import {
  MetaInvalidRequestError,
  MetaPermissionError,
  MetaPublishInProgressError,
  MetaRateLimitError,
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
import { FAKE_APP_SECRET, type FakeRoute, graphFake } from '../helpers/graph-fake.js';

const PAGE = asPageId('alpha-news');
const OTHER = asPageId('beta-tech');
const FB_PAGE = '1000000000000001';
const FB_POST = '1000000000000001_3000000000000001';
const NOW = new Date('2026-01-01T00:00:00.000Z');
const AT = new Date('2026-01-02T08:30:00.000Z');
const MAX_BYTES = 100;

const photoPath = `/${FB_PAGE}/photos`;
const feedPath = `/${FB_PAGE}/feed`;
const photoOk: FakeRoute = { method: 'POST', path: photoPath, fixture: 'publish/photo.json' };
const feedOk: FakeRoute = { method: 'POST', path: feedPath, fixture: 'publish/feed.json' };
const feedError = (status: number, code: number, times = 1): FakeRoute => ({
  method: 'POST',
  path: feedPath,
  status,
  times,
  body: { error: { message: 'refused', code } },
});

let dir: string;
let request: PublishRequest;

const jpegOfSize = (size: number) => {
  const bytes = Buffer.alloc(size);
  bytes.set([0xff, 0xd8, 0xff]);
  return bytes;
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'publish-edge-'));
  await writeFile(join(dir, 'photo.jpg'), jpegOfSize(8));
  await writeFile(join(dir, 'exact.jpg'), jpegOfSize(MAX_BYTES));
  await writeFile(join(dir, 'over.jpg'), jpegOfSize(MAX_BYTES + 1));
  await writeFile(join(dir, 'empty.jpg'), Buffer.alloc(0));
  await writeFile(join(dir, 'short.jpg'), Buffer.from([0xff, 0xd8]));
  await mkdir(join(dir, 'folder.jpg'));
  request = {
    pageId: PAGE,
    fbPageId: FB_PAGE,
    idempotencyKey: 'edge-key',
    imagePath: join(dir, 'photo.jpg'),
    caption: 'caption',
    mode: { kind: 'scheduled', at: AT },
  };
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setup(routes: FakeRoute[], store: PostStore = memoryPostStore(), fetchFn?: typeof fetch) {
  const fake = graphFake(routes);
  const config = MetaConfigSchema.parse({ photo: { maxBytes: MAX_BYTES } });
  const graph = new GraphClient({
    config,
    appSecret: FAKE_APP_SECRET,
    fetch: fetchFn ?? fake.fetch,
    random: () => 0.5,
    sleep: () => Promise.resolve(),
  });
  const publisher = createMetaPublisher({
    graph,
    tokens: { tokenFor: () => Promise.resolve(new AccessToken('EAAB-FAKE-EDGE-000000', 'page')) },
    store,
    config,
    now: () => NOW,
  });
  const paths = () => fake.calls.map((call) => call.path);
  return { publisher, fake, paths };
}

const rowsOf = (store: ReturnType<typeof memoryPostStore>) =>
  store.rows.map((row) => ({ status: row.status, fbPostId: row.fbPostId }));

/** After `hold()`, uploads stay open until `release()`, so that a second call overlaps the first. */
function gatedUploads(routes: FakeRoute[], store: PostStore) {
  const fake = graphFake(routes);
  let open = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  const fetchFn: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (open && url.includes('/photos')) await gate;
    return fake.fetch(input, init);
  };
  const { publisher } = setup([], store, fetchFn);
  return {
    publisher,
    paths: () => fake.calls.map((call) => call.path),
    hold: () => {
      open = true;
    },
    release: () => release(),
  };
}

/** Two overlapping calls: the one that loses the key must fail while the winner is still uploading. */
async function overlap(run: ReturnType<typeof gatedUploads>, req: PublishRequest) {
  run.hold();
  const calls = [run.publisher.publishPhotoPost(req), run.publisher.publishPhotoPost(req)];
  const loser = await Promise.race(
    calls.map((call) =>
      call.then(
        () => 'fulfilled' as const,
        (error: unknown) => error,
      ),
    ),
  );
  run.release();
  const results = await Promise.allSettled(calls);
  return { loser, statuses: results.map((result) => result.status).sort() };
}

describe('publishPhotoPost edge cases', () => {
  it('creates one post when the same key is published concurrently', async () => {
    const run = gatedUploads([photoOk, feedOk], memoryPostStore());

    const { loser, statuses } = await overlap(run, request);

    expect(loser).toBeInstanceOf(MetaPublishInProgressError);
    expect(statuses).toEqual(['fulfilled', 'rejected']);
    expect(run.paths()).toEqual([photoPath, feedPath]);
  });

  it('lets only one of two concurrent retries of a failed post through', async () => {
    const store = memoryPostStore();
    const run = gatedUploads([photoOk, feedError(403, 200), photoOk, feedOk], store);
    await expect(run.publisher.publishPhotoPost(request)).rejects.toThrow(MetaPermissionError);
    expect(rowsOf(store)).toEqual([{ status: 'failed', fbPostId: null }]);

    const { loser, statuses } = await overlap(run, request);

    expect(loser).toBeInstanceOf(MetaPublishInProgressError);
    expect(statuses).toEqual(['fulfilled', 'rejected']);
    expect(run.paths()).toEqual([photoPath, feedPath, photoPath, feedPath]);
  });

  it('frees the key when the throttle on /feed outlasts every attempt', async () => {
    const store = memoryPostStore();
    const { publisher, paths } = setup([photoOk, feedError(400, 613, 4)], store);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaRateLimitError);

    expect(paths()).toHaveLength(5);
    expect(rowsOf(store)).toEqual([{ status: 'failed', fbPostId: null }]);
  });

  it('keeps the key when a throttled /feed repeat then fails with a 500', async () => {
    const store = memoryPostStore();
    const { publisher, paths } = setup(
      [photoOk, feedError(400, 613), feedError(500, 1)],
      store,
    );

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaTransientError);

    expect(paths()).toEqual([photoPath, feedPath, feedPath]);
    expect(rowsOf(store)).toEqual([{ status: 'pending', fbPostId: null }]);
  });

  it.each([
    ['the connection drops', () => Promise.reject(new TypeError('socket hang up'))],
    ['the body is unreadable', () => Promise.resolve(new Response('<html>', { status: 200 }))],
    ['the body is null', () => Promise.resolve(new Response('null', { status: 200 }))],
  ])('keeps the key when on /feed %s', async (_name, answer) => {
    const store = memoryPostStore();
    let feedCalls = 0;
    const fetchFn: typeof fetch = (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes('/feed')) {
        return Promise.resolve(new Response('{"id":"2000000000000001"}'));
      }
      feedCalls += 1;
      return answer();
    };
    const { publisher } = setup([], store, fetchFn);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow();
    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaPublishInProgressError);

    expect(feedCalls).toBe(1);
    expect(rowsOf(store)).toEqual([{ status: 'pending', fbPostId: null }]);
  });

  it('frees the key when every upload attempt fails with a 500', async () => {
    const store = memoryPostStore();
    const down: FakeRoute = { method: 'POST', path: photoPath, status: 500, times: 4, body: {} };
    const { publisher, paths } = setup([down], store);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaTransientError);

    expect(paths()).toEqual([photoPath, photoPath, photoPath, photoPath]);
    expect(rowsOf(store)).toEqual([{ status: 'failed', fbPostId: null }]);
    expect(store.events.map((event) => event.type)).toEqual(['meta.post.failed']);
  });

  it('refuses a key of another page without any call', async () => {
    const store = memoryPostStore();
    await store.claim(OTHER, { idempotencyKey: 'edge-key', draftId: null, scheduledAt: AT });
    const { publisher, paths } = setup([], store);

    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(
      'idempotency key belongs to another page',
    );

    expect(paths()).toEqual([]);
  });

  it('reports a reused immediate post as published', async () => {
    const { publisher, paths } = setup([photoOk, feedOk]);
    const now: PublishRequest = { ...request, mode: { kind: 'now' } };
    await publisher.publishPhotoPost(now);

    await expect(publisher.publishPhotoPost(now)).resolves.toMatchObject({
      status: 'published',
      scheduledAt: null,
      reused: true,
    });
    expect(paths()).toHaveLength(2);
  });

  it.each([
    ['an image of exactly maxBytes', () => ({ imagePath: join(dir, 'exact.jpg') })],
    ['a caption of exactly 63206 characters', () => ({ caption: 'a'.repeat(63_206) })],
  ])('accepts %s', async (_name, change) => {
    const { publisher } = setup([photoOk, feedOk]);

    await expect(publisher.publishPhotoPost({ ...request, ...change() })).resolves.toMatchObject({
      fbPostId: FB_POST,
    });
  });

  it.each(['over.jpg', 'empty.jpg', 'short.jpg', 'folder.jpg'])(
    'refuses %s with no code, claim or call',
    async (file) => {
      const store = memoryPostStore();
      const { publisher, paths } = setup([], store);

      const outcome = publisher.publishPhotoPost({ ...request, imagePath: join(dir, file) });

      await expect(outcome).rejects.toThrow(MetaInvalidRequestError);
      await expect(outcome).rejects.toMatchObject({ code: null });
      expect(store.rows).toEqual([]);
      expect(paths()).toEqual([]);
    },
  );
});

describe.skipIf(!hasTestDb())('publish edge cases on the database', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const id of [PAGE, OTHER]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('gives one of several concurrent claims the key', async () => {
    const claims = await Promise.all(
      Array.from({ length: 8 }, () =>
        claimPost(testDb.db, PAGE, {
          idempotencyKey: 'race',
          draftId: null,
          scheduledAt: AT,
        }),
      ),
    );

    expect(claims.filter((claim) => claim.created)).toHaveLength(1);
    expect(new Set(claims.map((claim) => claim.row.id)).size).toBe(1);
  });

  it('retries a failed post once and stores the new time', async () => {
    const later = new Date('2026-01-03T09:00:00.000Z');
    const { publisher, paths } = setup(
      [feedError(403, 200), photoOk, photoOk, feedOk],
      dbPostStore(testDb.db),
    );
    await expect(publisher.publishPhotoPost(request)).rejects.toThrow(MetaPermissionError);

    const retry: PublishRequest = { ...request, mode: { kind: 'scheduled', at: later } };
    const results = await Promise.allSettled([
      publisher.publishPhotoPost(retry),
      publisher.publishPhotoPost(retry),
    ]);

    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(paths().filter((path) => path === feedPath)).toHaveLength(2);
    expect(await getPostByKey(testDb.db, PAGE, 'edge-key')).toMatchObject({
      status: 'scheduled',
      fbPostId: FB_POST,
      scheduledAt: later,
    });
  });
});
