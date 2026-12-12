import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { aggregatePage } from '../../src/analytics/aggregate.js';
import { ANALYST_PROMPT_VERSION, analystPrefix } from '../../src/analytics/analyst-prompt.js';
import { type AnalystDeps, runAnalyst } from '../../src/analytics/analyst.js';
import type { PlaybookDocument } from '../../src/analytics/playbook-schema.js';
import type { PostAttributes } from '../../src/analytics/types.js';
import { loadConfig, type LoadedConfig } from '../../src/core/config/loader.js';
import { asPageId, type PageId, type RunId } from '../../src/core/ids.js';
import { insertArticle } from '../../src/db/repositories/articles.js';
import { insertBrief } from '../../src/db/repositories/briefs.js';
import { insertClassifications } from '../../src/db/repositories/comment-moderation.js';
import { insertDraft } from '../../src/db/repositories/drafts.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { latestPlaybook, listPlaybookVersions } from '../../src/db/repositories/playbooks.js';
import { insertPostMetrics } from '../../src/db/repositories/post-metrics.js';
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import { LlmApiError } from '../../src/llm/errors.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const runId = 'run-analyst-test' as RunId;

const DAY = 24 * 3_600_000;
// The real clock: a version's age is measured from the time the database stored it.
const NOW = new Date();
const COMMENT = 'BÌNH LUẬN-BÍ-MẬT-123';
const CAPTION = 'CAPTION-BÍ-MẬT-456';
const TITLE = 'TIÊU-ĐỀ-BÍ-MẬT-789';

const playbook = JSON.parse(
  readFileSync(new URL('../fixtures/analytics/analyst/playbook.json', import.meta.url), 'utf8'),
) as PlaybookDocument;

describe('analystPrefix', () => {
  it('is the same text on every call', () => {
    expect(analystPrefix()).toBe(analystPrefix());
    expect(ANALYST_PROMPT_VERSION).toBe('analyst-v1');
  });
});

describe.skipIf(!hasTestDb())('runAnalyst', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let config: LoadedConfig;
  let llm: FakeLlmGateway;
  let sequence = 0;

  const deps = (
    analyst: Partial<LoadedConfig['app']['analytics']['analyst']> = {},
  ): AnalystDeps => ({
    db: testDb.db,
    app: {
      ...config.app,
      analytics: {
        ...config.app.analytics,
        analyst: { ...config.app.analytics.analyst, ...analyst },
      },
    },
    profiles: config.pages,
    llm,
    runId,
  });

  async function post(pageId: PageId, age: number, views: number) {
    const n = ++sequence;
    const article = await insertArticle(testDb.db, pageId, {
      sourceId: null,
      url: `https://example.com/${n}`,
      canonicalUrl: `https://example.com/${n}`,
      urlHash: `hash-${n}`,
      title: TITLE,
      author: null,
      publishedAt: NOW,
      dateUnknown: false,
      language: 'vi',
      body: TITLE,
      fingerprint: null,
      origin: 'run',
    });
    const arm = n % 2 === 0 ? 'question' : 'number';
    const attributes: PostAttributes = {
      v: 1,
      format: 'news-brief',
      hookStyle: arm,
      hourBucket: 'morning',
      imageTemplate: 'headline-card',
      timeliness: 'timely',
      experiment: 'hook-test',
      experimentArm: arm,
      playbookVersion: null,
    };
    const brief = await insertBrief(testDb.db, pageId, {
      slotKey: `slot-${n}`,
      slotAt: NOW,
      articleIds: [article.inserted ? article.id : article.existingId],
      content: { angle: TITLE },
      attributes: { ...attributes },
      status: 'scheduled',
    });
    const draft = await insertDraft(testDb.db, pageId, {
      briefId: brief.row.id,
      version: 1,
      text: CAPTION,
      caption: CAPTION,
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });
    const { row } = await claimPost(testDb.db, pageId, {
      idempotencyKey: `key-${n}`,
      draftId: draft.row.id,
      scheduledAt: new Date(NOW.getTime() - age * DAY),
    });
    await markPostRemote(testDb.db, pageId, row.id, { fbPostId: `fb-${n}`, status: 'scheduled' });
    await insertPostMetrics(testDb.db, pageId, {
      postId: row.id,
      window: '7d',
      metrics: { post_media_view: views, post_clicks: 3 },
      collectedAt: NOW,
    });
  }

  const posts = async (pageId: PageId, count: number, views: number) => {
    for (let i = 0; i < count; i += 1) await post(pageId, 8 + i, views + i);
  };

  const versions = (pageId: PageId = alpha) => listPlaybookVersions(testDb.db, pageId);

  /** `days` after the newest stored version. */
  const later = async (days: number) =>
    new Date((await latestPlaybook(testDb.db, alpha))!.createdAt.getTime() + days * DAY);

  const sent = (index = 0) => llm.requests[index]!.messages[0]!.content;

  beforeAll(async () => {
    config = await loadConfig(
      fileURLToPath(new URL('../fixtures/config/valid', import.meta.url)),
    );
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  beforeEach(async () => {
    await sql`truncate posts, post_metrics, drafts, briefs, articles, playbooks, events, comment_moderation cascade`.execute(
      testDb.db,
    );
    llm = new FakeLlmGateway();
  });

  it('stores version 1 from one analyst call, and records an event', async () => {
    await posts(alpha, 12, 1000);
    llm.reply('page_playbook', { input: playbook });

    expect(await runAnalyst(deps(), alpha, { now: NOW })).toEqual({
      status: 'created',
      version: 1,
    });

    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]).toMatchObject({
      role: 'analyst',
      schemaName: 'page_playbook',
      cachedPrefix: analystPrefix(),
      context: { pageId: alpha, runId, stage: 'analytics.analyst' },
    });
    const [stored] = await versions();
    expect(stored).toMatchObject({
      version: 1,
      content: playbook,
      model: 'fake-model',
      promptVersion: 'analyst-v1',
      runId,
      basedOn: {
        posts: 12,
        window: '7d',
        since: new Date(NOW.getTime() - 28 * DAY).toISOString(),
        until: new Date(NOW.getTime() - 7 * DAY).toISOString(),
        objective: 'reach',
      },
    });
    const events = await listEvents(testDb.db, alpha, { type: 'analytics.playbook' });
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toEqual({ version: 1, posts: 12, experiments: ['hook-test'] });
  });

  it('sends the aggregates and the allowed values, and no text of any post or comment', async () => {
    await posts(alpha, 12, 1000);
    await posts(beta, 12, 987_000);
    await insertClassifications(testDb.db, alpha, [
      {
        postId: null,
        fbPostId: 'fb-1',
        fbCommentId: 'c-1',
        message: COMMENT,
        category: 'normal',
        sentiment: 'neutral',
        action: 'none',
        model: 'm',
        promptVersion: 'p',
        commentCreatedAt: NOW,
      },
    ]);
    llm.reply('page_playbook', { input: playbook });
    const aggregates = await aggregatePage(testDb.db, config.app, config.pages.get(alpha)!, NOW);

    await runAnalyst(deps(), alpha, { now: NOW });

    const message = JSON.parse(sent()) as Record<string, Record<string, unknown>>;
    expect(message.page).toEqual({ name: 'Alpha News', niche: 'thời sự' });
    expect(message.aggregates!.attributes).toEqual(aggregates.attributes);
    expect(message.aggregates!.experiments).toEqual(aggregates.experiments);
    expect(message.aggregates!.posts).toEqual(aggregates.posts);
    expect(message.allowed).toMatchObject({
      formats: config.pages.get(alpha)!.content.formats,
      hookStyles: config.pages.get(alpha)!.content.hookStyles,
    });
    expect(message.currentPlaybook).toBeNull();
    const whole = JSON.stringify(llm.requests[0]);
    for (const secret of [COMMENT, CAPTION, TITLE, 'Beta Tech', '987']) {
      expect(whole).not.toContain(secret);
    }
  });

  it('writes the next version only when the interval has passed, unless forced', async () => {
    await posts(alpha, 12, 1000);
    llm.reply('page_playbook', { input: playbook });
    llm.reply('page_playbook', { input: { ...playbook, doMore: [] } });
    llm.reply('page_playbook', { input: playbook });
    await runAnalyst(deps(), alpha, { now: NOW });

    for (const days of [3, 6]) {
      expect(await runAnalyst(deps(), alpha, { now: await later(days) })).toEqual({
        status: 'not-due',
        latestVersion: 1,
      });
    }
    expect(llm.requests).toHaveLength(1);

    expect(await runAnalyst(deps(), alpha, { now: await later(7) })).toEqual({
      status: 'created',
      version: 2,
    });
    const message = JSON.parse(sent(1)) as { currentPlaybook: PlaybookDocument };
    expect(message.currentPlaybook.doMore).toEqual(playbook.doMore);

    expect(await runAnalyst(deps(), alpha, { now: NOW, force: true })).toEqual({
      status: 'created',
      version: 3,
    });
  });

  it('makes no call without enough posts or when disabled', async () => {
    await posts(alpha, 9, 1000);

    expect(await runAnalyst(deps(), alpha, { now: NOW })).toEqual({
      status: 'not-enough-data',
      posts: 9,
    });
    expect(await runAnalyst(deps({ enabled: false }), alpha, { now: NOW })).toEqual({
      status: 'disabled',
    });
    expect(llm.requests).toEqual([]);
    expect(await versions()).toEqual([]);
  });

  it.each([
    ['an extra key', { input: { ...playbook, bannedTopics: [] } }, 'parse_error', false],
    [
      'an experiment with one arm',
      { input: { ...playbook, experiments: [{ ...playbook.experiments[0], arms: ['number'] }] } },
      'parse_error',
      false,
    ],
    ['a refusal', { refusal: true as const }, 'refusal', false],
    ['a cut-off reply', { maxTokens: true as const }, 'max_tokens', false],
  ])('returns %s as a failure and keeps the previous version', async (_, reply, reason, retry) => {
    await posts(alpha, 12, 1000);
    llm.reply('page_playbook', { input: playbook });
    llm.reply('page_playbook', reply);
    await runAnalyst(deps(), alpha, { now: NOW });

    const outcome = await runAnalyst(deps(), alpha, { now: NOW, force: true });

    expect(outcome).toMatchObject({ status: 'failed', reason, retryable: retry });
    expect((await versions()).map((row) => row.version)).toEqual([1]);
    expect(await listEvents(testDb.db, alpha, { type: 'analytics.playbook' })).toHaveLength(1);
  });

  it('returns a retryable api error, and rethrows any other error', async () => {
    await posts(alpha, 12, 1000);
    llm.reply('page_playbook', () => {
      throw new LlmApiError('overloaded', { retryable: true });
    });
    llm.reply('page_playbook', () => {
      throw new Error('boom');
    });

    expect(await runAnalyst(deps(), alpha, { now: NOW })).toEqual({
      status: 'failed',
      reason: 'api_error',
      retryable: true,
      message: 'overloaded',
    });
    await expect(runAnalyst(deps(), alpha, { now: NOW })).rejects.toThrow('boom');
    expect(await versions()).toEqual([]);
  });
});
