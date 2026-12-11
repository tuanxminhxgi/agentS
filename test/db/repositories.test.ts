import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import { appendEvent, listEvents, listGlobalEvents } from '../../src/db/repositories/events.js';
import { getPageState, resumePage, setPaused } from '../../src/db/repositories/page-state.js';
import { getPage, listPages, upsertPage } from '../../src/db/repositories/pages.js';
import { selectForPage } from '../../src/db/repositories/scope.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const unknown = asPageId('no-such-page');
const LONG_AGO = new Date('2020-01-01T00:00:00Z');

describe.skipIf(!hasTestDb())('page-scoped repositories', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  const addPage = (id: PageId) =>
    upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });

  const addEvent = (pageId: PageId | null, type: string) =>
    appendEvent(testDb.db, {
      pageId,
      runId: newRunId(),
      type,
      stage: null,
      payload: { for: pageId },
    });

  const backdatePageState = (pageId: PageId) =>
    testDb.db
      .updateTable('page_state')
      .set({ updated_at: LONG_AGO })
      .where('page_id', '=', pageId)
      .execute();

  beforeAll(async () => {
    testDb = await withTestDb();
    await addPage(alpha);
    await addPage(beta);
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('upserts a page, creates its state once and keeps a pause', async () => {
    const id = asPageId('delta-sport');
    await addPage(id);
    expect(await getPageState(testDb.db, id)).toMatchObject({ paused: false, reason: null });

    await setPaused(testDb.db, id, 'manual stop');
    await upsertPage(testDb.db, { id, fbPageId: '123', name: 'Delta', niche: 'sport' });

    expect(await getPage(testDb.db, id)).toMatchObject({
      id,
      fb_page_id: '123',
      name: 'Delta',
      niche: 'sport',
    });
    expect(await getPageState(testDb.db, id)).toMatchObject({
      paused: true,
      reason: 'manual stop',
    });
  });

  it('lists every page and returns undefined for an unknown one', async () => {
    const ids = (await listPages(testDb.db)).map((page) => page.id);

    expect(ids).toEqual(expect.arrayContaining([alpha, beta]));
    expect(await getPage(testDb.db, unknown)).toBeUndefined();
  });

  it('pauses and resumes one page only', async () => {
    await backdatePageState(beta);
    await setPaused(testDb.db, beta, 'too many errors');

    const paused = await getPageState(testDb.db, beta);
    expect(paused).toMatchObject({ paused: true, reason: 'too many errors' });
    expect(paused.updatedAt.getTime()).toBeGreaterThan(LONG_AGO.getTime());
    expect(await getPageState(testDb.db, alpha)).toMatchObject({ paused: false, reason: null });

    await backdatePageState(beta);
    await resumePage(testDb.db, beta);

    const resumed = await getPageState(testDb.db, beta);
    expect(resumed).toMatchObject({ paused: false, reason: null });
    expect(resumed.updatedAt.getTime()).toBeGreaterThan(LONG_AGO.getTime());
  });

  it('rejects an empty pause reason and an unknown page', async () => {
    await expect(setPaused(testDb.db, alpha, '  ')).rejects.toThrow('reason');
    expect(await getPageState(testDb.db, alpha)).toMatchObject({ paused: false });

    await expect(getPageState(testDb.db, unknown)).rejects.toThrow('unknown page');
    await expect(setPaused(testDb.db, unknown, 'stop')).rejects.toThrow('unknown page');
    await expect(resumePage(testDb.db, unknown)).rejects.toThrow('unknown page');
  });

  it('selects only the rows of the given page', async () => {
    await testDb.db
      .insertInto('sources')
      .values([
        { page_id: alpha, kind: 'rss', url: 'https://example.com/alpha' },
        { page_id: beta, kind: 'rss', url: 'https://example.com/beta' },
      ])
      .execute();

    const rows = await selectForPage(testDb.db, 'sources', alpha).selectAll().execute();

    expect(rows.map((row) => row.url)).toEqual(['https://example.com/alpha']);
  });

  it('never mixes the events of two pages or global events', async () => {
    const first = await addEvent(alpha, 'draft.created');
    await addEvent(beta, 'draft.created');
    const second = await addEvent(alpha, 'post.published');
    const global = await addEvent(null, 'run.started');

    const alphaEvents = await listEvents(testDb.db, alpha);
    expect(alphaEvents.map((event) => event.id)).toEqual([second.id, first.id]);
    expect(alphaEvents[0]).toMatchObject({ page_id: alpha, payload: { for: alpha } });
    expect((await listEvents(testDb.db, beta)).map((event) => event.page_id)).toEqual([beta]);

    const globalEvents = await listGlobalEvents(testDb.db);
    expect(globalEvents.map((event) => event.id)).toEqual([global.id]);
  });

  it('filters events by type, time and limit, with a default limit of 100', async () => {
    const gamma = asPageId('gamma-food');
    await addPage(gamma);
    const row = { page_id: gamma, run_id: null, stage: null };
    await testDb.db
      .insertInto('events')
      .values([
        { ...row, type: 'old', created_at: LONG_AGO },
        ...Array.from({ length: 101 }, () => ({ ...row, type: 'bulk' })),
      ])
      .execute();

    const since = new Date('2021-01-01T00:00:00Z');

    expect(await listEvents(testDb.db, gamma)).toHaveLength(100);
    expect(await listEvents(testDb.db, gamma, { limit: 3 })).toHaveLength(3);
    expect(await listEvents(testDb.db, gamma, { type: 'old' })).toHaveLength(1);
    expect(await listEvents(testDb.db, gamma, { since, limit: 200 })).toHaveLength(101);
    expect(await listGlobalEvents(testDb.db, { type: 'bulk' })).toEqual([]);
  });
});
