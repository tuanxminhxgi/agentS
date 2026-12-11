import type { PageId, RunId } from '../core/ids.js';
import type { Db } from '../db/connection.js';
import { appendEvent } from '../db/repositories/events.js';
import { getPageState, setPaused } from '../db/repositories/page-state.js';
import { GLOBAL_REASON_PREFIX, WATCHDOG_EVENTS, type Trip } from './types.js';

interface TripOptions {
  runId: RunId;
  dryRun?: boolean;
  global?: boolean;
}

/**
 * The only way a breaker acts, and it can only pause: a page that is already paused keeps its
 * reason (the owner may already have read it) and gets no second event. With `dryRun` nothing is
 * written and `newlyPaused` says what a real run would do.
 */
export async function tripPage(
  db: Db,
  pageId: PageId,
  trip: Trip,
  opts: TripOptions,
): Promise<{ newlyPaused: boolean; alreadyPaused: boolean }> {
  const state = await getPageState(db, pageId);
  if (state.paused) return { newlyPaused: false, alreadyPaused: true };
  if (opts.dryRun) return { newlyPaused: true, alreadyPaused: false };

  const global = opts.global ?? false;
  const reason = global ? `${GLOBAL_REASON_PREFIX}${trip.reason}` : trip.reason;
  await setPaused(db, pageId, reason);
  await appendEvent(db, {
    pageId,
    runId: opts.runId,
    type: WATCHDOG_EVENTS.trip,
    stage: 'watchdog',
    payload: {
      breaker: trip.breaker,
      reason,
      observed: trip.observed,
      threshold: trip.threshold,
      details: trip.details,
      global,
    },
  });
  return { newlyPaused: true, alreadyPaused: false };
}

/** Trips every given page with a `global:` reason; returns the pages that were newly paused. */
export async function tripAllPages(
  db: Db,
  pageIds: PageId[],
  trip: Trip,
  opts: { runId: RunId; dryRun?: boolean },
): Promise<PageId[]> {
  const paused: PageId[] = [];
  for (const pageId of pageIds) {
    const result = await tripPage(db, pageId, trip, { ...opts, global: true });
    if (result.newlyPaused) paused.push(pageId);
  }
  return paused;
}
