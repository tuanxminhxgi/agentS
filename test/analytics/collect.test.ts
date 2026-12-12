import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AnalyticsReader,
  type CollectDeps,
  collectPage,
  collectPages,
} from '../../src/analytics/collect.js';
import { loadConfig, type LoadedConfig } from '../../src/core/config/loader.js';
import { asPageId, type PageId, type RunId } from '../../src/core/ids.js';
import { createLogger } from '../../src/core/logger.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { insertPageSnapshot, listPageSnapshots } from '../../src/db/repositories/page-snapshots.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByFbId, markPostRemote } from '../../src/db/repositories/posts.js';
import {
  MetaAuthError,
  MetaNotFoundError,
  MetaRateLimitError,
  MetaTransientError,
} from '../../src/meta/errors.js';
import type { PageInsights, PostInsights } from '../../src/meta/insights.js';
import type { RemotePostStatus } from '../../src/meta/status.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const runId = 'run-collect-test' as RunId;

const NOW = new Date('2026-03-20T12:00:00Z');
const HOUR = 3_600_000;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/analytics/collect/${name}`, import.meta.url), 'utf8'),
  ) as T;

const postInsights = fixture<Pick<PostInsights, 'metrics' | 'unsupported'>>('post-insights.json');
const statuses =
  fixture<Record<RemotePostStatus['status'], Omit<RemotePostStatus, 'fbPostId'>>>(
    'post-status.json',
  );
const pageRaw = fixture<{
  series: Record<string, { endTime: string; value: number }[]>;
  unsupported: string[];
}>('page-insights.json');
const pageSeries: PageInsights['series'] = Object.fromEntries(
  Object.entries(pageRaw.series).map(([name, points]) => [
    name,
    points.map(({ endTime, value }) => ({ endTime: new Date(endTime), value })),
  ]),
);

interface Call {
  method: keyof AnalyticsReader;
  id: string;
  metrics?: string[];
  range?: { since: Date; until: Date };
}

/** A mocked Meta: fixtures by default, with per-id overrides. It has no write method. */
function fakeReader() {
  const calls: Call[] = [];
  const status = new Map<string, RemotePostStatus['status']>();
  const insights = new Map<string, Error | Partial<PostInsights>>();
  const pages = new Map<string, Error | Partial<PageInsights>>();
  const reader: AnalyticsReader = {
    getPostStatus: (fbPostId) => {
      calls.push({ method: 'getPostStatus', id: fbPostId });
      return Promise.resolve({ fbPostId, ...statuses[status.get(fbPostId) ?? 'published'] });
    },
    getPostInsights: (fbPostId, metrics) => {
      calls.push({ method: 'getPostInsights', id: fbPostId, metrics });
      const reply = insights.get(fbPostId);
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({ fbPostId, ...postInsights, fetchedAt: NOW, ...reply });
    },
    getPageInsights: (fbPageId, range, metrics) => {
      calls.push({ method: 'getPageInsights', id: fbPageId, range, metrics });
      const reply = pages.get(fbPageId);
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({ fbPageId, series: pageSeries, unsupported: [], ...reply });
    },
  };
  const of = (method: keyof AnalyticsReader) =>
    calls.filter((call) => call.method === method).map((call) => call.id);
  return { reader, calls, status, insights, pages, of };
}

describe.skipIf(!hasTestDb())('metrics collector', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let config: LoadedConfig;
  let meta: ReturnType<typeof fakeReader>;
  let sequence = 0;

  const fbPageId = (pageId: PageId) => config.pages.get(pageId)!.facebookPageId;

  const deps = (
    collect: Partial<LoadedConfig['app']['analytics']['collect']> = {},
    extra: Partial<CollectDeps> = {},
  ): CollectDeps => ({
    db: testDb.db,
    app: {
      ...config.app,
      analytics: {
        ...config.app.analytics,
        collect: { ...config.app.analytics.collect, snapshotBackfillDays: 3, ...collect },
      },
    },
    profiles: config.pages,
    reader: meta.reader,
    runId,
    ...extra,
  });

  const run = (pageId: PageId = alpha, collect = {}, dryRun = false, now = NOW) =>
    collectPage(deps(collect), pageId, { now, dryRun });

  const post = async (
    age: number,
    status: 'scheduled' | 'published' = 'published',
    pageId: PageId = alpha,
  ) => {
    const n = ++sequence;
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `key-${n}`,
      draftId: null,
      scheduledAt: hoursAgo(age),
    });
    const fbPostId = `${fbPageId(pageId)}_${n}`;
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId, status });
    return fbPostId;
  };

  const statusOf = async (fbPostId: string) =>
    (await getPostByFbId(testDb.db, alpha, fbPostId))?.status;

  const rows = async (fbPostId: string) =>
    (
      await sql<{ window: string; metrics: unknown }>`
        select m."window", m.metrics from post_metrics m join posts p on p.id = m.post_id
        where p.fb_post_id = ${fbPostId} order by m."window"`.execute(testDb.db)
    ).rows;

  const snapshots = (pageId: PageId = alpha) =>
    listPageSnapshots(testDb.db, pageId, { since: '2026-01-01', until: '2026-12-31' });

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
    meta = fakeReader();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('collects the 24h window once, and records an event with the counts only', async () => {
    const a = await post(30);

    const first = await run();

    expect(first).toEqual({
      pageId: alpha,
      collected: 1,
      overdue: 1,
      deleted: 0,
      errors: 0,
      skipped: 0,
      snapshots: 3,
      unsupported: [],
    });
    expect(meta.calls.filter((call) => call.method === 'getPostInsights')).toEqual([
      { method: 'getPostInsights', id: a, metrics: config.app.meta.insights.postMetrics },
    ]);
    expect(meta.of('getPostStatus')).toEqual([]);
    expect(await rows(a)).toEqual([{ window: '24h', metrics: postInsights.metrics }]);

    meta.calls.length = 0;
    expect(await run()).toMatchObject({ collected: 0, overdue: 0, snapshots: 0 });
    expect(meta.calls).toEqual([]);

    const events = await listEvents(testDb.db, alpha, { type: 'analytics.collect' });
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ page_id: alpha, run_id: runId, stage: 'analytics' });
    expect(events[1]!.payload).toEqual({
      collected: 1,
      overdue: 1,
      deleted: 0,
      errors: 0,
      skipped: 0,
      snapshots: 3,
      unsupported: [],
    });
  });

  it('catches up every missed window, and counts which ones are overdue', async () => {
    const b = await post(8 * 24);
    const c = await post(25);

    const report = await run();

    expect(report).toMatchObject({ collected: 3, overdue: 2 });
    expect((await rows(b)).map((row) => row.window)).toEqual(['24h', '7d']);
    expect((await rows(c)).map((row) => row.window)).toEqual(['24h']);
    expect(meta.of('getPostInsights')).toEqual([b, c]);
  });

  it('marks a scheduled post deleted on Facebook and goes on', async () => {
    const d = await post(30, 'scheduled');
    const e = await post(26);
    meta.status.set(d, 'deleted');

    const report = await run();

    expect(report).toMatchObject({ collected: 1, deleted: 1, errors: 0 });
    expect(await statusOf(d)).toBe('deleted');
    expect(await rows(d)).toEqual([]);
    expect(meta.of('getPostInsights')).toEqual([e]);
  });

  it('checks the status of a published post whose insights are not found', async () => {
    const d = await post(30);
    const e = await post(26);
    meta.insights.set(d, new MetaNotFoundError('gone', { code: 100, subcode: 33 }));
    meta.status.set(d, 'deleted');

    const report = await run();

    expect(report).toMatchObject({ collected: 1, deleted: 1, errors: 0 });
    expect(meta.of('getPostStatus')).toEqual([d]);
    expect(await statusOf(d)).toBe('deleted');
    expect(await rows(d)).toEqual([]);
    expect(await rows(e)).toHaveLength(1);
  });

  it('counts an error when a post that is not found still has a published status', async () => {
    const d = await post(30);
    meta.insights.set(d, new MetaNotFoundError('gone'));

    expect(await run()).toMatchObject({ collected: 0, deleted: 0, errors: 1 });
    expect(await statusOf(d)).toBe('published');
  });

  it('asks for the status of a scheduled post only before its first window', async () => {
    const a = await post(30, 'scheduled');

    await run();
    await run(alpha, {}, false, new Date(NOW.getTime() + 150 * HOUR));

    expect(meta.of('getPostStatus')).toEqual([a]);
    expect(await statusOf(a)).toBe('published');
    expect(await rows(a)).toHaveLength(2);
  });

  it('reads no numbers of a post that is still scheduled or that failed', async () => {
    const waiting = await post(30, 'scheduled');
    const failed = await post(29, 'scheduled');
    meta.status.set(waiting, 'scheduled');
    meta.status.set(failed, 'failed');

    expect(await run()).toMatchObject({ collected: 0, skipped: 2, deleted: 0, errors: 0 });
    expect(meta.of('getPostInsights')).toEqual([]);
    expect(await statusOf(waiting)).toBe('scheduled');
    expect(await statusOf(failed)).toBe('failed');
  });

  it('stores no empty row when Meta returns no metric at all', async () => {
    const kept = await post(30);
    const gone = await post(29);
    const nothing = { metrics: {}, unsupported: ['post_clicks'] };
    meta.insights.set(kept, nothing);
    meta.insights.set(gone, nothing);
    meta.status.set(gone, 'deleted');

    expect(await run()).toMatchObject({ collected: 0, errors: 1, deleted: 1 });
    expect(await rows(kept)).toEqual([]);
    expect(await statusOf(gone)).toBe('deleted');
  });

  it('counts a throttled post as an error and collects the next one', async () => {
    const f = await post(30);
    const next = await post(26);
    meta.insights.set(f, new MetaRateLimitError('slow down'));

    expect(await run()).toMatchObject({ collected: 1, errors: 1, snapshots: 3 });
    expect(await rows(f)).toEqual([]);
    expect(await rows(next)).toHaveLength(1);
  });

  it('counts a failed page insights call and keeps the post numbers', async () => {
    await post(30);
    meta.pages.set(fbPageId(alpha), new MetaTransientError('later'));

    expect(await run()).toMatchObject({ collected: 1, errors: 1, snapshots: 0 });
  });

  it('stops a page on an auth error and still collects the next page', async () => {
    const first = await post(40);
    await post(30);
    await post(26);
    const other = await post(30, 'published', beta);
    meta.insights.set(first, new MetaAuthError('token expired'));

    const result = await collectPages(deps(), { now: NOW, dryRun: false, pageKeys: null });

    expect(result.failed).toEqual([]);
    expect(result.pages).toMatchObject([
      { pageId: alpha, collected: 0, errors: 1, skipped: 2, snapshots: 0 },
      { pageId: beta, collected: 1, errors: 0, snapshots: 3 },
    ]);
    expect(meta.of('getPostInsights')).toEqual([first, other]);
    expect(meta.of('getPageInsights')).toEqual([fbPageId(beta)]);
  });

  it('records a page that throws on one scrubbed line, in key order', async () => {
    vi.stubEnv('META_APP_SECRET', 'fake-app-secret-value');
    const a = await post(30);
    await post(30, 'published', beta);
    meta.insights.set(a, new Error('boom fake-app-secret-value\n  at access_token=abc123&x=1'));

    const result = await collectPages(deps(), {
      now: NOW,
      dryRun: false,
      pageKeys: [beta, alpha],
    });

    expect(result.failed).toEqual([
      { pageId: alpha, error: 'boom [REDACTED] at access_token=[REDACTED]&x=1' },
    ]);
    expect(result.pages).toMatchObject([{ pageId: beta, collected: 1 }]);
  });

  it('sums unsupported metric names without repeats and logs them once', async () => {
    const a = await post(30);
    const b = await post(26);
    meta.insights.set(a, { unsupported: ['post_clicks'] });
    meta.insights.set(b, { unsupported: ['post_clicks'] });
    meta.pages.set(fbPageId(alpha), { unsupported: ['page_follows'] });
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    const report = await collectPage(deps({}, { logger }), alpha, { now: NOW, dryRun: false });

    expect(report.unsupported).toEqual(['post_clicks', 'page_follows']);
    expect(lines.filter((line) => line.includes('unsupported metrics'))).toHaveLength(1);
  });

  it('stores one snapshot per completed local day, never today', async () => {
    const report = await run();

    expect(report.snapshots).toBe(3);
    expect(meta.calls).toEqual([
      {
        method: 'getPageInsights',
        id: fbPageId(alpha),
        metrics: config.app.meta.insights.pageMetrics,
        range: {
          since: new Date('2026-03-16T17:00:00Z'),
          until: new Date('2026-03-19T17:00:00Z'),
        },
      },
    ]);
    expect((await snapshots()).map(({ date, metrics }) => ({ date, metrics }))).toEqual([
      { date: '2026-03-17', metrics: { page_media_view: 100, page_follows: 1000 } },
      { date: '2026-03-18', metrics: { page_media_view: 200, page_follows: 1010 } },
      { date: '2026-03-19', metrics: { page_media_view: 300, page_follows: 1025 } },
    ]);

    meta.calls.length = 0;
    expect((await run()).snapshots).toBe(0);
    expect(meta.calls).toEqual([]);
  });

  it('asks only from the oldest missing day on', async () => {
    for (const date of ['2026-03-17', '2026-03-18']) {
      await insertPageSnapshot(testDb.db, alpha, { date, metrics: {}, unsupported: [] });
    }

    expect((await run()).snapshots).toBe(1);
    expect(meta.calls[0]!.range!.since).toEqual(new Date('2026-03-18T17:00:00Z'));
  });

  it('skips posts that are too old or over the cap', async () => {
    const old = await post(31 * 24);
    const first = await post(40);
    const second = await post(30);

    const report = await run(alpha, { maxPostsPerPage: 1 });

    expect(report).toMatchObject({ collected: 1, skipped: 2 });
    expect(meta.of('getPostInsights')).toEqual([first]);
    expect(await rows(old)).toEqual([]);
    expect(await rows(second)).toEqual([]);
  });

  it('only counts what is due in a dry run', async () => {
    const a = await post(8 * 24, 'scheduled');
    await post(25);

    const report = await run(alpha, {}, true);

    expect(report).toMatchObject({ collected: 3, overdue: 2, snapshots: 3 });
    expect(meta.calls).toEqual([]);
    expect(await rows(a)).toEqual([]);
    expect(await snapshots()).toEqual([]);
    expect(await statusOf(a)).toBe('scheduled');
    expect(await listEvents(testDb.db, alpha)).toEqual([]);
  });

  it('skips a page whose profile has no Facebook page id', async () => {
    await post(30);
    const profiles = new Map(config.pages);
    profiles.set(alpha, { ...config.pages.get(alpha)!, facebookPageId: '' });

    const report = await collectPage(deps({}, { profiles }), alpha, { now: NOW, dryRun: false });

    expect(report).toMatchObject({ collected: 0, skipped: 1, snapshots: 0 });
    expect(meta.calls).toEqual([]);
  });
});
