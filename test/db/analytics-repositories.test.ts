import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { insertBrief } from '../../src/db/repositories/briefs.js';
import { insertDraft } from '../../src/db/repositories/drafts.js';
import {
  insertPageSnapshot,
  listPageSnapshots,
  snapshotDates,
} from '../../src/db/repositories/page-snapshots.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import {
  getPlaybookVersion,
  insertPlaybookVersion,
  latestPlaybook,
  listPlaybookVersions,
} from '../../src/db/repositories/playbooks.js';
import * as playbooks from '../../src/db/repositories/playbooks.js';
import {
  insertPostMetrics,
  listDuePosts,
  listPostFacts,
} from '../../src/db/repositories/post-metrics.js';
import {
  claimPost,
  markPostFailed,
  markPostRemote,
  updatePostRemoteStatus,
} from '../../src/db/repositories/posts.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');

const HOUR = 3_600_000;
const NOW = new Date('2026-03-20T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
const ANY_DATE = expect.any(Date) as Date;

const WINDOWS = [
  { name: '24h', hours: 24 },
  { name: '7d', hours: 168 },
];

const playbook = (summary: string) => ({
  content: { summary, doMore: ['b', 'a'], timelyShare: null },
  model: 'm',
  promptVersion: 'analyst-v1',
  runId: null,
  basedOn: { posts: 12 },
});

describe.skipIf(!hasTestDb())('analytics repositories', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let sequence = 0;

  /** A post that reached Facebook as `scheduled`, `age` hours before NOW. */
  const remotePost = async (pageId: PageId, age: number, draftId: string | null = null) => {
    const n = ++sequence;
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `key-${n}`,
      draftId,
      scheduledAt: hoursAgo(age),
    });
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId: `fb-${n}`, status: 'scheduled' });
    return { id: row.id, fbPostId: `fb-${n}` };
  };

  const draftOf = async (
    pageId: PageId,
    attributes: Record<string, unknown>,
    caption: string | null,
  ) => {
    const n = ++sequence;
    const brief = await insertBrief(testDb.db, pageId, {
      slotKey: `slot-${n}`,
      slotAt: NOW,
      articleIds: [],
      content: {},
      attributes,
      status: 'scheduled',
    });
    const draft = await insertDraft(testDb.db, pageId, {
      briefId: brief.row.id,
      version: 1,
      text: 'text',
      caption,
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });
    return draft.row.id;
  };

  const metric = (pageId: PageId, postId: string, window: string, views: number) =>
    insertPostMetrics(testDb.db, pageId, {
      postId,
      window,
      metrics: { post_media_view: views },
      collectedAt: NOW,
    });

  const due = (pageId: PageId, limit = 50) =>
    listDuePosts(testDb.db, pageId, { now: NOW, windows: WINDOWS, maxPostAgeDays: 30, limit });

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const pageId of [alpha, beta]) {
      await upsertPage(testDb.db, { id: pageId, fbPageId: null, name: pageId, niche: 'news' });
    }
  });

  beforeEach(async () => {
    for (const table of [
      'post_metrics',
      'posts',
      'drafts',
      'briefs',
      'page_snapshots',
      'playbooks',
    ] as const) {
      await testDb.db.deleteFrom(table).execute();
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  describe('due windows', () => {
    it('lists the windows that are due and not collected, with their due time', async () => {
      const young = await remotePost(alpha, 30);
      const week = await remotePost(alpha, 8 * 24);
      await metric(alpha, week.id, '24h', 1);
      await remotePost(alpha, 2);

      expect(await due(alpha)).toEqual([
        {
          postId: week.id,
          fbPostId: week.fbPostId,
          scheduledAt: hoursAgo(8 * 24),
          status: 'scheduled',
          due: [{ window: '7d', dueAt: hoursAgo(24) }],
        },
        {
          postId: young.id,
          fbPostId: young.fbPostId,
          scheduledAt: hoursAgo(30),
          status: 'scheduled',
          due: [{ window: '24h', dueAt: hoursAgo(6) }],
        },
      ]);
    });

    it('lists both windows of a late post, and drops it once both are stored', async () => {
      const post = await remotePost(alpha, 8 * 24);
      await updatePostRemoteStatus(testDb.db, alpha, post.fbPostId, {
        status: 'published',
        permalink: null,
      });

      const [late] = await due(alpha);
      expect(late?.status).toBe('published');
      expect(late?.due.map((window) => window.window)).toEqual(['24h', '7d']);

      await metric(alpha, post.id, '24h', 1);
      await metric(alpha, post.id, '7d', 2);
      expect(await due(alpha)).toEqual([]);
    });

    it('leaves out posts that cannot be collected', async () => {
      const deleted = await remotePost(alpha, 30);
      await updatePostRemoteStatus(testDb.db, alpha, deleted.fbPostId, {
        status: 'deleted',
        permalink: null,
      });
      const failed = await remotePost(alpha, 30);
      await markPostFailed(testDb.db, alpha, failed.id);
      await claimPost(testDb.db, alpha, {
        idempotencyKey: 'pending',
        draftId: null,
        scheduledAt: hoursAgo(30),
      });
      const noRemoteId = await remotePost(alpha, 30);
      await testDb.db
        .updateTable('posts')
        .set({ fb_post_id: null })
        .where('id', '=', noRemoteId.id)
        .execute();
      await remotePost(alpha, 31 * 24);
      await remotePost(beta, 30);

      expect(await due(alpha)).toEqual([]);
      expect(await due(beta)).toHaveLength(1);
    });

    it('applies the limit to posts with something due, oldest first', async () => {
      const done = await remotePost(alpha, 50);
      await metric(alpha, done.id, '24h', 1);
      const newer = await remotePost(alpha, 30);
      const older = await remotePost(alpha, 40);

      expect((await due(alpha, 1)).map((post) => post.postId)).toEqual([older.id]);
      expect((await due(alpha, 2)).map((post) => post.postId)).toEqual([older.id, newer.id]);
    });
  });

  describe('post metrics', () => {
    it('stores a window once and keeps the first row', async () => {
      const post = await remotePost(alpha, 30);

      expect(await metric(alpha, post.id, '24h', 1)).toEqual({ created: true });
      expect(await metric(alpha, post.id, '24h', 2)).toEqual({ created: false });

      const rows = await testDb.db.selectFrom('post_metrics').selectAll().execute();
      expect(rows.map((row) => row.metrics)).toEqual([{ post_media_view: 1 }]);
    });

    it('refuses a post of another page', async () => {
      const post = await remotePost(beta, 30);

      await expect(metric(alpha, post.id, '24h', 1)).rejects.toThrow(
        `post ${post.id} not found for page alpha-news`,
      );
      expect(await testDb.db.selectFrom('post_metrics').selectAll().execute()).toEqual([]);
    });
  });

  describe('post facts', () => {
    const facts = (pageId: PageId) =>
      listPostFacts(testDb.db, pageId, { window: '7d', since: hoursAgo(20 * 24), until: NOW });

    it('returns each post with its attributes, caption length and metrics of the window', async () => {
      const attributes = { v: 1, format: 'list' };
      const full = await remotePost(alpha, 240, await draftOf(alpha, attributes, 'Đà Nẵng 🎉'));
      await metric(alpha, full.id, '24h', 1);
      await metric(alpha, full.id, '7d', 7);
      const bare = await remotePost(alpha, 200);
      const gone = await remotePost(alpha, 100, await draftOf(alpha, {}, null));
      await updatePostRemoteStatus(testDb.db, alpha, gone.fbPostId, {
        status: 'deleted',
        permalink: null,
      });

      expect(await facts(alpha)).toEqual([
        {
          postId: full.id,
          scheduledAt: hoursAgo(240),
          status: 'scheduled',
          attributes,
          captionChars: 9,
          metrics: { post_media_view: 7 },
        },
        {
          postId: bare.id,
          scheduledAt: hoursAgo(200),
          status: 'scheduled',
          attributes: null,
          captionChars: null,
          metrics: null,
        },
        {
          postId: gone.id,
          scheduledAt: hoursAgo(100),
          status: 'deleted',
          attributes: null,
          captionChars: null,
          metrics: null,
        },
      ]);
    });

    it('leaves out other pages, posts outside the range and posts that never went out', async () => {
      await remotePost(beta, 100);
      await remotePost(alpha, 21 * 24);
      await remotePost(alpha, -1);
      const failed = await remotePost(alpha, 100);
      await markPostFailed(testDb.db, alpha, failed.id);
      await claimPost(testDb.db, alpha, {
        idempotencyKey: 'pending',
        draftId: null,
        scheduledAt: hoursAgo(100),
      });

      expect(await facts(alpha)).toEqual([]);
      expect(await facts(beta)).toHaveLength(1);
    });
  });

  describe('page snapshots', () => {
    const snapshot = (pageId: PageId, date: string, follows: number) =>
      insertPageSnapshot(testDb.db, pageId, {
        date,
        metrics: { page_follows: follows },
        unsupported: ['page_media_view'],
      });

    it('stores a day once and lists the page days of a range in order', async () => {
      expect(await snapshot(alpha, '2026-03-03', 3)).toEqual({ created: true });
      expect(await snapshot(alpha, '2026-03-03', 99)).toEqual({ created: false });
      await snapshot(alpha, '2026-03-01', 1);
      await snapshot(alpha, '2026-03-02', 2);
      await snapshot(alpha, '2026-03-04', 4);
      await snapshot(beta, '2026-03-02', 50);

      const rows = await listPageSnapshots(testDb.db, alpha, {
        since: '2026-03-02',
        until: '2026-03-03',
      });

      expect(rows).toEqual([
        {
          date: '2026-03-02',
          metrics: { page_follows: 2 },
          unsupported: ['page_media_view'],
          collectedAt: ANY_DATE,
        },
        {
          date: '2026-03-03',
          metrics: { page_follows: 3 },
          unsupported: ['page_media_view'],
          collectedAt: ANY_DATE,
        },
      ]);
      expect(await snapshotDates(testDb.db, alpha, '2026-03-02')).toEqual([
        '2026-03-02',
        '2026-03-03',
        '2026-03-04',
      ]);
    });
  });

  describe('playbooks', () => {
    const insert = (pageId: PageId, summary: string) =>
      insertPlaybookVersion(testDb.db, pageId, playbook(summary));

    it('numbers versions per page and keeps old versions as they were', async () => {
      const first = await insert(alpha, 'one');
      const stored = JSON.stringify((await getPlaybookVersion(testDb.db, alpha, 1))?.content);
      expect((await insert(alpha, 'two')).version).toBe(2);
      expect((await insert(alpha, 'three')).version).toBe(3);
      expect((await insert(beta, 'other')).version).toBe(1);

      expect(first).toEqual({
        ...playbook('one'),
        id: first.id,
        pageId: alpha,
        version: 1,
        createdAt: ANY_DATE,
      });
      expect(await latestPlaybook(testDb.db, alpha)).toMatchObject({ version: 3 });
      expect(await latestPlaybook(testDb.db, beta)).toMatchObject({ version: 1, pageId: beta });
      expect(JSON.stringify((await getPlaybookVersion(testDb.db, alpha, 1))?.content)).toBe(stored);
      expect(await getPlaybookVersion(testDb.db, beta, 2)).toBeUndefined();
      const newest = await listPlaybookVersions(testDb.db, alpha, { limit: 2 });
      expect(newest.map((row) => row.version)).toEqual([3, 2]);
    });

    it('has nothing for a page without a playbook', async () => {
      await insert(alpha, 'one');

      expect(await latestPlaybook(testDb.db, beta)).toBeUndefined();
      expect(await listPlaybookVersions(testDb.db, beta)).toEqual([]);
    });

    it('gives concurrent inserts distinct versions', async () => {
      const rows = await Promise.all([insert(alpha, 'a'), insert(alpha, 'b')]);

      expect(rows.map((row) => row.version).sort()).toEqual([1, 2]);
    });

    it('retries when another insert takes the version first', async () => {
      const blocked = () => sql<{ n: string }>`
        select count(*) as n from pg_stat_activity
        where wait_event_type = 'Lock' and query like 'insert into "playbooks"%'
      `.execute(testDb.db);

      let second: ReturnType<typeof insert> | undefined;
      await testDb.db.transaction().execute(async (trx) => {
        await insertPlaybookVersion(trx, alpha, playbook('first'));
        // Cannot see the uncommitted version 1, so it takes the same number and waits.
        second = insert(alpha, 'second');
        await expect.poll(async () => (await blocked()).rows[0]?.n).toBe('1');
      });

      expect(await second).toMatchObject({ version: 2 });
    });

    it('exports nothing that could change a stored version', () => {
      expect(Object.keys(playbooks).sort()).toEqual([
        'getPlaybookVersion',
        'insertPlaybookVersion',
        'latestPlaybook',
        'listPlaybookVersions',
      ]);
    });
  });
});
