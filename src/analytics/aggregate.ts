// Per page: how posts did by attribute and by experiment arm, with the number of posts behind each
// figure. Means and medians only, no significance test. Read only.
import type { AnalyticsConfig, AppConfig } from '../core/config/app-schema.js';
import type { PageProfile } from '../core/config/page-schema.js';
import type { PageId } from '../core/ids.js';
import type { Db } from '../db/connection.js';
import { listPageSnapshots } from '../db/repositories/page-snapshots.js';
import { latestPlaybook } from '../db/repositories/playbooks.js';
import { listPostFacts } from '../db/repositories/post-metrics.js';
import { localDate } from '../pipeline/slots.js';
import { HOOK_STYLES, IMAGE_TEMPLATES, POST_FORMATS } from '../pipeline/types.js';
import { lengthBucket, objectiveFor, parsePostAttributes } from './attributes.js';
import { experimentAttribute, playbookFromDocument } from './playbook-provider.js';
import {
  ATTRIBUTE_KEYS,
  WINDOW_HOURS,
  type ArmStat,
  type AttributeKey,
  type AttributeStat,
  type ExperimentAttribute,
  type ExperimentComparison,
  type PageAggregates,
  type PostFact,
} from './types.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type Metrics = NonNullable<PostFact['metrics']>;

interface StatOptions {
  objectiveUsed: 'reach' | 'engagement-rate';
  metrics: AnalyticsConfig['metrics'];
  minSamples: number;
}

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Keeps the numbers and the objects of numbers; anything else in the stored JSON is dropped. */
function toMetrics(stored: Record<string, unknown>): Metrics {
  const metrics: Metrics = {};
  for (const [name, value] of Object.entries(stored)) {
    if (isNumber(value)) metrics[name] = value;
    else if (typeof value === 'object' && value !== null && Object.values(value).every(isNumber)) {
      metrics[name] = value as Record<string, number>;
    }
  }
  return metrics;
}

export function toPostFact(row: Awaited<ReturnType<typeof listPostFacts>>[number]): PostFact {
  return {
    postId: row.postId,
    scheduledAt: row.scheduledAt,
    status: row.status,
    attributes: parsePostAttributes(row.attributes),
    captionChars: row.captionChars,
    metrics: row.metrics === null ? null : toMetrics(row.metrics),
  };
}

/**
 * One post's numbers. Engagements add up the engagement metrics the post has, the parts of an object
 * value included. There is no rate without engagements and a reach above zero.
 */
export function postValues(
  fact: PostFact,
  metrics: AnalyticsConfig['metrics'],
): { reach: number | null; engagements: number | null; engagementRate: number | null } {
  const reachValue = fact.metrics?.[metrics.reach];
  const reach = typeof reachValue === 'number' ? reachValue : null;

  let engagements: number | null = null;
  for (const name of metrics.engagement) {
    const value = fact.metrics?.[name];
    if (value === undefined) continue;
    const parts = typeof value === 'number' ? [value] : Object.values(value);
    engagements = parts.reduce((sum, part) => sum + part, engagements ?? 0);
  }

  const engagementRate =
    reach !== null && reach > 0 && engagements !== null ? engagements / reach : null;
  return { reach, engagements, engagementRate };
}

/** Drops floating-point noise, so that equal results tie whatever order they were summed in. */
const tidy = (value: number) => Number(value.toPrecision(12));

const present = (values: (number | null)[]) => values.filter((value) => value !== null);

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return tidy(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function median(values: number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return mean(sorted.slice(sorted.length % 2 === 0 ? Math.max(middle - 1, 0) : middle, middle + 1));
}

/** `n` and the two figures on the objective cover the posts that have an objective value. */
function summarise(posts: PostFact[], opts: StatOptions) {
  const values = posts.map((post) => postValues(post, opts.metrics));
  const objective = present(
    values.map((value) =>
      opts.objectiveUsed === 'reach' ? value.reach : value.engagementRate,
    ),
  );
  return {
    n: objective.length,
    meanObjective: mean(objective),
    medianObjective: median(objective),
    meanReach: mean(present(values.map((value) => value.reach))),
    meanEngagementRate: mean(present(values.map((value) => value.engagementRate))),
  };
}

function attributeValue(fact: PostFact, key: AttributeKey): string | null {
  if (fact.attributes === null) return null;
  return key === 'lengthBucket' ? lengthBucket(fact.captionChars) : fact.attributes[key];
}

/** In `ATTRIBUTE_KEYS` order, then best mean first (no mean last), then by value. */
export function aggregateFacts(facts: PostFact[], opts: StatOptions): AttributeStat[] {
  const measured = facts.filter((fact) => fact.metrics !== null);
  return ATTRIBUTE_KEYS.flatMap((key) => {
    const groups = new Map<string, PostFact[]>();
    for (const fact of measured) {
      const value = attributeValue(fact, key);
      if (value === null) continue;
      const group = groups.get(value);
      if (group) group.push(fact);
      else groups.set(value, [fact]);
    }
    return [...groups]
      .map(([value, posts]) => {
        const stat = summarise(posts, opts);
        return { key, value, ...stat, enough: stat.n >= opts.minSamples };
      })
      .sort(
        (a, b) =>
          (b.meanObjective ?? -Infinity) - (a.meanObjective ?? -Infinity) ||
          (a.value < b.value ? -1 : 1),
      );
  });
}

const ATTRIBUTE_VALUES: readonly (readonly [ExperimentAttribute, readonly string[]])[] = [
  ['hookStyle', HOOK_STYLES],
  ['format', POST_FORMATS],
  ['imageTemplate', IMAGE_TEMPLATES],
];

/**
 * The attribute whose values include every arm. `quote` is both a hook style and a format, so the
 * one the posts actually carry wins.
 */
function inferAttribute(arms: string[], posts: PostFact[]): ExperimentAttribute | undefined {
  const candidates = ATTRIBUTE_VALUES.filter(([, values]) =>
    arms.every((arm) => values.includes(arm)),
  ).map(([attribute]) => attribute);
  return (
    candidates.find((attribute) =>
      posts.every((post) => post.attributes?.[attribute] === post.attributes?.experimentArm),
    ) ?? candidates[0]
  );
}

/**
 * The given experiments in their order, then those that only the posts still name, by name. A given
 * experiment is compared on its own arms. The first arm is the baseline of `liftVsFirst`.
 */
export function compareExperiments(
  facts: PostFact[],
  experiments: { name: string; arms: string[]; attribute?: ExperimentAttribute }[],
  opts: StatOptions,
): ExperimentComparison[] {
  const byName = new Map<string, PostFact[]>();
  for (const fact of facts) {
    const name = fact.attributes?.experiment;
    if (fact.metrics === null || !name || !fact.attributes?.experimentArm) continue;
    byName.set(name, [...(byName.get(name) ?? []), fact]);
  }

  const given = new Set(experiments.map((experiment) => experiment.name));
  const retired = [...byName]
    .filter(([name]) => !given.has(name))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, posts]) => ({
      name,
      arms: [...new Set(posts.map((post) => post.attributes?.experimentArm ?? ''))].sort(),
      attribute: undefined,
    }));

  return [...experiments, ...retired].flatMap(({ name, arms, attribute: known }) => {
    const posts = byName.get(name) ?? [];
    const attribute = known ?? inferAttribute(arms, posts);
    if (attribute === undefined) return [];

    const stats = arms.map((arm) => ({
      arm,
      ...summarise(
        posts.filter((post) => post.attributes?.experimentArm === arm),
        opts,
      ),
    }));
    const first = stats[0]?.meanObjective ?? null;
    const compared: ArmStat[] = stats.map(({ arm, n, meanObjective, medianObjective }) => ({
      arm,
      n,
      meanObjective,
      medianObjective,
      liftVsFirst:
        meanObjective !== null && first !== null && first > 0
          ? tidy(meanObjective / first - 1)
          : null,
    }));

    const enough = compared.length >= 2 && compared.every((arm) => arm.n >= opts.minSamples);
    const best = Math.max(...compared.map((arm) => arm.meanObjective ?? -Infinity));
    const winners = compared.filter((arm) => arm.meanObjective === best);
    const leader = enough && winners.length === 1 ? (winners[0]?.arm ?? null) : null;

    return [{ name, attribute, arms: compared, enough, leader }];
  });
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

/** The newest follower count, and how it differs from the count exactly 7 and 28 days before. */
async function followerFigures(
  db: Db,
  app: AppConfig,
  pageId: PageId,
  now: Date,
): Promise<PageAggregates['followers']> {
  const today = localDate(now, app.timezone);
  const snapshots = await listPageSnapshots(db, pageId, {
    since: addDays(today, -(28 + app.analytics.aggregate.lookbackDays)),
    until: today,
  });
  const counts = new Map<string, number>();
  for (const { date, metrics } of snapshots) {
    const count = metrics[app.analytics.metrics.followers];
    if (isNumber(count)) counts.set(date, count);
  }

  // Oldest day first, so the last one is the newest.
  const [date, latest] = [...counts].at(-1) ?? [];
  const change = (days: number) => {
    if (date === undefined || latest === undefined) return null;
    const earlier = counts.get(addDays(date, -days));
    return earlier === undefined ? null : latest - earlier;
  };
  return { latest: latest ?? null, change7d: change(7), change28d: change(28) };
}

/**
 * The posts of the last `lookbackDays` that are old enough for the aggregation window to be due, so
 * that newer posts do not pull the figures down.
 */
export async function aggregatePage(
  db: Db,
  app: AppConfig,
  profile: PageProfile & { key: PageId },
  now: Date,
): Promise<PageAggregates> {
  const { window, lookbackDays, minSamples } = app.analytics.aggregate;
  const since = new Date(now.getTime() - lookbackDays * DAY_MS);
  const until = new Date(now.getTime() - WINDOW_HOURS[window] * HOUR_MS);
  const rows = await listPostFacts(db, profile.key, { window, since, until });
  const facts = rows.map(toPostFact);

  const stored = await latestPlaybook(db, profile.key);
  const playbook =
    stored &&
    playbookFromDocument(profile, stored, {
      maxExperiments: app.analytics.analyst.maxExperiments,
    });
  const experiments = (playbook?.experiments ?? []).map(({ name, arms }) => {
    const attribute = playbook && experimentAttribute(playbook, name);
    return { name, arms, ...(attribute && { attribute }) };
  });

  const objective = objectiveFor(app, profile);
  // Follower growth is a figure of the page, not of a post: posts are then compared on reach.
  const objectiveUsed = objective === 'engagement-rate' ? 'engagement-rate' : 'reach';
  const opts: StatOptions = { objectiveUsed, metrics: app.analytics.metrics, minSamples };

  return {
    pageId: profile.key,
    objective,
    objectiveUsed,
    window,
    since,
    until,
    posts: {
      total: facts.length,
      withMetrics: facts.filter((fact) => fact.metrics !== null).length,
      deleted: facts.filter((fact) => fact.status === 'deleted').length,
    },
    followers: await followerFigures(db, app, profile.key, now),
    attributes: aggregateFacts(facts, opts),
    experiments: compareExperiments(facts, experiments, opts),
    playbookVersion: stored?.version ?? null,
  };
}
