// Every new comment has to be classified in the end, also on a post that holds more comments than one
// run may classify. The reader here is the real `listComments`, over a fake Graph client.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WatchdogConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import { FakeLlmGateway, type FakeReply } from '../../src/llm/fake.js';
import type { StructuredRequest } from '../../src/llm/types.js';
import { listComments } from '../../src/meta/comments.js';
import { moderatePage, type ModerationDeps } from '../../src/watchdog/moderation.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const page = { pageId: alpha, fbPageId: '1000000000000001', name: 'Alpha News', niche: 'tin tức' };
const NOW = new Date('2026-12-12T06:00:00Z');
const FB_POST = '1000000000000001_11';

/** Five comments, newest first, as Graph returns them. */
const graphRows = [5, 4, 3, 2, 1].map((n) => ({
  id: `11_${n}`,
  message: `bình luận ${n}`,
  created_time: `2026-12-12T0${n}:00:00+0000`,
  from: { id: '900', name: 'Người đọc' },
  is_hidden: false,
}));

const reader = {
  graph: { request: () => Promise.resolve({ data: graphRows }) },
  tokens: { tokenFor: () => Promise.resolve('fake-token') },
} as unknown as Parameters<typeof listComments>[0];

function labelAll(req: StructuredRequest<unknown>): FakeReply {
  const refs = [...(req.messages[0]?.content ?? '').matchAll(/^(c\d+): /gm)];
  return {
    input: {
      items: refs.map((match) => ({ ref: match[1], category: 'normal', sentiment: 'neutral' })),
    },
  };
}

describe.skipIf(!hasTestDb())('moderatePage with more comments than one run takes', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, {
      id: alpha,
      fbPageId: page.fbPageId,
      name: page.name,
      niche: page.niche,
    });
    const publishedAt = new Date('2026-12-11T06:00:00Z');
    const { row } = await claimPost(testDb.db, alpha, {
      idempotencyKey: FB_POST,
      draftId: null,
      scheduledAt: publishedAt,
    });
    await markPostRemote(testDb.db, alpha, row.id, { fbPostId: FB_POST, status: 'published' });
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('classifies the older comments in a later run', async () => {
    const llm = new FakeLlmGateway();
    llm.reply('comment_classification', labelAll);
    llm.reply('comment_classification', labelAll);
    const deps: ModerationDeps = {
      db: testDb.db,
      llm,
      listComments: (fbPostId, opts) => listComments(reader, fbPostId, opts),
      moderator: { hideComment: () => Promise.resolve() },
      cfg: WatchdogConfigSchema.parse({ moderation: { maxCommentsPerPage: 3 } }),
      runId: newRunId(),
      now: () => NOW,
    };

    const first = await moderatePage(deps, page);
    const second = await moderatePage(deps, page);

    expect(first.commentsClassified).toBe(3);
    expect(second.commentsClassified).toBe(2);
    const stored = await testDb.db
      .selectFrom('comment_moderation')
      .select('fb_comment_id')
      .where('page_id', '=', alpha)
      .orderBy('fb_comment_id')
      .execute();
    expect(stored.map((row) => row.fb_comment_id)).toEqual([
      '11_1',
      '11_2',
      '11_3',
      '11_4',
      '11_5',
    ]);
  });
});
