import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { insertArticle, listPendingTriage } from '../../src/db/repositories/articles.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { triagePending } from '../../src/ingest/triage-pending.js';
import { LlmApiError } from '../../src/llm/errors.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const runId = newRunId(new Date('2024-12-10T05:00:00Z'));
const OPTS = { maxPerRun: 100, maxBodyChars: 8000 };

const reply = (relevance: number, timeliness: 'timely' | 'evergreen' = 'timely') => ({
  input: {
    relevance,
    timeliness,
    sensitivity: [],
    summary: 'Tóm tắt ngắn của bài viết.',
    reason: 'Sát với chủ đề của trang.',
  },
});

function profileOf(key: PageId) {
  return {
    ...PageProfileSchema.parse({
      facebookPageId: '1001',
      name: 'Trang thử nghiệm',
      niche: 'Tin địa phương',
      persona: 'Người dẫn chuyện thân thiện',
      voiceRules: ['Ngắn gọn'],
      sources: [{ kind: 'rss', url: 'https://tin-a.example/feed.xml' }],
      postingWindows: [{ start: '08:00', end: '09:00' }],
      postsPerDay: 1,
      imageTemplates: ['mau-1'],
    }),
    key,
  };
}

describe.skipIf(!hasTestDb())('triagePending', () => {
  let db: Db;
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let counter = 0;

  beforeAll(async () => {
    testDb = await withTestDb();
    db = testDb.db;
  });
  afterAll(async () => {
    await testDb.drop();
  });

  /** A fresh page with `count` pending articles; returns their ids in triage order. */
  async function pageWithArticles(count: number): Promise<{ key: PageId; ids: string[] }> {
    counter += 1;
    const key = asPageId(`page-${counter}`);
    await upsertPage(db, {
      id: key,
      fbPageId: null,
      name: key,
      niche: 'Tin địa phương',
    });
    const ids: string[] = [];
    for (let n = 1; n <= count; n += 1) {
      const stored = await insertArticle(db, key, {
        sourceId: null,
        url: `https://tin-a.example/bai-${n}.html`,
        canonicalUrl: `https://tin-a.example/bai-${n}.html`,
        urlHash: `hash-${key}-${n}`,
        title: `Bài số ${n}`,
        author: null,
        publishedAt: new Date('2024-12-09T01:00:00Z'),
        dateUnknown: false,
        language: 'vi',
        body: `Nội dung của bài số ${n}.`,
        fingerprint: null,
        origin: 'run',
      });
      if (!stored.inserted) throw new Error('fixture article already exists');
      ids.push(stored.id);
    }
    return { key, ids };
  }

  async function rowOf(key: PageId, id: string) {
    return db
      .selectFrom('articles')
      .select(['triage_status', 'relevance', 'timeliness', 'triage'])
      .where('page_id', '=', key)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  }

  it('stores a scripted triage and marks the article done', async () => {
    const { key, ids } = await pageWithArticles(2);
    const llm = new FakeLlmGateway({ model: 'triage-model-1' });
    llm.reply('article_triage', reply(8, 'timely'));
    llm.reply('article_triage', reply(3, 'evergreen'));

    const counts = await triagePending({ db, llm, runId }, profileOf(key), OPTS);

    expect(counts).toEqual({ triaged: 2, failed: 0, deferred: 0 });
    const first = await rowOf(key, ids[0] ?? '');
    expect(first).toMatchObject({
      triage_status: 'done',
      relevance: 8,
      timeliness: 'timely',
    });
    expect(first.triage).toMatchObject({
      model: 'triage-model-1',
      promptVersion: 'triage-v1',
    });
    expect(await rowOf(key, ids[1] ?? '')).toMatchObject({
      triage_status: 'done',
      relevance: 3,
      timeliness: 'evergreen',
    });
    expect(await listPendingTriage(db, key, 10)).toEqual([]);
  });

  it('marks one article failed on a refusal and carries on with the next', async () => {
    const { key, ids } = await pageWithArticles(3);
    const llm = new FakeLlmGateway();
    llm.reply('article_triage', reply(6));
    llm.reply('article_triage', { refusal: true });
    llm.reply('article_triage', reply(7));

    const counts = await triagePending({ db, llm, runId }, profileOf(key), OPTS);

    expect(counts).toEqual({ triaged: 2, failed: 1, deferred: 0 });
    expect((await rowOf(key, ids[1] ?? '')).triage_status).toBe('failed');
    expect((await rowOf(key, ids[2] ?? '')).triage_status).toBe('done');
  });

  it('marks an unrecoverable api error failed', async () => {
    const { key, ids } = await pageWithArticles(1);
    const llm = new FakeLlmGateway();
    llm.reply('article_triage', () => {
      throw new LlmApiError('bad request', { retryable: false });
    });

    const counts = await triagePending({ db, llm, runId }, profileOf(key), OPTS);

    expect(counts).toEqual({ triaged: 0, failed: 1, deferred: 0 });
    expect((await rowOf(key, ids[0] ?? '')).triage_status).toBe('failed');
  });

  it('leaves an article pending after a retryable api error', async () => {
    const { key, ids } = await pageWithArticles(2);
    const llm = new FakeLlmGateway();
    llm.reply('article_triage', () => {
      throw new LlmApiError('overloaded', { retryable: true });
    });
    llm.reply('article_triage', reply(5));

    const counts = await triagePending({ db, llm, runId }, profileOf(key), OPTS);

    expect(counts).toEqual({ triaged: 1, failed: 0, deferred: 1 });
    expect((await rowOf(key, ids[0] ?? '')).triage_status).toBe('pending');
    expect((await rowOf(key, ids[1] ?? '')).triage_status).toBe('done');
  });

  it('stops after three retryable errors in a row and defers the rest', async () => {
    const { key, ids } = await pageWithArticles(5);
    const llm = new FakeLlmGateway();
    for (let n = 0; n < 3; n += 1) {
      llm.reply('article_triage', () => {
        throw new LlmApiError('overloaded', { retryable: true });
      });
    }

    const counts = await triagePending({ db, llm, runId }, profileOf(key), OPTS);

    expect(counts).toEqual({ triaged: 0, failed: 0, deferred: 5 });
    expect(llm.requests).toHaveLength(3);
    for (const id of ids) expect((await rowOf(key, id)).triage_status).toBe('pending');
  });

  it('does not count retryable errors that a success interrupts', async () => {
    const { key } = await pageWithArticles(5);
    const llm = new FakeLlmGateway();
    const fail = () => {
      throw new LlmApiError('overloaded', { retryable: true });
    };
    llm.reply('article_triage', fail);
    llm.reply('article_triage', fail);
    llm.reply('article_triage', reply(5));
    llm.reply('article_triage', fail);
    llm.reply('article_triage', fail);

    const counts = await triagePending({ db, llm, runId }, profileOf(key), OPTS);

    expect(counts).toEqual({ triaged: 1, failed: 0, deferred: 4 });
    expect(llm.requests).toHaveLength(5);
  });

  it('makes at most maxPerRun calls and leaves the rest pending', async () => {
    const { key } = await pageWithArticles(5);
    const llm = new FakeLlmGateway();
    llm.reply('article_triage', reply(5));
    llm.reply('article_triage', reply(5));

    const counts = await triagePending({ db, llm, runId }, profileOf(key), {
      ...OPTS,
      maxPerRun: 2,
    });

    expect(counts).toEqual({ triaged: 2, failed: 0, deferred: 0 });
    expect(llm.requests).toHaveLength(2);
    expect(await listPendingTriage(db, key, 10)).toHaveLength(3);
  });

  it('reports zeros and makes no call when nothing is pending', async () => {
    const { key } = await pageWithArticles(0);
    const llm = new FakeLlmGateway();

    expect(await triagePending({ db, llm, runId }, profileOf(key), OPTS)).toEqual({
      triaged: 0,
      failed: 0,
      deferred: 0,
    });
    expect(llm.requests).toEqual([]);
  });

  it("never touches another page's articles", async () => {
    const mine = await pageWithArticles(1);
    const theirs = await pageWithArticles(2);
    const llm = new FakeLlmGateway();
    llm.reply('article_triage', reply(9));

    await triagePending({ db, llm, runId }, profileOf(mine.key), OPTS);

    expect(await listPendingTriage(db, theirs.key, 10)).toHaveLength(2);
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.context.pageId).toBe(mine.key);
  });
});
