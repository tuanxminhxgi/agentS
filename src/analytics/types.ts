import type { PageId } from '../core/ids.js';
import type { Timeliness } from '../ingest/types.js';
import type { HookStyle, ImageTemplateId, PostFormat } from '../pipeline/types.js';

export const METRIC_WINDOWS = ['24h', '7d'] as const;
export type MetricWindow = (typeof METRIC_WINDOWS)[number];
export const WINDOW_HOURS: Readonly<Record<MetricWindow, number>> = { '24h': 24, '7d': 168 };

export const OBJECTIVES = ['reach', 'engagement-rate', 'follower-growth'] as const;
export type Objective = (typeof OBJECTIVES)[number];

/** Local hours: 0-5, 6-10, 11-13, 14-17, 18-21, 22-23. */
export const HOUR_BUCKETS = ['night', 'morning', 'midday', 'afternoon', 'evening', 'late'] as const;
export type HourBucket = (typeof HOUR_BUCKETS)[number];

/** Caption characters: < 500, 500-999, >= 1000. */
export const LENGTH_BUCKETS = ['short', 'medium', 'long'] as const;
export type LengthBucket = (typeof LENGTH_BUCKETS)[number];

export const ATTRIBUTE_KEYS = [
  'format',
  'hookStyle',
  'hourBucket',
  'lengthBucket',
  'imageTemplate',
  'timeliness',
  'experimentArm',
] as const;
export type AttributeKey = (typeof ATTRIBUTE_KEYS)[number];

export const EXPERIMENT_ATTRIBUTES = ['format', 'hookStyle', 'imageTemplate'] as const;
export type ExperimentAttribute = (typeof EXPERIMENT_ATTRIBUTES)[number];

/** Stored in briefs.attributes at planning time. lengthBucket is derived from the accepted caption. */
export interface PostAttributes {
  v: 1;
  format: PostFormat;
  hookStyle: HookStyle;
  hourBucket: HourBucket;
  imageTemplate: ImageTemplateId;
  timeliness: Timeliness;
  experiment: string | null;
  experimentArm: string | null;
  playbookVersion: number | null;
}

/** One published post with what aggregation needs. */
export interface PostFact {
  postId: string;
  scheduledAt: Date;
  status: string;
  attributes: PostAttributes | null;
  captionChars: number | null;
  metrics: Record<string, number | Record<string, number>> | null;
}

export interface AttributeStat {
  key: AttributeKey;
  value: string;
  n: number;
  meanObjective: number | null;
  medianObjective: number | null;
  meanReach: number | null;
  meanEngagementRate: number | null;
  enough: boolean;
}

export interface ArmStat {
  arm: string;
  n: number;
  meanObjective: number | null;
  medianObjective: number | null;
  liftVsFirst: number | null;
}

export interface ExperimentComparison {
  name: string;
  attribute: ExperimentAttribute;
  arms: ArmStat[];
  enough: boolean;
  leader: string | null;
}

export interface PageAggregates {
  pageId: PageId;
  objective: Objective;
  objectiveUsed: 'reach' | 'engagement-rate';
  window: MetricWindow;
  since: Date;
  until: Date;
  posts: { total: number; withMetrics: number; deleted: number };
  followers: { latest: number | null; change7d: number | null; change28d: number | null };
  attributes: AttributeStat[];
  experiments: ExperimentComparison[];
  playbookVersion: number | null;
}

export interface PageCollectReport {
  pageId: PageId;
  collected: number;
  overdue: number;
  deleted: number;
  errors: number;
  skipped: number;
  snapshots: number;
  unsupported: string[];
}

export const ANALYTICS_EVENTS = { collect: 'analytics.collect', playbook: 'analytics.playbook' } as const;
