// The weekly analyst: one LLM call per due page turns its aggregates into a new playbook version.
import type { AppConfig } from '../core/config/app-schema.js';
import type { LoadedConfig } from '../core/config/loader.js';
import type { PageId, RunId } from '../core/ids.js';
import { type Logger, withContext } from '../core/logger.js';
import type { Db } from '../db/connection.js';
import { appendEvent } from '../db/repositories/events.js';
import { insertPlaybookVersion, latestPlaybook } from '../db/repositories/playbooks.js';
import { LlmApiError, LlmError } from '../llm/errors.js';
import type { LlmGateway, StructuredResult } from '../llm/types.js';
import { profilePlaybook } from '../pipeline/playbook.js';
import { localDate } from '../pipeline/slots.js';
import { HOOK_STYLES, IMAGE_TEMPLATES, POST_FORMATS } from '../pipeline/types.js';
import { aggregatePage } from './aggregate.js';
import { ANALYST_PROMPT_VERSION, analystPrefix, analystUserMessage } from './analyst-prompt.js';
import { type PlaybookDocument, PlaybookDocumentSchema } from './playbook-schema.js';
import { ANALYTICS_EVENTS } from './types.js';

export interface AnalystDeps {
  db: Db;
  app: AppConfig;
  profiles: LoadedConfig['pages'];
  llm: LlmGateway;
  runId: RunId;
  logger?: Logger;
}

export type AnalystOutcome =
  | { status: 'created'; version: number }
  | { status: 'not-due'; latestVersion: number }
  | { status: 'not-enough-data'; posts: number }
  | { status: 'disabled' }
  | {
      status: 'failed';
      reason: 'refusal' | 'max_tokens' | 'parse_error' | 'api_error';
      retryable: boolean;
      message: string;
    };

const STAGE = 'analytics.analyst';
const DAY_MS = 24 * 3_600_000;

/**
 * Calendar days in the app's time zone, so that a daily run that starts a little earlier in the day
 * than the one a week before is still due.
 */
function ageInDays(since: Date, now: Date, timezone: string): number {
  return (Date.parse(localDate(now, timezone)) - Date.parse(localDate(since, timezone))) / DAY_MS;
}

/** The picker treats an empty profile list as "every value", so that is what the profile allows. */
const orAll = <T>(list: T[], all: readonly T[]): readonly T[] => (list.length > 0 ? list : all);

/**
 * Stores the page's next playbook version when one is due (`force` skips that check) and enough
 * posts have numbers. A failed model call is returned, not thrown, and stores nothing.
 */
export async function runAnalyst(
  deps: AnalystDeps,
  pageId: PageId,
  opts: { now: Date; force?: boolean },
): Promise<AnalystOutcome> {
  const { db, app, runId } = deps;
  const { enabled, intervalDays, minPosts, maxExperiments } = app.analytics.analyst;
  if (!enabled) return { status: 'disabled' };

  const profile = deps.profiles.get(pageId);
  if (profile === undefined) throw new Error(`unknown page ${pageId}`);

  const latest = await latestPlaybook(db, pageId);
  if (latest && !opts.force && ageInDays(latest.createdAt, opts.now, app.timezone) < intervalDays) {
    return { status: 'not-due', latestVersion: latest.version };
  }

  const aggregates = await aggregatePage(db, app, profile, opts.now);
  const posts = aggregates.posts.withMetrics;
  if (posts < minPosts) return { status: 'not-enough-data', posts };

  const base = profilePlaybook(profile);
  const current = PlaybookDocumentSchema.safeParse(latest?.content);
  const log = deps.logger && withContext(deps.logger, { pageId, runId, stage: STAGE });

  let result: StructuredResult<PlaybookDocument>;
  try {
    result = await deps.llm.generate({
      role: 'analyst',
      schemaName: 'page_playbook',
      schema: PlaybookDocumentSchema,
      cachedPrefix: analystPrefix(),
      messages: [
        {
          role: 'user',
          content: analystUserMessage({
            page: { name: profile.name, niche: profile.niche },
            aggregates,
            allowed: {
              formats: orAll(base.formats, POST_FORMATS),
              hookStyles: orAll(base.hookStyles, HOOK_STYLES),
              imageTemplates: orAll(base.imageTemplates, IMAGE_TEMPLATES),
            },
            current: current.success ? current.data : null,
            maxExperiments,
          }),
        },
      ],
      context: { pageId, runId, stage: STAGE },
    });
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    const retryable = error instanceof LlmApiError && error.retryable;
    log?.warn({ reason: error.kind, retryable }, 'analyst call failed');
    return { status: 'failed', reason: error.kind, retryable, message: error.message };
  }

  const { version } = await insertPlaybookVersion(db, pageId, {
    content: result.value,
    model: result.model,
    promptVersion: ANALYST_PROMPT_VERSION,
    runId,
    basedOn: {
      posts,
      window: aggregates.window,
      since: aggregates.since.toISOString(),
      until: aggregates.until.toISOString(),
      objective: aggregates.objective,
    },
  });
  await appendEvent(db, {
    pageId,
    runId,
    type: ANALYTICS_EVENTS.playbook,
    stage: STAGE,
    payload: { version, posts, experiments: result.value.experiments.map(({ name }) => name) },
  });
  return { status: 'created', version };
}
