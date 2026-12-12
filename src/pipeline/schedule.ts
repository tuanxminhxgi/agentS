// The only step of the pipeline that creates a post. The order is fixed: brief status, shadow mode,
// slot time, global pause, page pause, Meta call - nothing slow sits between a pause and the call.
import { createHash } from 'node:crypto';

import type { AppConfig } from '../core/config/app-schema.js';
import type { PageProfile } from '../core/config/page-schema.js';
import type { PageId } from '../core/ids.js';
import { type Logger, withContext } from '../core/logger.js';
import type { Db } from '../db/connection.js';
import { type BriefRow, getBrief, setBriefStatus } from '../db/repositories/briefs.js';
import { type DraftRow, listDrafts } from '../db/repositories/drafts.js';
import { getPageState } from '../db/repositories/page-state.js';
import { type PostRow, getPostByKey } from '../db/repositories/posts.js';
import { zonedTimeToUtc } from '../ingest/dates.js';
import { MetaError } from '../meta/errors.js';
import type { MetaPublisher, PublishResult } from '../meta/publish.js';
import { assertSchedulable, schedulableWindow } from '../meta/schedule.js';
import { isGloballyPaused } from './pause.js';

const MINUTE_MS = 60_000;
/** The publisher checks the time again, a moment later than this module does. */
const CALL_SLACK_MS = 5_000;
const MAX_JITTER_MINUTES = 5;
const SLOT_MISSED = 'slot-missed';

type Profile = PageProfile & { key: PageId };

export function slotIdempotencyKey(pageId: PageId, slotKey: string): string {
  return `pipeline:${pageId}:${slotKey}`;
}

export interface ScheduleDeps {
  db: Db;
  publisher: MetaPublisher;
  app: AppConfig;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  logger?: Logger;
  pageState?: typeof getPageState;
}

export type ScheduleResult =
  | { outcome: 'scheduled'; fbPostId: string; at: Date; idempotencyKey: string; reused: boolean }
  | { outcome: 'awaiting-approval' }
  | { outcome: 'paused'; reason: string }
  | { outcome: 'dropped'; reason: 'slot-missed' }
  | { outcome: 'publish-error'; kind: string; message: string };

export class NotAwaitingApprovalError extends Error {
  override name = 'NotAwaitingApprovalError';
}

/** A draft that can be posted. Anything else reaching this stage is a programming error. */
interface Ready {
  draftId: string;
  imagePath: string;
  caption: string;
}

function ready(pageId: PageId, briefId: string, draft: DraftRow | undefined): Ready {
  if (!draft) throw new Error(`brief ${briefId} has no accepted draft`);
  if (draft.pageId !== pageId || draft.briefId !== briefId) {
    throw new Error(`draft ${draft.id} does not belong to brief ${briefId} of page ${pageId}`);
  }
  if (draft.status !== 'accepted') throw new Error(`draft ${draft.id} is not accepted`);
  if (!draft.imagePath) throw new Error(`draft ${draft.id} has no image`);
  if (!draft.caption) throw new Error(`draft ${draft.id} has no caption`);
  return { draftId: draft.id, imagePath: draft.imagePath, caption: draft.caption };
}

/** `YYYY-MM-DD` parts and the minute of the day of `at`, as read on a clock in `timeZone`. */
function wallClock(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    minuteOfDay: get('hour') * 60 + get('minute'),
  };
}

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

/** When the posting window that holds `slotAt` closes; null when no window holds it. */
function windowEnd(
  slotAt: Date,
  windows: Profile['postingWindows'],
  timeZone: string,
): number | null {
  const { year, month, day, minuteOfDay } = wallClock(slotAt, timeZone);
  const ends = windows
    .filter((w) => minutesOf(w.start) <= minuteOfDay && minuteOfDay <= minutesOf(w.end))
    .map((w) => minutesOf(w.end));
  if (ends.length === 0) return null;
  const end = Math.max(...ends);
  const parts = { year, month, day, hour: Math.floor(end / 60), minute: end % 60 };
  return zonedTimeToUtc(parts, timeZone).getTime();
}

/**
 * A new time for a slot that is too soon or past: the earliest minute Meta accepts plus a few
 * minutes seeded by the key, never after the slot's own window. Null when that window is over.
 */
function moveInWindow(
  slotAt: Date,
  earliest: number,
  windows: Profile['postingWindows'],
  timeZone: string,
  seed: string,
): Date | null {
  const end = windowEnd(slotAt, windows, timeZone);
  const first = Math.ceil(earliest / MINUTE_MS) * MINUTE_MS;
  if (end === null || first > end) return null;

  const jitter = createHash('sha256').update(seed).digest().readUInt8(0) % (MAX_JITTER_MINUTES + 1);
  let at = Math.min(first + jitter * MINUTE_MS, end);
  if (at < earliest + CALL_SLACK_MS && at + MINUTE_MS <= end) at += MINUTE_MS;
  return new Date(at);
}

async function recordScheduled(
  deps: ScheduleDeps,
  brief: BriefRow,
  post: { fbPostId: string; at: Date; idempotencyKey: string; reused: boolean },
): Promise<ScheduleResult> {
  await setBriefStatus(deps.db, brief.pageId, brief.id, 'scheduled', { slotAt: post.at });
  return { outcome: 'scheduled', ...post };
}

/** For a post Meta already has: only the brief is brought up to date, nothing is sent. */
function recordExisting(
  deps: ScheduleDeps,
  brief: BriefRow,
  post: PostRow & { fbPostId: string },
): Promise<ScheduleResult> {
  return recordScheduled(deps, brief, {
    fbPostId: post.fbPostId,
    at: post.scheduledAt ?? brief.slotAt,
    idempotencyKey: post.idempotencyKey,
    reused: true,
  });
}

const isRemote = (post: PostRow | undefined): post is PostRow & { fbPostId: string } =>
  Boolean(post?.fbPostId);

function publishError(error: MetaError): ScheduleResult {
  return { outcome: 'publish-error', kind: error.kind, message: error.message };
}

/** Shadow check, slot time, pauses and the Meta call, for a brief whose status allows them. */
async function publishSlot(
  deps: ScheduleDeps,
  profile: Profile,
  brief: BriefRow,
  draft: Ready,
  post: PostRow | undefined,
  approval: { at?: Date } | null,
): Promise<ScheduleResult> {
  const { db, app } = deps;
  const pageId = profile.key;
  const idempotencyKey = slotIdempotencyKey(pageId, brief.slotKey);

  if (!approval && !profile.autoPublish) {
    if (isRemote(post)) return recordExisting(deps, brief, post);
    await setBriefStatus(db, pageId, brief.id, 'awaiting-approval');
    return { outcome: 'awaiting-approval' };
  }

  const now = deps.now();
  const earliest = schedulableWindow(now, app.meta.schedule).earliest.getTime();
  let at = approval?.at ?? brief.slotAt;

  if (post && post.status !== 'failed') {
    // Meta has this post, or may have it: its time is never moved and the slot never dropped.
    at = post.scheduledAt ?? brief.slotAt;
    if (at.getTime() < earliest + CALL_SLACK_MS) {
      if (isRemote(post)) return recordExisting(deps, brief, post);
      return {
        outcome: 'publish-error',
        kind: 'publish-in-progress',
        message: `the outcome of post ${post.id} is unknown; check the page before doing anything`,
      };
    }
  } else if (approval?.at) {
    // The owner chose this time: it is refused when Meta cannot take it, never replaced.
    try {
      assertSchedulable(at, now, app.meta.schedule);
    } catch (error) {
      if (error instanceof MetaError) return publishError(error);
      throw error;
    }
  } else if (at.getTime() < earliest + CALL_SLACK_MS) {
    const windows = profile.postingWindows;
    const moved = moveInWindow(at, earliest, windows, app.timezone, idempotencyKey);
    if (!moved) {
      await setBriefStatus(db, pageId, brief.id, 'dropped', { droppedReason: SLOT_MISSED });
      return { outcome: 'dropped', reason: SLOT_MISSED };
    }
    at = moved;
    await setBriefStatus(db, pageId, brief.id, brief.status, { slotAt: at });
  }

  // The pauses are read here, last: the owner may have paused while the earlier steps ran.
  const global = isGloballyPaused(app, deps.env);
  if (global.paused) return { outcome: 'paused', reason: global.reason ?? 'global pause' };
  const state = await (deps.pageState ?? getPageState)(db, pageId);
  if (state.paused) return { outcome: 'paused', reason: state.reason ?? 'page paused' };

  let result: PublishResult;
  try {
    result = await deps.publisher.publishPhotoPost({
      pageId,
      fbPageId: profile.facebookPageId,
      idempotencyKey,
      imagePath: draft.imagePath,
      caption: draft.caption,
      mode: { kind: 'scheduled', at },
      draftId: draft.draftId,
    });
  } catch (error) {
    // The brief keeps its status, so that a later run tries again under the same key.
    if (error instanceof MetaError) return publishError(error);
    throw error;
  }

  return recordScheduled(deps, brief, {
    fbPostId: result.fbPostId,
    at: result.scheduledAt ?? at,
    idempotencyKey,
    reused: result.reused,
  });
}

function logged(deps: ScheduleDeps, brief: BriefRow, result: ScheduleResult): ScheduleResult {
  if (!deps.logger) return result;
  const log = withContext(deps.logger, { pageId: brief.pageId, stage: 'schedule' });
  const fields = { briefId: brief.id, slotKey: brief.slotKey, ...result };
  if (result.outcome === 'publish-error') log.warn(fields, 'slot not scheduled');
  else log.info(fields, 'slot handled');
  return result;
}

/**
 * Schedules the accepted draft of one slot, or says why not. The brief is read again, so a stale
 * row of the caller cannot schedule a slot a second time.
 */
export async function scheduleSlot(
  deps: ScheduleDeps,
  profile: Profile,
  brief: BriefRow,
  draft: DraftRow,
): Promise<ScheduleResult> {
  const pageId = profile.key;
  const current = await getBrief(deps.db, pageId, brief.id);
  if (!current) throw new Error(`brief ${brief.id} not found for page ${pageId}`);
  const key = slotIdempotencyKey(pageId, current.slotKey);
  const post = await getPostByKey(deps.db, pageId, key);

  const run = async (): Promise<ScheduleResult> => {
    switch (current.status) {
      case 'accepted':
        return publishSlot(deps, profile, current, ready(pageId, current.id, draft), post, null);
      case 'scheduled':
        if (!isRemote(post)) throw new Error(`brief ${current.id} is scheduled but has no post`);
        return recordExisting(deps, current, post);
      case 'awaiting-approval':
        // A post here means an approval stopped between the Meta call and the brief update.
        return isRemote(post)
          ? recordExisting(deps, current, post)
          : { outcome: 'awaiting-approval' };
      case 'dropped':
        if (current.droppedReason === SLOT_MISSED) {
          return { outcome: 'dropped', reason: SLOT_MISSED };
        }
        break;
    }
    throw new Error(`brief ${current.id} cannot be scheduled: its status is ${current.status}`);
  };

  return logged(deps, current, await run());
}

/** The owner's approval of a shadow draft: scheduled despite `autoPublish: false`, not past a pause. */
export async function approveSlot(
  deps: ScheduleDeps,
  profile: Profile,
  briefId: string,
  opts: { at?: Date } = {},
): Promise<ScheduleResult> {
  const pageId = profile.key;
  const brief = await getBrief(deps.db, pageId, briefId);
  if (brief?.status !== 'awaiting-approval') {
    throw new NotAwaitingApprovalError(
      `brief ${briefId} of page ${pageId} is not awaiting approval ` +
        `(${brief ? `status ${brief.status}` : 'not found'})`,
    );
  }
  const drafts = await listDrafts(deps.db, pageId, briefId);
  const draft = drafts.filter((d) => d.status === 'accepted').at(-1);
  const post = await getPostByKey(deps.db, pageId, slotIdempotencyKey(pageId, brief.slotKey));
  const approval = opts.at === undefined ? {} : { at: opts.at };
  const accepted = ready(pageId, briefId, draft);
  const result = await publishSlot(deps, profile, brief, accepted, post, approval);
  return logged(deps, brief, result);
}
