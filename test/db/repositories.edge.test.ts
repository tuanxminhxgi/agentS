import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { appendEvent, listEvents, listGlobalEvents } from '../../src/db/repositories/events.js';
import { getPageState, setPaused } from '../../src/db/repositories/page-state.js';
import { getPage, upsertPage } from '../../src/db/repositories/pages.js';
import { selectForPage } from '../../src/db/repositories/scope.js';
import { PAGE_OWNED_TABLES } from '../../src/db/schema.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');

// Never called: `npm run typecheck` fails if one of these misuses starts to compile.
export function typeGuards(db: Db): void {
  // @ts-expect-error events has a nullable page_id, so it is not a page-owned table
  selectForPage(db, 'events', alpha);
  // @ts-expect-error pages is the root registry
  selectForPage(db, 'pages', alpha);
  // @ts-expect-error a raw string is not a PageId
  selectForPage(db, 'sources', 'alpha-news');
  // @ts-expect-error pageId is required
  void listEvents(db);
  // @ts-expect-error pageId is required
  void getPageState(db);
}

describe.skipIf(!hasTestDb())('page-scoped repositories: edge cases', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  const addPage = (id: PageId, fbPageId: string | null = null) =>
    upsertPage(testDb.db, { id, fbPageId, name: id, niche: 'news' });

  beforeAll(async () => {
    testDb = await withTestDb();
    await addPage(alpha, 'fb-alpha');
    await addPage(beta);
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('creates a missing page_state row for a page that already exists', async () => {
    const id = asPageId('orphan-page');
    await testDb.db
      .insertInto('pages')
      .values({ id, fb_page_id: null, name: id, niche: 'news' })
      .execute();

    await addPage(id);

    expect(await getPageState(testDb.db, id)).toMatchObject({ paused: false, reason: null });
  });

  it('keeps created_at and moves updated_at when a page is upserted again', async () => {
    const before = await getPage(testDb.db, beta);

    await new Promise((resolve) => setTimeout(resolve, 10));
    await addPage(beta);

    const after = await getPage(testDb.db, beta);
    expect(after?.created_at).toEqual(before?.created_at);
    expect(after?.updated_at.getTime()).toBeGreaterThan(before!.updated_at.getTime());
  });

  it('leaves nothing behind when an upsert fails', async () => {
    const id = asPageId('clash-page');

    await expect(addPage(id, 'fb-alpha')).rejects.toThrow();

    expect(await getPage(testDb.db, id)).toBeUndefined();
    await expect(getPageState(testDb.db, id)).rejects.toThrow('unknown page');
  });

  it('replaces the reason when a paused page is paused again', async () => {
    await setPaused(testDb.db, alpha, 'first');
    await setPaused(testDb.db, alpha, 'second');

    expect(await getPageState(testDb.db, alpha)).toMatchObject({ paused: true, reason: 'second' });
  });

  it('stores the payload, run id and stage as given', async () => {
    const runId = newRunId();
    const payload = { title: 'Tin "nóng" \\ hôm nay', list: [1, null, { deep: [] }], none: null };
    const { id } = await appendEvent(testDb.db, {
      pageId: alpha,
      runId,
      type: 'payload.check',
      stage: 'draft',
      payload,
    });

    const [event] = await listEvents(testDb.db, alpha, { type: 'payload.check' });

    expect(typeof id).toBe('string');
    expect(event).toMatchObject({ id, run_id: runId, stage: 'draft', payload });
  });

  it('rejects an event for an unknown page', async () => {
    await expect(
      appendEvent(testDb.db, {
        pageId: asPageId('no-such-page'),
        runId: null,
        type: 'x',
        stage: null,
        payload: {},
      }),
    ).rejects.toThrow();
  });

  it('orders by time first and by numeric id on a tie, and limits after ordering', async () => {
    for (const pageId of [alpha, null]) {
      const type = `order.${pageId}`;
      const row = { page_id: pageId, run_id: null, stage: null, type };
      const day = (n: number) => new Date(Date.UTC(2026, 0, n));
      // Inserted newest first, so id order and time order disagree. Twelve ties cross id 9 -> 10.
      const inserted = await testDb.db
        .insertInto('events')
        .values([
          { ...row, created_at: day(20) },
          ...Array.from({ length: 12 }, () => ({ ...row, created_at: day(10) })),
          { ...row, created_at: day(1) },
        ])
        .returning('id')
        .execute();
      const ids = inserted.map((event) => event.id);
      const expected = [ids[0], ...ids.slice(1, 13).reverse(), ids[13]];
      const list = (opts: { since?: Date; limit?: number }) =>
        pageId === null
          ? listGlobalEvents(testDb.db, { type, ...opts })
          : listEvents(testDb.db, pageId, { type, ...opts });

      expect((await list({})).map((event) => event.id)).toEqual(expected);
      expect((await list({ since: day(10), limit: 2 })).map((event) => event.id)).toEqual(
        expected.slice(0, 2),
      );
      expect(await list({ since: day(11) })).toHaveLength(1);
    }
  });

  it('returns the newest 100 events by default', async () => {
    const id = asPageId('busy-page');
    await addPage(id);
    await testDb.db
      .insertInto('events')
      .values(
        Array.from({ length: 105 }, (_, i) => ({
          page_id: id,
          run_id: null,
          stage: null,
          type: `n${i}`,
          created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        })),
      )
      .execute();

    const events = await listEvents(testDb.db, id);

    expect(events).toHaveLength(100);
    expect(events[0]?.type).toBe('n104');
    expect(events[99]?.type).toBe('n5');
  });

  it.each(PAGE_OWNED_TABLES)('filters %s by page_id before the caller adds anything', (table) => {
    const query = selectForPage(testDb.db, table, beta).selectAll().compile();

    expect(query.sql).toContain(`from "${table}" where "page_id" = $1`);
    expect(query.parameters).toEqual([beta]);
  });

  it('keeps the page filter when the caller adds an OR condition', async () => {
    const rows = await selectForPage(testDb.db, 'page_state', beta)
      .select('page_id')
      .where((eb) => eb.or([eb('paused', '=', true), eb('paused', '=', false)]))
      .execute();

    expect(rows).toEqual([{ page_id: beta }]);
  });
});
