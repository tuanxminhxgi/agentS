import type { AppConfig, LoadedConfig } from '../core/config/index.js';
import type { PageId, RunId } from '../core/ids.js';
import type { Logger } from '../core/logger.js';
import type { Db } from '../db/connection.js';

export const RUN_STAGES = ['watchdog', 'ingest', 'pipeline', 'analytics', 'digest'] as const;
export type RunStage = (typeof RUN_STAGES)[number];
export const PAGE_STAGES = ['ingest', 'pipeline'] as const satisfies readonly RunStage[];

export interface StageContext {
  runId: RunId;
  runDate: string;
  now: () => Date;
  dryRun: boolean;
  logger?: Logger;
}

/** A failure is a throw. */
export interface StageResult {
  status: 'ok' | 'skipped';
  note: string;
  counts: Record<string, number>;
}

export interface StageOutcome {
  stage: RunStage;
  pageId: PageId | null;
  status: 'ok' | 'skipped' | 'failed';
  note: string;
  counts: Record<string, number>;
  durationMs: number;
  error?: string;
}

export interface RunnerStages {
  watchdog(ctx: StageContext, pageKeys: PageId[] | null): Promise<StageResult>;
  ingest(ctx: StageContext, pageId: PageId): Promise<StageResult>;
  pipeline(ctx: StageContext, pageId: PageId): Promise<StageResult>;
  analytics(ctx: StageContext, pageKeys: PageId[] | null): Promise<StageResult>;
  digest(ctx: StageContext): Promise<StageResult>;
}

export interface AnalyticsCollectContext {
  db: Db;
  app: AppConfig;
  profiles: LoadedConfig['pages'];
  pageKeys: PageId[] | null;
  runId: RunId;
  now: Date;
  dryRun: boolean;
  logger?: Logger;
}

/**
 * Collects every metric window that is due at `now` and not collected yet, however late, and
 * reports how many were overdue. Never calls a Meta write endpoint.
 */
export interface AnalyticsCollector {
  collect(
    ctx: AnalyticsCollectContext,
  ): Promise<{ collected: number; overdue: number; skipped: number; note?: string }>;
}

export interface PageRunResult {
  pageId: PageId;
  stages: StageOutcome[];
  ok: boolean;
}

export interface DailyRunReport {
  runId: RunId;
  runDate: string;
  startedAt: Date;
  finishedAt: Date;
  dryRun: boolean;
  pageKeys: PageId[];
  globalPause: { paused: boolean; reason: string | null };
  previousUnfinished: { runId: string; lastStage: RunStage | null; startedAt: Date } | null;
  global: StageOutcome[];
  pages: PageRunResult[];
  ok: boolean;
}

export const RUNNER_EVENTS = {
  start: 'run.daily.start',
  stage: 'run.stage',
  end: 'run.daily.end',
} as const;

/** EX_TEMPFAIL; the systemd service lists it in SuccessExitStatus. */
export const LOCK_HELD_EXIT_CODE = 75;
