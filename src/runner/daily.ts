// The whole day, in order: lock -> watchdog -> per page (ingest -> pipeline) -> analytics -> digest.
// Every stage is idempotent, so running the day again is how an interrupted run resumes.
import { performance } from 'node:perf_hooks';

import type { AppConfig, LoadedConfig } from '../core/config/index.js';
import { newRunId, type PageId, type RunId } from '../core/ids.js';
import { type Logger, withContext } from '../core/logger.js';
import { secretValues } from '../core/secrets.js';
import type { Db } from '../db/connection.js';
import { appendEvent, listEvents, listGlobalEvents } from '../db/repositories/events.js';
import { getPageState } from '../db/repositories/page-state.js';
import { isGloballyPaused } from '../pipeline/pause.js';
import { localDate } from '../pipeline/slots.js';
import type { RunLock } from './lock.js';
import { runBounded } from './pool.js';
import {
  type DailyRunReport,
  type PageRunResult,
  RUN_STAGES,
  RUNNER_EVENTS,
  type RunnerStages,
  type RunStage,
  type StageContext,
  type StageOutcome,
  type StageResult,
} from './types.js';

export interface DailyRunDeps {
  db: Db;
  app: AppConfig;
  profiles: LoadedConfig['pages'];
  stages: RunnerStages;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  lock: () => Promise<RunLock>;
  runId?: RunId;
  logger?: Logger;
  pageState?: typeof getPageState;
}

const MAX_TEXT_LENGTH = 300;
const MAX_PAYLOAD_BYTES = 4096;

/** First line only, without secrets, at most 300 characters, and always storable as jsonb. */
function safeText(text: string, env: NodeJS.ProcessEnv): string {
  // Scrub before cutting, so that no part of a secret survives. Longest first: a URL before its password.
  const scrubbed = secretValues(env)
    .sort((a, b) => b.length - a.length)
    .reduce((result, secret) => result.replaceAll(secret, '[REDACTED]'), text);
  const [firstLine = ''] = scrubbed.trim().split(/[\r\n]/);
  // jsonb rejects NUL and lone surrogates; cutting by code points never creates one.
  const printable = firstLine.replace(/\p{Cc}/gu, ' ').replace(/\p{Cs}/gu, '�');
  return Array.from(printable).slice(0, MAX_TEXT_LENGTH).join('');
}

function errorText(error: unknown, env: NodeJS.ProcessEnv): string {
  if (!(error instanceof Error)) return safeText(String(error), env);
  return safeText(error.message || error.name, env);
}

function stagePayload(runDate: string, outcome: StageOutcome): Record<string, unknown> {
  const { stage, status, note, counts, durationMs, error } = outcome;
  const payload = { runDate, stage, status, note, counts, durationMs, ...(error === undefined ? {} : { error }) };
  // The texts are capped, so only an unusually large `counts` can exceed the limit.
  if (Buffer.byteLength(JSON.stringify(payload)) <= MAX_PAYLOAD_BYTES) return payload;
  return { ...payload, counts: {} };
}

/** The latest earlier run, if it never wrote its end event. */
async function findUnfinishedRun(
  db: Db,
  pageKeys: PageId[],
): Promise<DailyRunReport['previousUnfinished']> {
  const [start] = await listGlobalEvents(db, { type: RUNNER_EVENTS.start, limit: 1 });
  if (start === undefined || start.run_id === null) return null;
  const runId = start.run_id;
  const since = start.created_at;

  const ends = await listGlobalEvents(db, { type: RUNNER_EVENTS.end, since });
  if (ends.some((end) => end.run_id === runId)) return null;

  const query = { type: RUNNER_EVENTS.stage, since };
  const lists = [await listGlobalEvents(db, query)];
  for (const pageId of pageKeys) lists.push(await listEvents(db, pageId, query));

  // The identity column gives the write order across all pages.
  const last = lists
    .flat()
    .filter((event) => event.run_id === runId)
    .reduce<{ id: bigint; stage: string | null } | null>((newest, event) => {
      const id = BigInt(event.id);
      return newest === null || id > newest.id ? { id, stage: event.stage } : newest;
    }, null);

  return {
    runId,
    lastStage: RUN_STAGES.find((stage) => stage === last?.stage) ?? null,
    startedAt: since,
  };
}

/** The payload of the `run.daily.end` event. */
export function summarizeRun(report: DailyRunReport): Record<string, unknown> {
  const stages = Object.fromEntries(
    RUN_STAGES.map((stage) => [stage, { ok: 0, skipped: 0, failed: 0 }]),
  ) as Record<RunStage, Record<StageOutcome['status'], number>>;
  for (const outcome of [...report.global, ...report.pages.flatMap((page) => page.stages)]) {
    stages[outcome.stage][outcome.status] += 1;
  }

  const failedPages = report.pages.filter((page) => !page.ok).map((page) => page.pageId);
  return {
    runDate: report.runDate,
    dryRun: report.dryRun,
    ok: report.ok,
    durationMs: report.finishedAt.getTime() - report.startedAt.getTime(),
    pages: {
      total: report.pages.length,
      ok: report.pages.length - failedPages.length,
      failed: failedPages.length,
    },
    stages,
    failedPages,
    globalPause: report.globalPause,
  };
}

/**
 * Runs the day for all pages, or for `opts.pageKeys`. A failing stage becomes a `failed` outcome and
 * the run goes on. Rejects before anything happens on an unknown page or a held lock.
 */
export async function runDaily(
  deps: DailyRunDeps,
  opts: { pageKeys?: PageId[]; dryRun?: boolean } = {},
): Promise<DailyRunReport> {
  for (const key of opts.pageKeys ?? []) {
    if (!deps.profiles.has(key)) throw new Error(`unknown page: ${key}`);
  }
  const allKeys = [...deps.profiles.keys()].sort();
  const selected = opts.pageKeys === undefined ? null : [...new Set(opts.pageKeys)].sort();

  const lock = await deps.lock();
  try {
    return await runLocked(deps, {
      allKeys,
      pageKeys: selected ?? allKeys,
      selected,
      dryRun: opts.dryRun ?? false,
    });
  } finally {
    await lock.release();
  }
}

async function runLocked(
  deps: DailyRunDeps,
  run: { allKeys: PageId[]; pageKeys: PageId[]; selected: PageId[] | null; dryRun: boolean },
): Promise<DailyRunReport> {
  const { db, app, env, stages } = deps;
  const { pageKeys, selected, dryRun } = run;
  const startedAt = deps.now();
  const runId = deps.runId ?? newRunId(startedAt);
  const runDate = localDate(startedAt, app.timezone);

  const previousUnfinished = await findUnfinishedRun(db, run.allKeys);
  await appendEvent(db, {
    pageId: null,
    runId,
    type: RUNNER_EVENTS.start,
    stage: 'runner',
    payload: { runDate, dryRun, pageKeys, pid: process.pid },
  });

  async function runStage(
    stage: RunStage,
    pageId: PageId | null,
    call: (ctx: StageContext) => Promise<StageResult>,
  ): Promise<StageOutcome> {
    const logger =
      deps.logger === undefined ? undefined : withContext(deps.logger, { pageId, runId, stage });
    const ctx: StageContext = {
      runId,
      runDate,
      now: deps.now,
      dryRun,
      ...(logger === undefined ? {} : { logger }),
    };
    const began = performance.now();
    const elapsed = (): number => Math.round(performance.now() - began);

    let outcome: StageOutcome;
    try {
      const { status, note, counts } = await call(ctx);
      outcome = {
        stage,
        pageId,
        status,
        note: safeText(note, env),
        counts: { ...counts },
        durationMs: elapsed(),
      };
    } catch (reason) {
      const error = errorText(reason, env);
      outcome = { stage, pageId, status: 'failed', note: '', counts: {}, durationMs: elapsed(), error };
      logger?.error({ error }, 'stage failed');
    }

    // The trail is for diagnosis: losing one entry must not cost a page its remaining stages.
    try {
      await appendEvent(db, {
        pageId,
        runId,
        type: RUNNER_EVENTS.stage,
        stage,
        payload: stagePayload(runDate, outcome),
      });
    } catch (reason) {
      logger?.error({ error: errorText(reason, env) }, 'stage event not written');
    }
    return outcome;
  }

  const watchdog = await runStage('watchdog', null, (ctx) => stages.watchdog(ctx, selected));
  const globalPause = isGloballyPaused(app, env);
  const pageState = deps.pageState ?? getPageState;

  const skipped = (note: string): StageResult => ({ status: 'skipped', note, counts: {} });

  async function runPage(pageId: PageId): Promise<PageRunResult> {
    const ingest = await runStage('ingest', pageId, (ctx) => stages.ingest(ctx, pageId));
    // A pause state that cannot be read fails the stage: never publish for a page that may be paused.
    const pipeline = await runStage('pipeline', pageId, async (ctx) => {
      if (globalPause.paused) return skipped(`global pause: ${globalPause.reason}`);
      const state = await pageState(db, pageId);
      if (state.paused) return skipped(`page paused: ${state.reason ?? 'no reason recorded'}`);
      return stages.pipeline(ctx, pageId);
    });
    const outcomes = [ingest, pipeline];
    return { pageId, stages: outcomes, ok: outcomes.every((o) => o.status !== 'failed') };
  }

  const pages = (await runBounded(pageKeys, app.runner.concurrency, runPage)).map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });

  const analytics = await runStage('analytics', null, (ctx) => stages.analytics(ctx, selected));
  const digest = await runStage('digest', null, (ctx) => stages.digest(ctx));
  const global = [watchdog, analytics, digest];

  const report: DailyRunReport = {
    runId,
    runDate,
    startedAt,
    finishedAt: deps.now(),
    dryRun,
    pageKeys,
    globalPause,
    previousUnfinished,
    global,
    pages,
    ok: global.every((o) => o.status !== 'failed') && pages.every((page) => page.ok),
  };
  await appendEvent(db, {
    pageId: null,
    runId,
    type: RUNNER_EVENTS.end,
    stage: 'runner',
    payload: summarizeRun(report),
  });
  return report;
}
