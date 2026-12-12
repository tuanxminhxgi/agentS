// The analyst's prompt: stable instructions, and a message holding a page's aggregate numbers only.
// No caption, article or comment text ever goes into it.
import type { HookStyle, ImageTemplateId, PostFormat } from '../pipeline/types.js';
import type { PlaybookDocument } from './playbook-schema.js';
import type { PageAggregates } from './types.js';

export const ANALYST_PROMPT_VERSION = 'analyst-v1';

const PREFIX = `You are the performance analyst of a Vietnamese news fanpage. You are given the page's aggregate numbers and you write its playbook for the next week.

The input is one JSON object:
- page: name and niche.
- aggregates: how posts did by attribute value and by experiment arm. "objectiveUsed" says what meanObjective and medianObjective measure; "n" is the number of posts behind a figure.
- allowed: the formats, hook styles and image templates this page may use.
- currentPlaybook: the playbook in use now, or null.
- maxExperiments: how many experiments you may propose.

Rules:
- Write a short playbook. "summary", "doMore", "doLess" and every "hypothesis" are in Vietnamese.
- Base every point on the numbers. A value with "enough": false is a hint, not a result: do not state it as a finding.
- Propose at most maxExperiments experiments, each on one of "format", "hookStyle" or "imageTemplate", with 2 or 3 arms taken from the allowed list of that attribute. A name is 1-40 of a-z, 0-9 and "-". To keep an experiment that does not have enough posts yet, repeat its name and arms.
- "formats", "hookStyles" and "imageTemplates" hold only allowed values; null keeps the page's own list. "timelyShare" is between 0 and 1; null keeps the page's own share.
- Never mention safety topics (banned topics, sources, dates). Those are fixed rules outside the playbook.`;

/** The same for every page, so that it can be cached. */
export function analystPrefix(): string {
  return PREFIX;
}

/** Compact JSON. Every field is listed, so that a field added later does not reach the model unseen. */
export function analystUserMessage(input: {
  page: { name: string; niche: string };
  aggregates: PageAggregates;
  allowed: {
    formats: readonly PostFormat[];
    hookStyles: readonly HookStyle[];
    imageTemplates: readonly ImageTemplateId[];
  };
  current: PlaybookDocument | null;
  maxExperiments: number;
}): string {
  const { page, aggregates, allowed, current, maxExperiments } = input;
  const { posts, followers } = aggregates;

  return JSON.stringify({
    page: { name: page.name, niche: page.niche },
    aggregates: {
      objective: aggregates.objective,
      objectiveUsed: aggregates.objectiveUsed,
      window: aggregates.window,
      since: aggregates.since.toISOString(),
      until: aggregates.until.toISOString(),
      posts: { total: posts.total, withMetrics: posts.withMetrics, deleted: posts.deleted },
      followers: {
        latest: followers.latest,
        change7d: followers.change7d,
        change28d: followers.change28d,
      },
      attributes: aggregates.attributes.map((stat) => ({
        key: stat.key,
        value: stat.value,
        n: stat.n,
        meanObjective: stat.meanObjective,
        medianObjective: stat.medianObjective,
        meanReach: stat.meanReach,
        meanEngagementRate: stat.meanEngagementRate,
        enough: stat.enough,
      })),
      experiments: aggregates.experiments.map((experiment) => ({
        name: experiment.name,
        attribute: experiment.attribute,
        arms: experiment.arms.map((arm) => ({
          arm: arm.arm,
          n: arm.n,
          meanObjective: arm.meanObjective,
          medianObjective: arm.medianObjective,
          liftVsFirst: arm.liftVsFirst,
        })),
        enough: experiment.enough,
        leader: experiment.leader,
      })),
    },
    allowed: {
      formats: allowed.formats,
      hookStyles: allowed.hookStyles,
      imageTemplates: allowed.imageTemplates,
    },
    currentPlaybook: current && {
      summary: current.summary,
      doMore: current.doMore,
      doLess: current.doLess,
      timelyShare: current.timelyShare,
      formats: current.formats,
      hookStyles: current.hookStyles,
      imageTemplates: current.imageTemplates,
      experiments: current.experiments.map((experiment) => ({
        name: experiment.name,
        attribute: experiment.attribute,
        arms: experiment.arms,
        hypothesis: experiment.hypothesis,
      })),
    },
    maxExperiments,
  });
}
