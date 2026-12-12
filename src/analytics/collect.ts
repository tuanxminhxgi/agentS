// The metrics collector: post insights per due window, one page snapshot per completed local day.
// It only reads from Meta, and no caption or comment text passes through it.
import type { AppConfig } from '../core/config/app-schema.js';
import type { LoadedConfig } from '../core/config/loader.js';
import type { PageId, RunId } from '../core/ids.js';
import { type Logger, withContext } from '../core/logger.js';
import { secretValues } from '../core/secrets.js';
import type { Db } from '../db/connection.js';
import { appendEvent } from '../db/repositories/events.js';
import { insertPageSnapshot, snapshotDates } from '../db/repositories/page-snapshots.js';
import { type DuePost, insertPostMetrics, listDuePosts } from '../db/repositories/post-metrics.js';
import { updatePostRemoteStatus } from '../db/repositories/posts.js';
import type { MetaReader } from '../meta/client.js';
import { MetaAuthError, MetaError } from '../meta/errors.js';
import type { MetricValue, PostInsights } from '../meta/insights.js';
import { localDate, zonedMinuteToUtc } from '../pipeline/slots.js';
import { ANALYTICS_EVENTS, type PageCollectReport, WINDOW_HOURS } from './types.js';

export type AnalyticsReader = Pick<
  MetaReader,
  'getPostStatus' | 'getPostInsights' | 'getPageInsights'
>;

export interface CollectDeps {
  db: Db;
  app: AppConfig;
  profiles: LoadedConfig['pages'];
  reader: AnalyticsReader;
  runId: RunId;
  logger?: Logger;
}

const STAGE = 'analytics';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Far enough back to list every post, so that the ones past `maxPostAgeDays` can be counted. */
const ANY_AGE_DAYS = 36_500;
const MAX_ERROR_LENGTH = 300;

/** What the collection of one page works on. */
interface PageRun {
  deps: CollectDeps;
  pageId: PageId;
  now: Date;
  report: PageCollectReport;
  unsupported: Set<string>;
  log: Logger | undefined;
}

function countWindow(run: PageRun, dueAt: Date): void {
  const { overdueAfterHours } = run.deps.app.analytics.collect;
  run.report.collected += 1;
  if (run.now.getTime() - dueAt.getTime() >= overdueAfterHours * HOUR_MS) run.report.overdue += 1;
}

/** A failed call is counted and the page goes on; a refused token ends the page's collection. */
function countError(run: PageRun, error: unknown, what: Record<string, string>): void {
  if (!(error instanceof MetaError) || error instanceof MetaAuthError) throw error;
  run.report.errors += 1;
  run.log?.warn({ ...what, kind: error.kind, code: error.code }, 'analytics call failed');
}

/** The posts to work on in this run; those too old or over the cap are counted as skipped. */
async function duePosts(run: PageRun): Promise<DuePost[]> {
  const { windows, maxPostAgeDays, maxPostsPerPage } = run.deps.app.analytics.collect;
  const posts = await listDuePosts(run.deps.db, run.pageId, {
    now: run.now,
    windows: windows.map((name) => ({ name, hours: WINDOW_HOURS[name] })),
    maxPostAgeDays: ANY_AGE_DAYS,
    limit: Number.MAX_SAFE_INTEGER,
  });
  const oldest = run.now.getTime() - maxPostAgeDays * DAY_MS;
  const batch = posts
    .filter((post) => post.scheduledAt.getTime() >= oldest)
    .slice(0, maxPostsPerPage);
  run.report.skipped += posts.length - batch.length;
  return batch;
}

/** Asks Meta what became of the post and records it. True when it is live, so has numbers. */
async function checkRemote(run: PageRun, post: DuePost): Promise<boolean> {
  const remote = await run.deps.reader.getPostStatus(post.fbPostId);
  // Moved to a later time on Facebook: it stays as it is here, and is looked at again next run.
  if (remote.status !== 'scheduled' && remote.status !== post.status) {
    await updatePostRemoteStatus(run.deps.db, run.pageId, post.fbPostId, {
      status: remote.status,
      permalink: remote.permalink,
    });
  }
  if (remote.status === 'published') return true;
  if (remote.status === 'deleted') run.report.deleted += 1;
  else run.report.skipped += 1;
  return false;
}

/** One insights call serves every window that is due: Meta only has the numbers of this moment. */
async function collectPost(run: PageRun, post: DuePost): Promise<void> {
  const { db, app, reader } = run.deps;
  if (post.status === 'scheduled' && !(await checkRemote(run, post))) return;

  let insights: PostInsights;
  try {
    insights = await reader.getPostInsights(post.fbPostId, app.meta.insights.postMetrics);
  } catch (error) {
    if (!(error instanceof MetaError) || error.kind !== 'not-found') throw error;
    if (await checkRemote(run, post)) throw error;
    return;
  }
  for (const name of insights.unsupported) run.unsupported.add(name);

  // A deleted post can fail metric by metric, which reads as "unsupported"; and a stored row is
  // never changed, so an empty one is not stored.
  if (Object.keys(insights.metrics).length === 0) {
    if (await checkRemote(run, post)) {
      run.report.errors += 1;
      run.log?.warn({ postId: post.postId }, 'no metric returned for the post');
    }
    return;
  }

  for (const { window, dueAt } of post.due) {
    const { created } = await insertPostMetrics(db, run.pageId, {
      postId: post.postId,
      window,
      metrics: insights.metrics,
      collectedAt: run.now,
    });
    if (created) countWindow(run, dueAt);
  }
}

/** The completed local days within the backfill range that have no snapshot, oldest first. */
async function missingDays(run: PageRun, today: string): Promise<string[]> {
  const { snapshotBackfillDays: count } = run.deps.app.analytics.collect;
  const daysBefore = (days: number) =>
    new Date(Date.parse(today) - days * DAY_MS).toISOString().slice(0, 10);
  const stored = new Set(await snapshotDates(run.deps.db, run.pageId, daysBefore(count)));
  return Array.from({ length: count }, (_, i) => daysBefore(count - i)).filter(
    (day) => !stored.has(day),
  );
}

async function collectSnapshots(run: PageRun, fbPageId: string): Promise<void> {
  const { db, app, reader } = run.deps;
  const today = localDate(run.now, app.timezone);
  const missing = await missingDays(run, today);
  const first = missing[0];
  if (first === undefined) return;

  const insights = await reader.getPageInsights(
    fbPageId,
    {
      since: zonedMinuteToUtc(first, 0, app.timezone),
      until: zonedMinuteToUtc(today, 0, app.timezone),
    },
    app.meta.insights.pageMetrics,
  );
  for (const name of insights.unsupported) run.unsupported.add(name);

  const days = new Map<string, Record<string, MetricValue>>();
  for (const [name, points] of Object.entries(insights.series)) {
    for (const { endTime, value } of points) {
      const date = localDate(endTime, app.timezone);
      days.set(date, { ...days.get(date), [name]: value });
    }
  }
  // Only the missing days, which never include today: a partial day would understate the numbers.
  for (const date of missing) {
    const metrics = days.get(date);
    if (!metrics) continue;
    const { created } = await insertPageSnapshot(db, run.pageId, {
      date,
      metrics,
      unsupported: insights.unsupported,
    });
    if (created) run.report.snapshots += 1;
  }
}

async function collectRemote(run: PageRun, fbPageId: string, posts: DuePost[]): Promise<void> {
  let started = 0;
  try {
    for (const post of posts) {
      started += 1;
      try {
        await collectPost(run, post);
      } catch (error) {
        countError(run, error, { postId: post.postId });
      }
    }
    try {
      await collectSnapshots(run, fbPageId);
    } catch (error) {
      countError(run, error, { call: 'page insights' });
    }
  } catch (error) {
    if (!(error instanceof MetaAuthError)) throw error;
    run.report.errors += 1;
    run.report.skipped += posts.length - started;
    run.log?.error({ kind: error.kind, code: error.code }, 'page collection stopped');
  }
}

/** Stores every due post window and missing daily snapshot of one page. A dry run only counts. */
export async function collectPage(
  deps: CollectDeps,
  pageId: PageId,
  opts: { now: Date; dryRun: boolean },
): Promise<PageCollectReport> {
  const report: PageCollectReport = {
    pageId,
    collected: 0,
    overdue: 0,
    deleted: 0,
    errors: 0,
    skipped: 0,
    snapshots: 0,
    unsupported: [],
  };
  const run: PageRun = {
    deps,
    pageId,
    now: opts.now,
    report,
    unsupported: new Set(),
    log: deps.logger && withContext(deps.logger, { pageId, runId: deps.runId, stage: STAGE }),
  };
  const fbPageId = deps.profiles.get(pageId)?.facebookPageId;

  if (!fbPageId) {
    report.skipped = 1;
    run.log?.warn('page has no Facebook page id');
  } else if (opts.dryRun) {
    for (const post of await duePosts(run)) {
      for (const { dueAt } of post.due) countWindow(run, dueAt);
    }
    report.snapshots = (await missingDays(run, localDate(opts.now, deps.app.timezone))).length;
  } else {
    await collectRemote(run, fbPageId, await duePosts(run));
  }

  report.unsupported = [...run.unsupported];
  if (report.unsupported.length > 0) {
    run.log?.warn({ unsupported: report.unsupported }, 'unsupported metrics');
  }
  if (!opts.dryRun) {
    const { collected, overdue, deleted, errors, skipped, snapshots, unsupported } = report;
    await appendEvent(deps.db, {
      pageId,
      runId: deps.runId,
      type: ANALYTICS_EVENTS.collect,
      stage: STAGE,
      payload: { collected, overdue, deleted, errors, skipped, snapshots, unsupported },
    });
  }
  return report;
}

/** One line without secrets, fit for a report. */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return secretValues()
    .sort((a, b) => b.length - a.length)
    .reduce((text, secret) => text.replaceAll(secret, '[REDACTED]'), message)
    .replace(/(access_token|appsecret_proof)=[^&\s]+/g, '$1=[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_LENGTH);
}

/** `collectPage` for many pages, one at a time in key order; a page that throws stops no other. */
export async function collectPages(
  deps: CollectDeps,
  opts: { now: Date; dryRun: boolean; pageKeys: PageId[] | null },
): Promise<{ pages: PageCollectReport[]; failed: { pageId: PageId; error: string }[] }> {
  const pages: PageCollectReport[] = [];
  const failed: { pageId: PageId; error: string }[] = [];
  for (const pageId of [...(opts.pageKeys ?? deps.profiles.keys())].sort()) {
    try {
      pages.push(await collectPage(deps, pageId, opts));
    } catch (error) {
      const message = describeError(error);
      failed.push({ pageId, error: message });
      if (deps.logger) {
        withContext(deps.logger, { pageId, runId: deps.runId, stage: STAGE }).error(
          { error: message },
          'page collection failed',
        );
      }
    }
  }
  return { pages, failed };
}
