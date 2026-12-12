// QA edge cases of the schedule stage: retries, concurrent runs, crashes and pauses on approval.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import {
  type BriefRow,
  type BriefStatus,
  getBrief,
  insertBrief,
  setBriefStatus,
} from '../../src/db/repositories/briefs.js';
import {
  type DraftRow,
  getDraft,
  insertDraft,
  setDraftImage,
} from '../../src/db/repositories/drafts.js';
import { resumePage, setPaused } from '../../src/db/repositories/page-state.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByKey, markPostRemote } from '../../src/db/repositories/posts.js';
import { GraphClient } from '../../src/meta/http.js';
import { createMetaPublisher, dbPostStore } from '../../src/meta/publish.js';
import { AccessToken } from '../../src/meta/token.js';
import {
  NotAwaitingApprovalError,
  type ScheduleDeps,
  approveSlot,
  scheduleSlot,
  slotIdempotencyKey,
} from '../../src/pipeline/schedule.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import { FAKE_APP_SECRET, type FakeRoute, graphFake } from '../helpers/graph-fake.js';

const PAGE = asPageId('alpha-news');
const FB_PAGE = '1000000000000001';
const APP = AppConfigSchema.parse({});
const PAUSED_APP = AppConfigSchema.parse({ pipeline: { paused: true } });

/** 07:00 in Asia/Ho_Chi_Minh; the posting window 08:00-12:00 is 01:00Z-05:00Z. */
const NOW = new Date('2026-01-02T00:00:00.000Z');
const SLOT_AT = new Date('2026-01-02T02:30:00.000Z');
const LATE = new Date('2026-01-02T02:25:00.000Z');
const OVER = new Date('2026-01-02T04:55:00.000Z');

const profile = (autoPublish = true) => ({
  ...PageProfileSchema.parse({
    facebookPageId: FB_PAGE,
    name: 'Alpha',
    niche: 'news',
    persona: 'editor',
    voiceRules: ['plain'],
    sources: [{ kind: 'rss', url: 'https://example.com/rss' }],
    postingWindows: [{ start: '08:00', end: '12:00' }],
    postsPerDay: 3,
    imageTemplates: ['headline-card'],
    autoPublish,
  }),
  key: PAGE,
});

const photoOk = (): FakeRoute => ({
  method: 'POST',
  path: `/${FB_PAGE}/photos`,
  body: { id: 'photo-1' },
});
const feedOk = (id: string): FakeRoute => ({
  method: 'POST',
  path: `/${FB_PAGE}/feed`,
  body: { id },
});

describe.skipIf(!hasTestDb())('scheduling a slot (QA edge cases)', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let db: Db;
  let dir: string;
  let imagePath: string;
  let slots = 0;

  beforeAll(async () => {
    testDb = await withTestDb();
    db = testDb.db;
    await upsertPage(db, { id: PAGE, fbPageId: null, name: PAGE, niche: 'news' });
    dir = await mkdtemp(join(tmpdir(), 'schedule-qa-'));
    imagePath = join(dir, 'post.jpg');
    await writeFile(imagePath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]));
  });

  afterAll(async () => {
    await testDb?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await resumePage(db, PAGE);
  });

  async function slot(
    status: BriefStatus = 'accepted',
  ): Promise<{ brief: BriefRow; draft: DraftRow; key: string }> {
    slots += 1;
    const { row: brief } = await insertBrief(db, PAGE, {
      slotKey: `2026-01-02#${slots}`,
      slotAt: SLOT_AT,
      articleIds: [],
      content: {},
      attributes: {},
      status,
    });
    const { row } = await insertDraft(db, PAGE, {
      briefId: brief.id,
      version: 1,
      text: 'text',
      caption: 'caption',
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });
    await setDraftImage(db, PAGE, row.id, imagePath, {});
    const draft = await getDraft(db, PAGE, row.id);
    if (!draft) throw new Error('draft not stored');
    return { brief, draft, key: slotIdempotencyKey(PAGE, brief.slotKey) };
  }

  /** The real publisher and DB post store on a fake Graph API. */
  function setup(routes: FakeRoute[], overrides: Partial<ScheduleDeps> = {}, now: Date = NOW) {
    const fake = graphFake(routes);
    const publisher = createMetaPublisher({
      graph: new GraphClient({
        config: APP.meta,
        appSecret: FAKE_APP_SECRET,
        fetch: fake.fetch,
        sleep: () => Promise.resolve(),
      }),
      tokens: { tokenFor: () => Promise.resolve(new AccessToken('EAAB-FAKE-PAGE', 'page')) },
      store: dbPostStore(db),
      config: APP.meta,
      now: () => now,
    });
    const deps: ScheduleDeps = {
      db,
      publisher,
      app: APP,
      env: {},
      now: () => now,
      ...overrides,
    };
    return { deps, fake };
  }

  const stored = (brief: BriefRow) => getBrief(db, PAGE, brief.id);
  const feedCalls = (fake: ReturnType<typeof graphFake>) =>
    fake.calls.filter((call) => call.path.endsWith('/feed'));

  it('retries a rejected publish under the same key on the next run', async () => {
    const { brief, draft, key } = await slot();
    const denied: FakeRoute = {
      method: 'POST',
      path: `/${FB_PAGE}/feed`,
      status: 400,
      body: { error: { code: 190, message: 'token expired' } },
    };
    const first = setup([photoOk(), denied]);

    expect(await scheduleSlot(first.deps, profile(), brief, draft)).toMatchObject({
      outcome: 'publish-error',
      kind: 'auth',
    });
    expect((await stored(brief))?.status).toBe('accepted');

    // The next run is late: the retry moves the time, and the post row takes the new one.
    const next = setup([photoOk(), feedOk('remote-retry')], {}, LATE);
    const result = await scheduleSlot(next.deps, profile(), brief, draft);

    expect(result).toMatchObject({ outcome: 'scheduled', fbPostId: 'remote-retry' });
    const post = await getPostByKey(db, PAGE, key);
    expect(post?.status).toBe('scheduled');
    expect(post?.scheduledAt?.getTime()).toBeGreaterThan(SLOT_AT.getTime());
    expect((await stored(brief))?.slotAt).toEqual(post?.scheduledAt);
  });

  it('never posts again after a lost answer of the feed call', async () => {
    const { brief, draft } = await slot();
    const lost: FakeRoute = {
      method: 'POST',
      path: `/${FB_PAGE}/feed`,
      status: 500,
      body: {},
    };
    const first = setup([photoOk(), lost]);
    expect(await scheduleSlot(first.deps, profile(), brief, draft)).toMatchObject({
      outcome: 'publish-error',
      kind: 'transient',
    });

    const next = setup([]);
    expect(await scheduleSlot(next.deps, profile(), brief, draft)).toMatchObject({
      outcome: 'publish-error',
      kind: 'publish-in-progress',
    });
    expect(next.fake.calls).toHaveLength(0);
    expect((await stored(brief))?.status).toBe('accepted');
  });

  it('creates one post when two runs handle the slot at the same time', async () => {
    const { brief, draft } = await slot();
    const { deps, fake } = setup([photoOk(), feedOk('remote-race'), photoOk(), feedOk('second')]);

    const results = await Promise.all([
      scheduleSlot(deps, profile(), brief, draft),
      scheduleSlot(deps, profile(), brief, draft),
    ]);

    expect(feedCalls(fake)).toHaveLength(1);
    expect(results.map((r) => r.outcome)).toContain('scheduled');
    expect((await stored(brief))?.status).toBe('scheduled');
  });

  it('records the post of an approval that stopped before the brief update', async () => {
    const { brief, draft, key } = await slot('awaiting-approval');
    const { row } = await claimPost(db, PAGE, {
      idempotencyKey: key,
      draftId: draft.id,
      scheduledAt: SLOT_AT,
    });
    await markPostRemote(db, PAGE, row.id, { fbPostId: `remote-${key}`, status: 'scheduled' });
    await setPaused(db, PAGE, 'hold');
    const { deps, fake } = setup([]);

    const result = await scheduleSlot(deps, profile(false), brief, draft);

    expect(result).toMatchObject({ outcome: 'scheduled', fbPostId: `remote-${key}`, reused: true });
    expect(fake.calls).toHaveLength(0);
    expect((await stored(brief))?.status).toBe('scheduled');
  });

  it.each([
    ['the config', { app: PAUSED_APP }, 'pipeline.paused'],
    ['AGENTS_PAUSE', { env: { AGENTS_PAUSE: '1' } }, 'AGENTS_PAUSE'],
  ])('does not approve past a global pause by %s', async (_by, overrides, reason) => {
    const { brief } = await slot('awaiting-approval');
    const { deps, fake } = setup([], overrides);

    expect(await approveSlot(deps, profile(false), brief.id)).toEqual({
      outcome: 'paused',
      reason,
    });
    expect(fake.calls).toHaveLength(0);
    expect((await stored(brief))?.status).toBe('awaiting-approval');
  });

  it('keeps a paused shadow page draft for approval', async () => {
    const { brief, draft } = await slot();
    const { deps, fake } = setup([], { app: PAUSED_APP });

    expect(await scheduleSlot(deps, profile(false), brief, draft)).toEqual({
      outcome: 'awaiting-approval',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('moves a late approval inside the window and keeps it awaiting while paused', async () => {
    const { brief } = await slot('awaiting-approval');
    await setPaused(db, PAGE, 'hold');
    const { deps, fake } = setup([], {}, LATE);

    expect(await approveSlot(deps, profile(false), brief.id)).toMatchObject({ outcome: 'paused' });

    const row = await stored(brief);
    expect(row?.status).toBe('awaiting-approval');
    expect(row?.slotAt.getTime()).toBeGreaterThan(SLOT_AT.getTime());
    expect(fake.calls).toHaveLength(0);
  });

  it('drops an approval that comes after the window has closed', async () => {
    const { brief } = await slot('awaiting-approval');
    const { deps, fake } = setup([], {}, OVER);

    expect(await approveSlot(deps, profile(false), brief.id)).toEqual({
      outcome: 'dropped',
      reason: 'slot-missed',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses an owner time beyond what Meta schedules', async () => {
    const { brief } = await slot('awaiting-approval');
    const { deps, fake } = setup([]);

    const result = await approveSlot(deps, profile(false), brief.id, {
      at: new Date('2026-03-01T00:00:00.000Z'),
    });

    expect(result).toMatchObject({ outcome: 'publish-error', kind: 'schedule-window' });
    expect(fake.calls).toHaveLength(0);
    expect((await stored(brief))?.status).toBe('awaiting-approval');
  });

  it.each<BriefStatus>(['briefed', 'accepted', 'scheduled', 'dropped', 'no-article'])(
    'refuses to approve a %s brief',
    async (status) => {
      const { brief } = await slot(status);
      const { deps, fake } = setup([]);

      await expect(approveSlot(deps, profile(false), brief.id)).rejects.toThrow(
        NotAwaitingApprovalError,
      );
      expect(fake.calls).toHaveLength(0);
    },
  );

  it.each<BriefStatus>(['briefed', 'no-article'])('refuses to schedule a %s brief', async (s) => {
    const { brief, draft } = await slot(s);
    const { deps, fake } = setup([]);

    await expect(scheduleSlot(deps, profile(), brief, draft)).rejects.toThrow(
      'cannot be scheduled',
    );
    expect(fake.calls).toHaveLength(0);
  });

  it('does not schedule a brief dropped for another reason', async () => {
    const { brief, draft } = await slot();
    await setBriefStatus(db, PAGE, brief.id, 'dropped', { droppedReason: 'review-failed' });
    const { deps, fake } = setup([]);

    await expect(scheduleSlot(deps, profile(), brief, draft)).rejects.toThrow(
      'cannot be scheduled',
    );
    expect(fake.calls).toHaveLength(0);
  });
});
