import type { PageId, RunId } from '../core/ids.js';

export const PAGE_BREAKERS = [
  'reach-drop',
  'graph-access',
  'negative-comments',
  'scheduling-failures',
] as const;
export const GLOBAL_BREAKERS = [
  'review-rejection-rate',
  'guard-failure-rate',
  'meta-auth',
] as const;
export type PageBreakerId = (typeof PAGE_BREAKERS)[number];
export type GlobalBreakerId = (typeof GLOBAL_BREAKERS)[number];
export type BreakerId = PageBreakerId | GlobalBreakerId;

export interface Trip {
  breaker: BreakerId;
  reason: string;
  observed: number;
  threshold: number;
  details: Record<string, unknown>;
}

export interface BreakerCheck {
  breaker: BreakerId;
  status: 'ok' | 'tripped' | 'insufficient-data';
  note: string;
  trip?: Trip;
}

export type ManagedStatus = 'ok' | 'missing' | 'cannot-publish' | 'unknown';

export interface RateSample {
  failed: number;
  total: number;
}

export interface PageSignals {
  pageId: PageId;
  now: Date;
  recentSince: Date; // recentSince = max(now - window, last resume)
  reach: { recent: number[]; baseline: number[] };
  graph: { accessErrors: { kind: string; at: Date }[]; managed: ManagedStatus };
  comments: { recent: RateSample; baseline: RateSample }; // failed = negative sentiment or abusive
  scheduling: {
    failures: { source: 'publish-error' | 'post-failed'; at: Date; kind: string | null }[];
  };
}

export interface GlobalSignals {
  now: Date;
  recentSince: Date;
  reviews: { recent: RateSample; baseline: RateSample };
  guards: { recent: RateSample; baseline: RateSample };
}

export const COMMENT_CATEGORIES = ['spam-scam', 'abusive', 'normal'] as const;
export const COMMENT_SENTIMENTS = ['negative', 'neutral', 'positive'] as const;
export const MODERATION_ACTIONS = ['none', 'pending-hide', 'hidden', 'hide-failed'] as const;
export type CommentCategory = (typeof COMMENT_CATEGORIES)[number];
export type CommentSentiment = (typeof COMMENT_SENTIMENTS)[number];
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export interface ModerationSummary {
  pageId: PageId;
  postsChecked: number;
  commentsClassified: number;
  hidden: number;
  hideFailed: number;
  skipped: number;
}

export interface PageWatchReport {
  pageId: PageId;
  checks: BreakerCheck[];
  newlyPaused: boolean;
  alreadyPaused: boolean;
  moderation: ModerationSummary | null;
  error?: string;
}

export interface WatchdogReport {
  runId: RunId;
  startedAt: Date;
  dryRun: boolean;
  pages: PageWatchReport[];
  global: { checks: BreakerCheck[]; pausedPages: PageId[] };
}

export const GLOBAL_REASON_PREFIX = 'global:';
export const WATCHDOG_EVENTS = {
  trip: 'watchdog.trip',
  run: 'watchdog.run',
  commentHidden: 'watchdog.comment-hidden',
  globalResume: 'watchdog.global-resume',
  pagePaused: 'page.paused',
  pageResumed: 'page.resumed',
} as const;
