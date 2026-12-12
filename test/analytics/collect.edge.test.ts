// Edge cases of the collector, and its seam with the real status and insights readers.
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type AnalyticsReader, collectPage, collectPages } from '../../src/analytics/collect.js';
import { loadConfig, type LoadedConfig } from '../../src/core/config/loader.js';
import { asPageId, type PageId, type RunId } from '../../src/core/ids.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByFbId, markPostRemote } from '../../src/db/repositories/posts.js';
import { mapGraphError, MetaAuthError, MetaRateLimitError } from '../../src/meta/errors.js';
import type { GraphClient } from '../../src/meta/http.js';
import { getPageInsights, getPostInsights } from '../../src/meta/insights.js';
import { getPostStatus, type MetaReadDeps } from '../../src/meta/status.js';
import { AccessToken } from '../../src/meta/token.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const runId = 'run-collect-edge' as RunId;

const NOW = new Date('2026-03-20T12:00:00Z');
const HOUR = 3_600_000;
const hoursFromNow = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

describe.skipIf(!hasTestDb())('metrics collector edge cases', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let config: LoadedConfig;
  let calls: string[];
  let failures: Map<string, Error>;
  let views: number;
  let sequence = 0;

  const reader: AnalyticsReader = {
    getPostStatus: (fbPostId) => {
      calls.push(`status ${fbPostId}`);
      const failure = failures.get(`status ${fbPostId}`);
      if (failure) return Promise.reject(failure);
      return Promise.resolve({
        fbPostId,
        status: 'published',
        scheduledAt: null,
        publishedAt: null,
        permalink: null,
      });
    },
    getPostInsights: (fbPostId) => {
      calls.push(`post ${fbPostId}`);
      const failure = failures.get(`post ${fbPostId}`);
      if (failure) return Promise.reject(failure);
      return Promise.resolve({
        fbPostId,
        metrics: { post_media_view: views },
        unsupported: [],
        fetchedAt: NOW,
      });
    },
    getPageInsights: (fbPageId) => {
      calls.push(`page ${fbPageId}`);
      const failure = failures.get(`page ${fbPageId}`);
      if (failure) return Promise.reject(failure);
      return Promise.resolve({ fbPageId, series: {}, unsupported: [] });
    },
  };

  const fbPageId = (pageId: PageId) => config.pages.get(pageId)!.facebookPageId;

  const deps = (use: AnalyticsReader = reader) => ({
    db: testDb.db,
    app: config.app,
    profiles: config.pages,
    reader: use,
    runId,
  });

  const run = (now = NOW, dryRun = false) => collectPage(deps(), alpha, { now, dryRun });

  const post = async (
    age: number,
    status: 'scheduled' | 'published' = 'published',
    pageId: PageId = alpha,
  ) => {
    const n = ++sequence;
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `edge-${n}`,
      draftId: null,
      scheduledAt: hoursFromNow(-age),
    });
    const fbPostId = `${fbPageId(pageId)}_${n}`;
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId, status });
    return fbPostId;
  };

  const rows = async (fbPostId: string) =>
    (
      await sql<{ window: string; metrics: unknown }>`
        select m."window", m.metrics from post_metrics m join posts p on p.id = m.post_id
        where p.fb_post_id = ${fbPostId} order by m."window"`.execute(testDb.db)
    ).rows;

  const statusOf = async (fbPostId: string) =>
    (await getPostByFbId(testDb.db, alpha, fbPostId))?.status;

  beforeAll(async () => {
    config = await loadConfig(
      fileURLToPath(new URL('../fixtures/config/valid', import.meta.url)),
    );
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: fbPageId(id), name: id, niche: 'news' });
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  beforeEach(async () => {
    await sql`truncate posts, post_metrics, page_snapshots, events cascade`.execute(testDb.db);
    calls = [];
    failures = new Map();
    views = 1;
  });

  it('is due at exactly 24 h and overdue at exactly the threshold', async () => {
    const overdueAge = 24 + config.app.analytics.collect.overdueAfterHours;
    await post(23.99);
    const exact = await post(24);
    const late = await post(overdueAge);
    const almost = await post(overdueAge - 0.01);

    expect(await run()).toMatchObject({ collected: 3, overdue: 1, skipped: 0 });
    expect(calls.filter((call) => call.startsWith('post '))).toEqual(
      [late, almost, exact].map((id) => `post ${id}`),
    );
  });

  it('adds the 7d row later and leaves the 24h row as it was', async () => {
    const a = await post(30);
    await run();
    views = 2;

    expect(await run(hoursFromNow(150))).toMatchObject({ collected: 1 });
    expect(await rows(a)).toEqual([
      { window: '24h', metrics: { post_media_view: 1 } },
      { window: '7d', metrics: { post_media_view: 2 } },
    ]);
  });

  it('goes on when the first status check of a scheduled post fails', async () => {
    const a = await post(30, 'scheduled');
    const b = await post(26);
    failures.set(`status ${a}`, new MetaRateLimitError('slow down'));

    expect(await run()).toMatchObject({ collected: 1, errors: 1, deleted: 0 });
    expect(calls).not.toContain(`post ${a}`);
    expect(await statusOf(a)).toBe('scheduled');
    expect(await rows(b)).toHaveLength(1);
  });

  it('does not mark a post deleted when the check after not-found fails', async () => {
    const a = await post(30);
    failures.set(`post ${a}`, mapGraphError({ httpStatus: 400, body: notFoundBody }));
    failures.set(`status ${a}`, new MetaRateLimitError('slow down'));

    expect(await run()).toMatchObject({ collected: 0, errors: 1, deleted: 0 });
    expect(await statusOf(a)).toBe('published');
  });

  it('stops the page and records the event when a status check is refused', async () => {
    const a = await post(40, 'scheduled');
    await post(30);
    await post(26);
    failures.set(`status ${a}`, new MetaAuthError('token expired'));

    const report = await run();

    expect(report).toMatchObject({ collected: 0, errors: 1, skipped: 2 });
    expect(calls).toEqual([`status ${a}`]);
    const [event] = await listEvents(testDb.db, alpha, { type: 'analytics.collect' });
    expect(event?.payload).toMatchObject({ errors: 1, skipped: 2 });
  });

  it('keeps the post numbers when the page insights call is refused', async () => {
    const a = await post(30);
    failures.set(`page ${fbPageId(alpha)}`, new MetaAuthError('token expired'));

    expect(await run()).toMatchObject({ collected: 1, errors: 1, skipped: 0, snapshots: 0 });
    expect(await rows(a)).toHaveLength(1);
    expect(await listEvents(testDb.db, alpha, { type: 'analytics.collect' })).toHaveLength(1);
  });

  it('collects only the pages that were asked for', async () => {
    const a = await post(30);
    const b = await post(30, 'published', beta);

    const result = await collectPages(deps(), { now: NOW, dryRun: false, pageKeys: [beta] });

    expect(result.pages.map((report) => report.pageId)).toEqual([beta]);
    expect(await rows(a)).toEqual([]);
    expect(await rows(b)).toHaveLength(1);
    expect(await listEvents(testDb.db, alpha)).toEqual([]);
  });

  describe('with the real status and insights readers', () => {
    const tokens = { tokenFor: () => Promise.resolve(new AccessToken('fake-page-token', 'test')) };

    /** `answer` returns the response body of a GET, or throws what the Graph client would. */
    const realReader = (answer: (path: string, query: Record<string, unknown>) => unknown) => {
      const graph = {
        request: (request: { method: string; path: string; query?: Record<string, unknown> }) => {
          expect(request.method).toBe('GET');
          return new Promise((resolve) => resolve(answer(request.path, request.query ?? {})));
        },
      } as unknown as GraphClient;
      const read: MetaReadDeps = { graph, tokens, config: config.app.meta };
      return {
        getPostStatus: (id) => getPostStatus(read, id),
        getPostInsights: (id, metrics) => getPostInsights(read, id, metrics),
        getPageInsights: (id, range, metrics) => getPageInsights(read, id, range, metrics),
      } satisfies AnalyticsReader;
    };

    const collect = (use: AnalyticsReader) =>
      collectPage(deps(use), alpha, { now: NOW, dryRun: false });

    it('marks a post Meta no longer has as deleted, once', async () => {
      const gone = await post(30);
      const use = realReader((path) => {
        if (path.startsWith(`/${gone}`)) {
          throw mapGraphError({ httpStatus: 400, body: notFoundBody });
        }
        return { data: [] };
      });

      expect(await collect(use)).toMatchObject({ deleted: 1, errors: 0, collected: 0 });
      expect(await statusOf(gone)).toBe('deleted');
      expect(await rows(gone)).toEqual([]);
      expect(await collect(use)).toMatchObject({ deleted: 0, errors: 0, skipped: 0 });
    });

    it('marks a deleted post whose insights are refused metric by metric', async () => {
      const gone = await post(30);
      const next = await post(26);
      const use = realReader((path) => {
        if (path === `/${gone}/insights`) {
          throw mapGraphError({ httpStatus: 400, body: { error: { code: 100 } } });
        }
        if (path === `/${gone}`) throw mapGraphError({ httpStatus: 400, body: notFoundBody });
        if (path === `/${next}/insights`) {
          return { data: [{ name: 'post_media_view', values: [{ value: 7 }] }] };
        }
        return { data: [] };
      });

      expect(await collect(use)).toMatchObject({ deleted: 1, errors: 0, collected: 1 });
      expect(await statusOf(gone)).toBe('deleted');
      expect(await rows(gone)).toEqual([]);
      expect(await rows(next)).toEqual([{ window: '24h', metrics: { post_media_view: 7 } }]);
    });
  });
});

const notFoundBody = { error: { code: 100, error_subcode: 33, message: 'Unsupported get request' } };
