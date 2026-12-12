import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId } from '../../src/core/ids.js';
import { createLogger } from '../../src/core/logger.js';
import type { Db } from '../../src/db/connection.js';
import {
  type BriefRow,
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
import { claimPost, markPostRemote } from '../../src/db/repositories/posts.js';
import {
  MetaAuthError,
  type MetaError,
  MetaPermissionError,
  MetaPublishInProgressError,
  MetaRateLimitError,
  MetaTransientError,
} from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import {
  type MetaPublisher,
  type PublishRequest,
  createMetaPublisher,
  dbPostStore,
} from '../../src/meta/publish.js';
import { AccessToken } from '../../src/meta/token.js';
import { isGloballyPaused } from '../../src/pipeline/pause.js';
import {
  NotAwaitingApprovalError,
  type ScheduleDeps,
  approveSlot,
  scheduleSlot,
  slotIdempotencyKey,
} from '../../src/pipeline/schedule.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import { FAKE_APP_SECRET, graphFake } from '../helpers/graph-fake.js';

const PAGE = asPageId('alpha-news');
const OTHER_PAGE = asPageId('beta-tech');
const FB_PAGE = '1000000000000001';
const CAPTION = 'Caption that must stay out of the logs';
const APP = AppConfigSchema.parse({});

/** 07:00 in Asia/Ho_Chi_Minh; the posting window 08:00-12:00 is 01:00Z-05:00Z. */
const NOW = new Date('2026-01-02T00:00:00.000Z');
const SLOT_AT = new Date('2026-01-02T02:30:00.000Z');
const WINDOW_END = new Date('2026-01-02T05:00:00.000Z');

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

describe('isGloballyPaused', () => {
  it('is not paused by default, nor with AGENTS_PAUSE=0', () => {
    const open = { paused: false, reason: null };

    expect(isGloballyPaused(APP, {})).toEqual(open);
    expect(isGloballyPaused(APP, { AGENTS_PAUSE: '0' })).toEqual(open);
  });

  it('is paused by the config flag or by AGENTS_PAUSE=1', () => {
    const paused = AppConfigSchema.parse({ pipeline: { paused: true } });

    expect(isGloballyPaused(paused, {})).toEqual({ paused: true, reason: 'pipeline.paused' });
    expect(isGloballyPaused(APP, { AGENTS_PAUSE: '1' })).toEqual({
      paused: true,
      reason: 'AGENTS_PAUSE',
    });
  });
});

describe('slotIdempotencyKey', () => {
  it('names the page and the slot', () => {
    expect(slotIdempotencyKey(PAGE, '2026-01-02#1')).toBe('pipeline:alpha-news:2026-01-02#1');
  });
});

describe.skipIf(!hasTestDb())('scheduling a slot', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let db: Db;
  let dir: string;
  let imagePath: string;
  let slots = 0;

  beforeAll(async () => {
    testDb = await withTestDb();
    db = testDb.db;
    for (const id of [PAGE, OTHER_PAGE]) {
      await upsertPage(db, { id, fbPageId: null, name: id, niche: 'news' });
    }
    dir = await mkdtemp(join(tmpdir(), 'schedule-test-'));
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

  async function accepted(
    opts: { slotAt?: Date; image?: boolean; caption?: string | null } = {},
  ): Promise<{ brief: BriefRow; draft: DraftRow; key: string }> {
    slots += 1;
    const { row: brief } = await insertBrief(db, PAGE, {
      slotKey: `2026-01-02#${slots}`,
      slotAt: opts.slotAt ?? SLOT_AT,
      articleIds: [],
      content: {},
      attributes: {},
      status: 'accepted',
    });
    const { row } = await insertDraft(db, PAGE, {
      briefId: brief.id,
      version: 1,
      text: 'text',
      caption: opts.caption === undefined ? CAPTION : opts.caption,
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });
    if (opts.image !== false) await setDraftImage(db, PAGE, row.id, imagePath, {});
    const draft = await getDraft(db, PAGE, row.id);
    if (!draft) throw new Error('draft not stored');
    return { brief, draft, key: slotIdempotencyKey(PAGE, brief.slotKey) };
  }

  /** The real publisher on a fake Graph API, with every request it gets recorded. */
  function setup(overrides: Partial<ScheduleDeps> = {}, now: Date = NOW) {
    const fake = graphFake(
      Array.from({ length: 4 }, (_, i) => [
        { method: 'POST', path: `/${FB_PAGE}/photos`, body: { id: `photo-${i}` } },
        { method: 'POST', path: `/${FB_PAGE}/feed`, body: { id: `${FB_PAGE}_${slots}_${i}` } },
      ]).flat(),
    );
    const clock = overrides.now ?? (() => now);
    const real = createMetaPublisher({
      graph: new GraphClient({
        config: APP.meta,
        appSecret: FAKE_APP_SECRET,
        fetch: fake.fetch,
        sleep: () => Promise.resolve(),
      }),
      tokens: { tokenFor: () => Promise.resolve(new AccessToken('EAAB-FAKE-PAGE', 'page')) },
      store: dbPostStore(db),
      config: APP.meta,
      now: clock,
    });
    const requests: PublishRequest[] = [];
    const publisher: MetaPublisher = {
      publishPhotoPost: (req) => {
        requests.push(req);
        return real.publishPhotoPost(req);
      },
    };
    const deps: ScheduleDeps = { db, publisher, app: APP, env: {}, now: clock, ...overrides };
    return { deps, requests, fake };
  }

  const stored = async (brief: BriefRow) => {
    const row = await getBrief(db, PAGE, brief.id);
    if (!row) throw new Error('brief not found');
    return row;
  };

  const atOf = (req: PublishRequest | undefined) => {
    if (req?.mode.kind !== 'scheduled') throw new Error('expected a scheduled request');
    return req.mode.at;
  };

  it('schedules the draft once at the slot time, and not again', async () => {
    const { brief, draft, key } = await accepted();
    const { deps, requests, fake } = setup();

    const first = await scheduleSlot(deps, profile(), brief, draft);

    expect(first).toMatchObject({
      outcome: 'scheduled',
      at: SLOT_AT,
      idempotencyKey: key,
      reused: false,
    });
    expect(requests).toEqual([
      {
        pageId: PAGE,
        fbPageId: FB_PAGE,
        idempotencyKey: key,
        imagePath,
        caption: CAPTION,
        mode: { kind: 'scheduled', at: SLOT_AT },
        draftId: draft.id,
      },
    ]);
    expect((await stored(brief)).status).toBe('scheduled');

    // The caller still holds the row that says `accepted`.
    const second = await scheduleSlot(deps, profile(), brief, draft);

    expect(second).toEqual({ ...first, reused: true });
    expect(requests).toHaveLength(1);
    expect(fake.calls).toHaveLength(2);
  });

  it('gets the existing post from the publisher when the brief status was reset', async () => {
    const { brief, draft } = await accepted();
    const { deps, requests, fake } = setup();
    const first = await scheduleSlot(deps, profile(), brief, draft);
    await setBriefStatus(db, PAGE, brief.id, 'accepted');

    const again = await scheduleSlot(deps, profile(), brief, draft);

    expect(again).toEqual({ ...first, reused: true });
    expect(requests).toHaveLength(2);
    expect(fake.calls).toHaveLength(2);
  });

  it('records an existing post whose time has passed instead of dropping the slot', async () => {
    const { brief, draft, key } = await accepted();
    const { row } = await claimPost(db, PAGE, {
      idempotencyKey: key,
      draftId: draft.id,
      scheduledAt: SLOT_AT,
    });
    await markPostRemote(db, PAGE, row.id, { fbPostId: `remote-${key}`, status: 'scheduled' });
    const { deps, requests } = setup({}, new Date('2026-01-03T00:00:00.000Z'));

    const result = await scheduleSlot(deps, profile(), brief, draft);

    expect(result).toMatchObject({ outcome: 'scheduled', fbPostId: `remote-${key}`, reused: true });
    expect(requests).toEqual([]);
    expect((await stored(brief)).status).toBe('scheduled');
  });

  it('keeps a slot whose post has an unknown outcome, and calls nothing', async () => {
    const { brief, draft, key } = await accepted();
    await claimPost(db, PAGE, { idempotencyKey: key, draftId: draft.id, scheduledAt: SLOT_AT });
    const { deps, requests } = setup({}, new Date('2026-01-03T00:00:00.000Z'));

    const result = await scheduleSlot(deps, profile(), brief, draft);

    expect(result).toMatchObject({ outcome: 'publish-error', kind: 'publish-in-progress' });
    expect(requests).toEqual([]);
    expect(await stored(brief)).toMatchObject({ status: 'accepted', slotAt: SLOT_AT });
  });

  it('keeps a shadow page draft for approval without calling Meta', async () => {
    const { brief, draft } = await accepted();
    const { deps, requests } = setup();

    expect(await scheduleSlot(deps, profile(false), brief, draft)).toEqual({
      outcome: 'awaiting-approval',
    });
    expect(await scheduleSlot(deps, profile(), brief, draft)).toEqual({
      outcome: 'awaiting-approval',
    });
    expect(requests).toEqual([]);
    expect((await stored(brief)).status).toBe('awaiting-approval');
  });

  it.each([
    ['the page', {}, 'owner said stop'],
    [
      'the config',
      { app: AppConfigSchema.parse({ pipeline: { paused: true } }) },
      'pipeline.paused',
    ],
    ['AGENTS_PAUSE', { env: { AGENTS_PAUSE: '1' } }, 'AGENTS_PAUSE'],
  ])('does not call Meta when paused by %s', async (by, overrides, reason) => {
    if (by === 'the page') await setPaused(db, PAGE, reason);
    const { brief, draft } = await accepted();
    const { deps, requests } = setup(overrides);

    const result = await scheduleSlot(deps, profile(), brief, draft);

    expect(result).toEqual({ outcome: 'paused', reason });
    expect(requests).toEqual([]);
    expect((await stored(brief)).status).toBe('accepted');
  });

  it('reads the page pause anew for every slot', async () => {
    const first = await accepted();
    const second = await accepted();
    let reads = 0;
    const { deps, requests } = setup({
      pageState: () => {
        reads += 1;
        const paused = reads > 1;
        return Promise.resolve({ paused, reason: paused ? 'flipped' : null, updatedAt: NOW });
      },
    });

    const one = await scheduleSlot(deps, profile(), first.brief, first.draft);
    const two = await scheduleSlot(deps, profile(), second.brief, second.draft);

    expect(one.outcome).toBe('scheduled');
    expect(two).toEqual({ outcome: 'paused', reason: 'flipped' });
    expect(requests).toHaveLength(1);
  });

  it('reads the pause after the slot time is settled', async () => {
    const { brief, draft } = await accepted();
    const late = new Date('2026-01-02T02:25:00.000Z');
    let seen: Date | undefined;
    const { deps } = setup(
      {
        pageState: async () => {
          seen = (await stored(brief)).slotAt;
          return { paused: true, reason: 'x', updatedAt: late };
        },
      },
      late,
    );

    await scheduleSlot(deps, profile(), brief, draft);

    expect(seen?.getTime()).toBeGreaterThan(SLOT_AT.getTime());
  });

  it('moves a slot that is too soon to the earliest minutes of its open window', async () => {
    const { brief, draft } = await accepted();
    const late = new Date('2026-01-02T02:25:00.000Z');
    const { deps, requests } = setup({}, late);

    const result = await scheduleSlot(deps, profile(), brief, draft);

    // Earliest schedulable: now + 10 min lead + 2 min margin.
    const earliest = new Date('2026-01-02T02:37:00.000Z').getTime();
    const at = atOf(requests[0]);
    expect(result).toMatchObject({ outcome: 'scheduled', at });
    expect(at.getTime()).toBeGreaterThan(earliest);
    expect(at.getTime()).toBeLessThanOrEqual(earliest + 5 * 60_000);
    expect(at.getUTCSeconds()).toBe(0);
    expect((await stored(brief)).slotAt).toEqual(at);
  });

  it('never moves a slot past the end of its window', async () => {
    const { brief, draft } = await accepted();
    // Earliest schedulable is 04:59:30Z, so only the closing minute is left.
    const { deps, requests } = setup({}, new Date('2026-01-02T04:47:30.000Z'));

    await scheduleSlot(deps, profile(), brief, draft);

    expect(atOf(requests[0])).toEqual(WINDOW_END);
  });

  it.each([
    ['the window is over', SLOT_AT, new Date('2026-01-02T04:50:00.000Z')],
    ['the day is over', SLOT_AT, new Date('2026-01-03T00:00:00.000Z')],
    [
      'no window holds the slot',
      new Date('2026-01-02T07:00:00.000Z'),
      new Date('2026-01-02T08:00:00.000Z'),
    ],
  ])('drops a missed slot when %s', async (_why, slotAt, now) => {
    const { brief, draft } = await accepted({ slotAt });
    const { deps, requests } = setup({}, now);

    const result = await scheduleSlot(deps, profile(), brief, draft);

    expect(result).toEqual({ outcome: 'dropped', reason: 'slot-missed' });
    expect(await scheduleSlot(deps, profile(), brief, draft)).toEqual(result);
    expect(requests).toEqual([]);
    expect(await stored(brief)).toMatchObject({ status: 'dropped', droppedReason: 'slot-missed' });
  });

  it.each<[string, MetaError]>([
    ['rate-limit', new MetaRateLimitError('slow down')],
    ['transient', new MetaTransientError('try later')],
    ['publish-in-progress', new MetaPublishInProgressError('busy')],
    ['auth', new MetaAuthError('token expired')],
    ['permission', new MetaPermissionError('not allowed')],
  ])('reports a %s error and leaves the brief for the next run', async (kind, error) => {
    const { brief, draft } = await accepted();
    const { deps } = setup({ publisher: { publishPhotoPost: () => Promise.reject(error) } });

    const result = await scheduleSlot(deps, profile(), brief, draft);

    expect(result).toEqual({ outcome: 'publish-error', kind, message: error.message });
    expect((await stored(brief)).status).toBe('accepted');
  });

  it('passes on an error that is not from Meta', async () => {
    const { brief, draft } = await accepted();
    const { deps } = setup({
      publisher: { publishPhotoPost: () => Promise.reject(new Error('database gone')) },
    });

    await expect(scheduleSlot(deps, profile(), brief, draft)).rejects.toThrow('database gone');
  });

  it.each([
    ['image', { image: false }],
    ['caption', { caption: null }],
  ])('throws for a draft without %s', async (what, opts) => {
    const { brief, draft } = await accepted(opts);
    const { deps, requests } = setup();

    await expect(scheduleSlot(deps, profile(), brief, draft)).rejects.toThrow(`has no ${what}`);
    expect(requests).toEqual([]);
  });

  it('refuses a brief of another page', async () => {
    const { brief, draft } = await accepted();
    const { deps, requests } = setup();

    await expect(
      scheduleSlot(deps, { ...profile(), key: OTHER_PAGE }, brief, draft),
    ).rejects.toThrow('not found');
    expect(requests).toEqual([]);
  });

  it('logs the outcome without the caption', async () => {
    const { brief, draft } = await accepted();
    let output = '';
    const logger = createLogger({
      level: 'info',
      env: {},
      destination: { write: (line: string) => void (output += line) },
    });
    const { deps } = setup({ logger });

    await scheduleSlot(deps, profile(), brief, draft);

    expect(output).toContain('slot handled');
    expect(output).not.toContain(CAPTION);
  });

  async function awaiting(opts: { slotAt?: Date } = {}) {
    const slot = await accepted(opts);
    await setBriefStatus(db, PAGE, slot.brief.id, 'awaiting-approval');
    return slot;
  }

  it('schedules an approved shadow draft although the page does not auto-publish', async () => {
    const { brief, key } = await awaiting();
    const { deps, requests } = setup();

    const result = await approveSlot(deps, profile(false), brief.id);

    expect(result).toMatchObject({ outcome: 'scheduled', at: SLOT_AT, idempotencyKey: key });
    expect(requests).toHaveLength(1);
    expect((await stored(brief)).status).toBe('scheduled');
    await expect(approveSlot(deps, profile(false), brief.id)).rejects.toThrow(
      NotAwaitingApprovalError,
    );
    expect(requests).toHaveLength(1);
  });

  it('uses the time the owner gives', async () => {
    const { brief } = await awaiting();
    const { deps, requests } = setup();
    const at = new Date('2026-01-04T13:15:00.000Z');

    const result = await approveSlot(deps, profile(false), brief.id, { at });

    expect(result).toMatchObject({ outcome: 'scheduled', at });
    expect(atOf(requests[0])).toEqual(at);
    expect((await stored(brief)).slotAt).toEqual(at);
  });

  it('refuses a time Meta cannot take, without replacing it', async () => {
    const { brief } = await awaiting();
    const { deps, requests } = setup();

    const result = await approveSlot(deps, profile(false), brief.id, { at: NOW });

    expect(result).toMatchObject({ outcome: 'publish-error', kind: 'schedule-window' });
    expect(requests).toEqual([]);
    expect(await stored(brief)).toMatchObject({ status: 'awaiting-approval', slotAt: SLOT_AT });
  });

  it('applies the pauses to an approval', async () => {
    const { brief } = await awaiting();
    await setPaused(db, PAGE, 'hold');
    const { deps, requests } = setup();

    expect(await approveSlot(deps, profile(false), brief.id)).toEqual({
      outcome: 'paused',
      reason: 'hold',
    });
    expect(requests).toEqual([]);
    expect((await stored(brief)).status).toBe('awaiting-approval');
  });

  it('refuses to approve a brief that is not awaiting approval or does not exist', async () => {
    const { brief } = await accepted();
    const { deps, requests } = setup();

    await expect(approveSlot(deps, profile(false), brief.id)).rejects.toThrow(
      NotAwaitingApprovalError,
    );
    await expect(approveSlot(deps, profile(false), '999999')).rejects.toThrow(
      NotAwaitingApprovalError,
    );
    expect(requests).toEqual([]);
  });
});
