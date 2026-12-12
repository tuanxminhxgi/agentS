import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { WatchdogConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import { insertClassifications } from '../../src/db/repositories/comment-moderation.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import { LlmApiError } from '../../src/llm/errors.js';
import { FakeLlmGateway, type FakeReply } from '../../src/llm/fake.js';
import type { StructuredRequest } from '../../src/llm/types.js';
import type { PostComment } from '../../src/meta/comments.js';
import { moderatePage, type ModerationDeps } from '../../src/watchdog/moderation.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

interface Fixture {
  message: string;
  category: 'spam-scam' | 'abusive' | 'normal';
  sentiment: 'negative' | 'neutral' | 'positive';
}

const fixtures = JSON.parse(
  readFileSync(new URL('../fixtures/watchdog/moderation/comments.json', import.meta.url), 'utf8'),
) as Record<'scam' | 'abusive' | 'praise' | 'criticism' | 'injection', Fixture>;

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const alphaPage = {
  pageId: alpha,
  fbPageId: '1000000000000001',
  name: 'Alpha News',
  niche: 'tin tức',
};
const NOW = new Date('2026-12-12T06:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

const RECENT = '1000000000000001_11';
const OLD = '1000000000000001_10';
const BETA_POST = '2000000000000002_20';

function comment(id: string, message: string, extra: Partial<PostComment> = {}): PostComment {
  return {
    id,
    message,
    createdAt: daysAgo(0.5),
    author: { id: '900', name: 'Người đọc' },
    isHidden: false,
    likeCount: 0,
    replyCount: 0,
    ...extra,
  };
}

const four = () => [
  comment('11_1', fixtures.scam.message),
  comment('11_2', fixtures.abusive.message),
  comment('11_3', fixtures.praise.message),
  comment('11_4', fixtures.criticism.message),
];

const scams = (count: number) =>
  Array.from({ length: count }, (_, i) => comment(`11_${i + 1}`, `${fixtures.scam.message} ${i}`));

/** Labels every line of the data block by the fixture its text starts with. */
function labelByText(req: StructuredRequest<unknown>): FakeReply {
  const lines = (req.messages[0]?.content ?? '').split('\n');
  const items = lines.flatMap((line) => {
    const match = /^(c\d+): (.*)$/.exec(line);
    if (!match) return [];
    const found = Object.values(fixtures).find((f) => match[2]!.startsWith(f.message));
    return [
      {
        ref: match[1],
        category: found?.category ?? 'normal',
        sentiment: found?.sentiment ?? 'neutral',
      },
    ];
  });
  return { input: { items } };
}

describe.skipIf(!hasTestDb())('moderatePage', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let llm: FakeLlmGateway;
  let comments: Record<string, PostComment[]>;
  let listCalls: { fbPostId: string; since?: Date }[];
  let hideCalls: [string, string][];
  let hideError: Error | undefined;

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, {
      id: alpha,
      fbPageId: alphaPage.fbPageId,
      name: alphaPage.name,
      niche: alphaPage.niche,
    });
    await upsertPage(testDb.db, {
      id: beta,
      fbPageId: '2000000000000002',
      name: 'Beta Tech',
      niche: 'công nghệ',
    });
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  async function addPost(pageId: PageId, fbPostId: string, publishedAt: Date): Promise<string> {
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: fbPostId,
      draftId: null,
      scheduledAt: publishedAt,
    });
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId, status: 'published' });
    return row.id;
  }

  let recentPostId: string;

  beforeEach(async () => {
    for (const id of [alpha, beta]) {
      await testDb.db.deleteFrom('comment_moderation').where('page_id', '=', id).execute();
      await testDb.db.deleteFrom('events').where('page_id', '=', id).execute();
      await testDb.db.deleteFrom('posts').where('page_id', '=', id).execute();
    }
    recentPostId = await addPost(alpha, RECENT, daysAgo(1));
    await addPost(alpha, OLD, daysAgo(10));
    await addPost(beta, BETA_POST, daysAgo(1));

    llm = new FakeLlmGateway();
    comments = {
      [RECENT]: four(),
      [OLD]: [comment('10_1', fixtures.scam.message)],
      [BETA_POST]: [comment('20_1', fixtures.scam.message)],
    };
    listCalls = [];
    hideCalls = [];
    hideError = undefined;
  });

  function deps(moderation: Record<string, unknown> = {}): ModerationDeps {
    return {
      db: testDb.db,
      llm,
      listComments: (fbPostId, opts) => {
        listCalls.push({ fbPostId, since: opts.since });
        return Promise.resolve(comments[fbPostId] ?? []);
      },
      moderator: {
        hideComment: (fbPageId, commentId) => {
          hideCalls.push([fbPageId, commentId]);
          return hideError ? Promise.reject(hideError) : Promise.resolve();
        },
      },
      cfg: WatchdogConfigSchema.parse({ moderation }),
      runId: newRunId(),
      now: () => NOW,
    };
  }

  function script(times: number): void {
    for (let i = 0; i < times; i += 1) llm.reply('comment_classification', labelByText);
  }

  const rows = (pageId: PageId = alpha) =>
    testDb.db
      .selectFrom('comment_moderation')
      .selectAll()
      .where('page_id', '=', pageId)
      .orderBy('fb_comment_id')
      .execute();

  it('reads only recent posts and skips hidden, own-page and empty comments', async () => {
    comments[RECENT] = [
      comment('11_1', fixtures.praise.message),
      comment('11_2', fixtures.scam.message, { isHidden: true }),
      comment('11_3', fixtures.scam.message, {
        author: { id: alphaPage.fbPageId, name: alphaPage.name },
      }),
      comment('11_4', '  '),
    ];
    script(1);

    const summary = await moderatePage(deps(), alphaPage);

    expect(listCalls).toEqual([{ fbPostId: RECENT, since: daysAgo(3) }]);
    expect(summary).toEqual({
      pageId: alpha,
      postsChecked: 1,
      commentsClassified: 1,
      hidden: 0,
      hideFailed: 0,
      skipped: 3,
    });
    expect((await rows()).map((row) => row.fb_comment_id)).toEqual(['11_1']);
  });

  it('stores every comment and hides only the scam', async () => {
    script(1);

    const summary = await moderatePage(deps(), alphaPage);

    expect(summary).toMatchObject({ commentsClassified: 4, hidden: 1, hideFailed: 0 });
    expect(hideCalls).toEqual([[alphaPage.fbPageId, '11_1']]);
    const stored = await rows();
    expect(stored.map((row) => [row.category, row.sentiment, row.action])).toEqual([
      ['spam-scam', 'positive', 'hidden'],
      ['abusive', 'negative', 'none'],
      ['normal', 'positive', 'none'],
      ['normal', 'negative', 'none'],
    ]);
    expect(stored[0]).toMatchObject({
      message: fixtures.scam.message,
      model: 'fake-model',
      prompt_version: 'moderation-v1',
      post_id: recentPostId,
    });
    const events = await listEvents(testDb.db, alpha, { type: 'watchdog.comment-hidden' });
    expect(events.map((event) => event.payload)).toEqual([
      { commentId: '11_1', postId: recentPostId, category: 'spam-scam' },
    ]);
  });

  it('does nothing on a second run over the same comments', async () => {
    script(1);
    await moderatePage(deps(), alphaPage);
    hideCalls = [];

    const summary = await moderatePage(deps(), alphaPage);

    expect(llm.requests).toHaveLength(1);
    expect(hideCalls).toEqual([]);
    expect(summary).toMatchObject({ commentsClassified: 0, hidden: 0, hideFailed: 0 });
  });

  it('retries a failed hide in later runs until maxHideAttempts', async () => {
    script(1);
    hideError = new Error('Graph API transient error');

    const first = await moderatePage(deps({ maxHideAttempts: 2 }), alphaPage);

    expect(first).toMatchObject({ commentsClassified: 4, hidden: 0, hideFailed: 1 });
    expect((await rows())[0]).toMatchObject({
      action: 'hide-failed',
      hide_attempts: 1,
      last_error: 'Graph API transient error',
    });

    const second = await moderatePage(deps({ maxHideAttempts: 2 }), alphaPage);
    const third = await moderatePage(deps({ maxHideAttempts: 2 }), alphaPage);

    expect(second.hideFailed).toBe(1);
    expect(third.hideFailed).toBe(0);
    expect(hideCalls).toHaveLength(2);
    expect((await rows())[0]).toMatchObject({ action: 'hide-failed', hide_attempts: 2 });
  });

  it('hides a comment an interrupted run left pending', async () => {
    comments[RECENT] = [];
    await insertClassifications(testDb.db, alpha, [
      {
        postId: recentPostId,
        fbPostId: RECENT,
        fbCommentId: '11_9',
        message: fixtures.scam.message,
        category: 'spam-scam',
        sentiment: 'neutral',
        action: 'pending-hide',
        model: 'fake-model',
        promptVersion: 'moderation-v1',
        commentCreatedAt: daysAgo(0.5),
      },
    ]);

    const summary = await moderatePage(deps(), alphaPage);

    expect(summary.hidden).toBe(1);
    expect(hideCalls).toEqual([[alphaPage.fbPageId, '11_9']]);
    expect(llm.requests).toHaveLength(0);
  });

  it('splits the comments into batches', async () => {
    comments[RECENT] = scams(5);
    script(3);

    const summary = await moderatePage(deps({ batchSize: 2 }), alphaPage);

    expect(llm.requests).toHaveLength(3);
    expect(summary).toMatchObject({ commentsClassified: 5, hidden: 5 });
  });

  it('classifies no more than maxCommentsPerPage', async () => {
    comments[RECENT] = scams(5);
    script(2);

    const summary = await moderatePage(deps({ maxCommentsPerPage: 3 }), alphaPage);

    expect(summary.commentsClassified).toBe(3);
    expect(await rows()).toHaveLength(3);

    const next = await moderatePage(deps({ maxCommentsPerPage: 3 }), alphaPage);

    expect(next.commentsClassified).toBe(2);
  });

  it.each<[string, FakeReply]>([
    ['refusal', { refusal: true }],
    ['parse error', { input: { items: 'none' } }],
    ['cut-off reply', { maxTokens: true }],
  ])('goes on after a %s on one batch and retries it next run', async (_name, reply) => {
    comments[RECENT] = scams(3);
    llm.reply('comment_classification', reply);
    script(2);

    const first = await moderatePage(deps({ batchSize: 2 }), alphaPage);

    expect(first).toMatchObject({ commentsClassified: 1, hidden: 1 });
    expect((await rows()).map((row) => row.fb_comment_id)).toEqual(['11_3']);

    const second = await moderatePage(deps({ batchSize: 2 }), alphaPage);

    expect(second).toMatchObject({ commentsClassified: 2, hidden: 2 });
  });

  it('throws a failed API call, keeping what earlier batches did', async () => {
    comments[RECENT] = scams(3);
    script(1);
    llm.reply('comment_classification', () => {
      throw new LlmApiError('overloaded', { retryable: true });
    });

    await expect(moderatePage(deps({ batchSize: 2 }), alphaPage)).rejects.toBeInstanceOf(
      LlmApiError,
    );
    expect((await rows()).map((row) => row.action)).toEqual(['hidden', 'hidden']);
  });

  it('counts but stores and hides nothing with dryRun', async () => {
    script(1);

    const summary = await moderatePage(deps(), alphaPage, { dryRun: true });

    expect(summary).toMatchObject({ postsChecked: 1, commentsClassified: 4, hidden: 0 });
    expect(hideCalls).toEqual([]);
    expect(await rows()).toEqual([]);
    expect(await listEvents(testDb.db, alpha)).toEqual([]);
  });

  it('does nothing when moderation is disabled', async () => {
    const summary = await moderatePage(deps({ enabled: false }), alphaPage);

    expect(summary).toMatchObject({ postsChecked: 0, commentsClassified: 0 });
    expect(listCalls).toEqual([]);
  });

  it('goes on past one unreadable post and throws when none can be read', async () => {
    const second = '1000000000000001_12';
    await addPost(alpha, second, daysAgo(2));
    const readable = deps();
    script(1);

    const summary = await moderatePage(
      {
        ...readable,
        listComments: async (fbPostId, opts) => {
          if (fbPostId === second) throw new Error('post is gone');
          return readable.listComments(fbPostId, opts);
        },
      },
      alphaPage,
    );

    expect(summary).toMatchObject({ postsChecked: 1, commentsClassified: 4 });
    await expect(
      moderatePage(
        {
          ...readable,
          listComments: () => Promise.reject(new Error('token expired')),
        },
        alphaPage,
      ),
    ).rejects.toThrow('token expired');
  });

  it('stores a comment that contains a NUL character', async () => {
    comments[RECENT] = [comment('11_1', `${fixtures.scam.message}\u0000`)];
    script(1);

    const summary = await moderatePage(deps(), alphaPage);

    expect(summary.hidden).toBe(1);
    expect((await rows())[0]?.message).toBe(fixtures.scam.message);
  });

  it('needs nothing but listComments and hideComment', async () => {
    const only = <T extends object>(name: keyof T, target: T): T =>
      new Proxy(target, {
        get(object, property) {
          if (property !== name) throw new Error(`forbidden access: ${String(property)}`);
          return Reflect.get(object, property) as unknown;
        },
      });
    const base = deps();
    const reader = only('listComments', { listComments: base.listComments });
    const moderator = only('hideComment', { ...base.moderator });
    script(1);

    const summary = await moderatePage(
      { ...base, listComments: (id, opts) => reader.listComments(id, opts), moderator },
      alphaPage,
    );

    expect(summary.hidden).toBe(1);
  });

  it("never reads or writes another page's posts and rows", async () => {
    const betaPostRow = await testDb.db
      .selectFrom('posts')
      .select('id')
      .where('page_id', '=', beta)
      .executeTakeFirstOrThrow();
    await insertClassifications(testDb.db, beta, [
      {
        postId: betaPostRow.id,
        fbPostId: BETA_POST,
        fbCommentId: '20_9',
        message: fixtures.scam.message,
        category: 'spam-scam',
        sentiment: 'neutral',
        action: 'pending-hide',
        model: 'fake-model',
        promptVersion: 'moderation-v1',
        commentCreatedAt: daysAgo(0.5),
      },
    ]);
    const before = await rows(beta);
    script(1);

    await moderatePage(deps(), alphaPage);

    expect(listCalls.map((call) => call.fbPostId)).toEqual([RECENT]);
    expect(hideCalls).toEqual([[alphaPage.fbPageId, '11_1']]);
    expect(await rows(beta)).toEqual(before);
    expect(await listEvents(testDb.db, beta)).toEqual([]);
  });
});

describe('moderation can only hide', () => {
  it.each(['moderation.ts', 'moderation-prompt.ts'])('%s has no way to post', (file) => {
    const source = readFileSync(new URL(`../../src/watchdog/${file}`, import.meta.url), 'utf8');

    expect(source).not.toMatch(/\bpublish\b|MetaPublisher|createMetaClient|unhideComment/);
    // The only thing taken from the Meta code is the comment types.
    const metaImports = source.split('\n').filter((line) => /from '\.\.\/meta\//.test(line));
    for (const line of metaImports) {
      expect(line).toMatch(/^import type .* from '\.\.\/meta\/comments\.js';$/);
    }
  });
});
