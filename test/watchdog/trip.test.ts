import { readFile } from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId, newRunId } from '../../src/core/ids.js';
import { listEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { getPageState, setPaused } from '../../src/db/repositories/page-state.js';
import { tripAllPages, tripPage } from '../../src/watchdog/trip.js';
import type { Trip } from '../../src/watchdog/types.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');

const trip: Trip = {
  breaker: 'scheduling-failures',
  reason: 'scheduling-failures: 3 failures >= 3',
  observed: 3,
  threshold: 3,
  details: { publishErrors: 2 },
};

describe('the breakers only pause', () => {
  it.each(['breakers.ts', 'trip.ts'])('%s never resumes a page', async (file) => {
    const source = await readFile(new URL(`../../src/watchdog/${file}`, import.meta.url), 'utf8');
    expect(source).not.toContain('resumePage');
  });
});

describe.skipIf(!hasTestDb())('tripPage / tripAllPages', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  const runId = newRunId();

  beforeAll(async () => {
    testDb = await withTestDb();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  // Fresh pages for every test.
  async function freshPages(): Promise<void> {
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
      await testDb.db
        .updateTable('page_state')
        .set({ paused: false, reason: null })
        .where('page_id', '=', id)
        .execute();
      await testDb.db.deleteFrom('events').where('page_id', '=', id).execute();
    }
  }

  it('pauses with the trip reason and appends one event', async () => {
    await freshPages();
    const result = await tripPage(testDb.db, alpha, trip, { runId });

    expect(result).toEqual({ newlyPaused: true, alreadyPaused: false });
    expect(await getPageState(testDb.db, alpha)).toMatchObject({
      paused: true,
      reason: trip.reason,
    });
    expect((await getPageState(testDb.db, beta)).paused).toBe(false);

    const events = await listEvents(testDb.db, alpha, { type: 'watchdog.trip' });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({
      breaker: 'scheduling-failures',
      reason: trip.reason,
      observed: 3,
      threshold: 3,
      details: { publishErrors: 2 },
      global: false,
    });
  });

  it('keeps the first reason on a second trip and appends nothing', async () => {
    await freshPages();
    await tripPage(testDb.db, alpha, trip, { runId });
    const second = await tripPage(
      testDb.db,
      alpha,
      { ...trip, breaker: 'graph-access', reason: 'graph-access: other' },
      { runId },
    );

    expect(second).toEqual({ newlyPaused: false, alreadyPaused: true });
    expect((await getPageState(testDb.db, alpha)).reason).toBe(trip.reason);
    expect(await listEvents(testDb.db, alpha, { type: 'watchdog.trip' })).toHaveLength(1);
  });

  it("keeps the owner's reason on a page the owner paused", async () => {
    await freshPages();
    await setPaused(testDb.db, alpha, 'owner: holiday');
    const result = await tripPage(testDb.db, alpha, trip, { runId });

    expect(result).toEqual({ newlyPaused: false, alreadyPaused: true });
    expect((await getPageState(testDb.db, alpha)).reason).toBe('owner: holiday');
    expect(await listEvents(testDb.db, alpha, { type: 'watchdog.trip' })).toHaveLength(0);
  });

  it('tripAllPages pauses every page with a global: reason', async () => {
    await freshPages();
    const paused = await tripAllPages(testDb.db, [alpha, beta], trip, { runId });

    expect(paused).toEqual([alpha, beta]);
    for (const id of [alpha, beta]) {
      expect(await getPageState(testDb.db, id)).toMatchObject({
        paused: true,
        reason: `global:${trip.reason}`,
      });
      const events = await listEvents(testDb.db, id, { type: 'watchdog.trip' });
      expect(events).toHaveLength(1);
      expect(events[0]?.payload).toMatchObject({ global: true, reason: `global:${trip.reason}` });
    }
  });

  it('tripAllPages returns only the pages it newly paused', async () => {
    await freshPages();
    await setPaused(testDb.db, beta, 'owner: holiday');
    const paused = await tripAllPages(testDb.db, [alpha, beta], trip, { runId });

    expect(paused).toEqual([alpha]);
    expect((await getPageState(testDb.db, beta)).reason).toBe('owner: holiday');
  });

  it('dryRun writes nothing and reports what would happen', async () => {
    await freshPages();
    await setPaused(testDb.db, beta, 'owner: holiday');

    expect(await tripPage(testDb.db, alpha, trip, { runId, dryRun: true })).toEqual({
      newlyPaused: true,
      alreadyPaused: false,
    });
    expect(await tripAllPages(testDb.db, [alpha, beta], trip, { runId, dryRun: true })).toEqual([
      alpha,
    ]);

    expect((await getPageState(testDb.db, alpha)).paused).toBe(false);
    expect((await getPageState(testDb.db, beta)).reason).toBe('owner: holiday');
    expect(await listEvents(testDb.db, alpha, { type: 'watchdog.trip' })).toHaveLength(0);
    expect(await listEvents(testDb.db, beta, { type: 'watchdog.trip' })).toHaveLength(0);
  });
});
