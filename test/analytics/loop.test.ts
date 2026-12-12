import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AnalyticsReader } from '../../src/analytics/collect.js';
import { createAnalyticsCollector } from '../../src/analytics/loop.js';
import { loadConfig, type LoadedConfig } from '../../src/core/config/loader.js';
import { asPageId, type PageId, type RunId } from '../../src/core/ids.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { insertPlaybookVersion, latestPlaybook } from '../../src/db/repositories/playbooks.js';
import { insertPostMetrics } from '../../src/db/repositories/post-metrics.js';
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import type { AnalyticsCollectContext } from '../../src/runner/types.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const runId = 'run-loop-test' as RunId;

const HOUR = 3_600_000;
const NOW = new Date();

const playbook = JSON.parse(
  readFileSync(new URL('../fixtures/analytics/analyst/playbook.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

function fakeReader() {
  return {
    getPostStatus: vi.fn<AnalyticsReader['getPostStatus']>(),
    getPostInsights: vi.fn<AnalyticsReader['getPostInsights']>((fbPostId) =>
      Promise.resolve({
        fbPostId,
        metrics: { post_media_view: 100 },
        unsupported: [],
        fetchedAt: NOW,
      }),
    ),
    getPageInsights: vi.fn<AnalyticsReader['getPageInsights']>((fbPageId) =>
      Promise.resolve({ fbPageId, series: {}, unsupported: [] }),
    ),
  };
}

describe.skipIf(!hasTestDb())('analytics collector', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let config: LoadedConfig;
  let reader: ReturnType<typeof fakeReader>;
  let llm: FakeLlmGateway;
  let sequence = 0;

  async function post(pageId: PageId, ageHours: number, windows: string[] = []) {
    const n = ++sequence;
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `key-${n}`,
      draftId: null,
      scheduledAt: new Date(NOW.getTime() - ageHours * HOUR),
    });
    await markPostRemote(testDb.db, pageId, row.id, {
      fbPostId: `fb-${n}`,
      status: 'published',
    });
    for (const window of windows) {
      await insertPostMetrics(testDb.db, pageId, {
        postId: row.id,
        window,
        metrics: { post_media_view: 100 + n },
        collectedAt: NOW,
      });
    }
    return `fb-${n}`;
  }

  /** Enough collected posts for the analyst, and one post still to collect. */
  async function seed(pageId: PageId) {
    for (let i = 0; i < 10; i += 1) await post(pageId, (8 + i) * 24, ['24h', '7d']);
    return post(pageId, 30);
  }

  const context = (over: Partial<AnalyticsCollectContext> = {}): AnalyticsCollectContext => ({
    db: testDb.db,
    app: config.app,
    profiles: config.pages,
    pageKeys: null,
    runId,
    now: NOW,
    dryRun: false,
    ...over,
  });

  const factories = () => ({
    reader: vi.fn((): AnalyticsReader | null => reader),
    llm: vi.fn((): FakeLlmGateway | null => llm),
  });

  const version = async (pageId: PageId) => (await latestPlaybook(testDb.db, pageId))?.version;

  const metricRows = async () =>
    (await sql<{ n: string }>`select count(*) as n from post_metrics`.execute(testDb.db)).rows[0]!.n;

  beforeAll(async () => {
    config = await loadConfig(
      fileURLToPath(new URL('../fixtures/config/valid', import.meta.url)),
    );
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, {
        id,
        fbPageId: config.pages.get(id)!.facebookPageId,
        name: id,
        niche: 'news',
      });
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  beforeEach(async () => {
    await sql`truncate posts, post_metrics, page_snapshots, playbooks, events cascade`.execute(
      testDb.db,
    );
    reader = fakeReader();
    llm = new FakeLlmGateway();
  });

  it('collects every page and runs the analyst for the due page only', async () => {
    await seed(alpha);
    await seed(beta);
    await insertPlaybookVersion(testDb.db, beta, {
      content: playbook,
      model: 'm',
      promptVersion: 'analyst-v1',
      runId: null,
      basedOn: {},
    });
    llm.reply('page_playbook', { input: playbook });
    const deps = factories();

    const result = await createAnalyticsCollector(deps).collect(context());

    expect(result).toEqual({
      collected: 2,
      overdue: 2,
      skipped: 0,
      note: 'pages 2, deleted 0, errors 0, playbooks: 1 new, 1 not due',
    });
    expect(llm.requests.map((request) => request.context.pageId)).toEqual([alpha]);
    expect(await version(alpha)).toBe(1);
    expect(await version(beta)).toBe(1);
    expect(deps.reader).toHaveBeenCalledTimes(1);
    expect(deps.llm).toHaveBeenCalledTimes(1);
  });

  it('only counts in a dry run', async () => {
    await seed(alpha);
    const before = await metricRows();

    const result = await createAnalyticsCollector(factories()).collect(context({ dryRun: true }));

    expect(result).toMatchObject({ collected: 1, overdue: 1, skipped: 0 });
    expect(reader.getPostInsights).not.toHaveBeenCalled();
    expect(reader.getPageInsights).not.toHaveBeenCalled();
    expect(llm.requests).toEqual([]);
    expect(await metricRows()).toBe(before);
    expect(await version(alpha)).toBeUndefined();
    expect(await listEvents(testDb.db, alpha)).toEqual([]);
  });

  it('skips the collection without a Meta token and still runs the analyst', async () => {
    await seed(alpha);
    llm.reply('page_playbook', { input: playbook });

    const result = await createAnalyticsCollector({
      reader: () => null,
      llm: () => llm,
    }).collect(context());

    expect(result).toEqual({
      collected: 0,
      overdue: 0,
      skipped: 0,
      note: 'meta: skipped, playbooks: 1 new, 0 not due, 1 not enough data',
    });
    expect(await version(alpha)).toBe(1);
  });

  it('skips the analyst without an llm', async () => {
    await seed(alpha);

    const result = await createAnalyticsCollector({
      reader: () => reader,
      llm: () => null,
    }).collect(context());

    expect(result.note).toBe('pages 2, deleted 0, errors 0, analyst: no llm');
  });

  it.each([
    [
      'throws',
      () => {
        throw new Error('boom');
      },
    ],
    ['is refused', () => ({ refusal: true as const })],
  ])('goes on to the next page when the analyst %s', async (_, first) => {
    await seed(alpha);
    await seed(beta);
    llm.reply('page_playbook', first);
    llm.reply('page_playbook', { input: playbook });

    const result = await createAnalyticsCollector(factories()).collect(context());

    expect(result.note).toBe(
      'pages 2, deleted 0, errors 0, playbooks: 1 new, 0 not due, failed: alpha-news',
    );
    expect(await version(alpha)).toBeUndefined();
    expect(await version(beta)).toBe(1);
  });

  it('touches only the pages it is given', async () => {
    const mine = await seed(alpha);
    await seed(beta);
    llm.reply('page_playbook', { input: playbook });

    const result = await createAnalyticsCollector(factories()).collect(
      context({ pageKeys: [alpha] }),
    );

    expect(result.collected).toBe(1);
    expect(reader.getPostInsights.mock.calls.map(([id]) => id)).toEqual([mine]);
    expect(reader.getPageInsights).toHaveBeenCalledTimes(1);
    expect(await version(beta)).toBeUndefined();
    expect(await listEvents(testDb.db, beta)).toEqual([]);
  });
});
