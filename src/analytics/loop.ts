// The daily runner's analytics stage: collect every page's due numbers, then run the analyst where
// a new playbook is due.
import type { PageId } from '../core/ids.js';
import { type Logger, withContext } from '../core/logger.js';
import type { LlmGateway } from '../llm/types.js';
import type { AnalyticsCollectContext, AnalyticsCollector } from '../runner/types.js';
import { type AnalystOutcome, runAnalyst } from './analyst.js';
import { type AnalyticsReader, collectPages, describeError } from './collect.js';

const noCall = () => Promise.reject(new Error('a dry run makes no Meta call'));
/** A dry run only counts what is due, so it needs no Meta token. */
const DRY_RUN_READER: AnalyticsReader = {
  getPostStatus: noCall,
  getPostInsights: noCall,
  getPageInsights: noCall,
};

/** Runs the analyst page by page; a page that fails stops no other. */
async function writePlaybooks(
  ctx: AnalyticsCollectContext,
  llm: LlmGateway,
  pageIds: PageId[],
  logger: Logger | undefined,
): Promise<{ note: string; failed: PageId[] }> {
  const counts: Record<AnalystOutcome['status'], number> = {
    created: 0,
    'not-due': 0,
    'not-enough-data': 0,
    disabled: 0,
    failed: 0,
  };
  const failed: PageId[] = [];
  const { db, app, profiles, runId, now } = ctx;

  for (const pageId of pageIds) {
    try {
      const deps = { db, app, profiles, llm, runId, ...(logger && { logger }) };
      const { status } = await runAnalyst(deps, pageId, { now });
      counts[status] += 1;
      if (status === 'failed') failed.push(pageId);
    } catch (error) {
      failed.push(pageId);
      if (logger) {
        withContext(logger, { pageId, runId, stage: 'analytics.analyst' }).error(
          { error: describeError(error) },
          'analyst failed',
        );
      }
    }
  }

  const parts = [`playbooks: ${counts.created} new`, `${counts['not-due']} not due`];
  if (counts['not-enough-data'] > 0) parts.push(`${counts['not-enough-data']} not enough data`);
  return { note: parts.join(', '), failed };
}

/**
 * `reader()` returning null (no Meta token) skips the collection, and `llm()` returning null the
 * analyst. A dry run counts what is due and does nothing else.
 */
export function createAnalyticsCollector(deps: {
  reader: () => AnalyticsReader | null;
  llm: () => LlmGateway | null;
  logger?: Logger;
}): AnalyticsCollector {
  return {
    async collect(ctx) {
      const { db, app, profiles, pageKeys, runId, now, dryRun } = ctx;
      const logger = deps.logger ?? ctx.logger;
      const pageIds = [...(pageKeys ?? profiles.keys())].sort();
      const totals = { collected: 0, overdue: 0, skipped: 0 };
      const notes: string[] = [];
      const failed = new Set<PageId>();

      const reader = dryRun ? DRY_RUN_READER : deps.reader();
      if (reader === null) {
        notes.push('meta: skipped');
      } else {
        const result = await collectPages(
          { db, app, profiles, reader, runId, ...(logger && { logger }) },
          { now, dryRun, pageKeys: pageIds },
        );
        let deleted = 0;
        let errors = 0;
        for (const page of result.pages) {
          totals.collected += page.collected;
          totals.overdue += page.overdue;
          totals.skipped += page.skipped;
          deleted += page.deleted;
          errors += page.errors;
        }
        notes.push(`pages ${result.pages.length}`, `deleted ${deleted}`, `errors ${errors}`);
        for (const { pageId } of result.failed) failed.add(pageId);
      }

      if (!dryRun) {
        if (!app.analytics.analyst.enabled) {
          notes.push('analyst: disabled');
        } else {
          const llm = deps.llm();
          if (llm === null) {
            notes.push('analyst: no llm');
          } else {
            const playbooks = await writePlaybooks(ctx, llm, pageIds, logger);
            notes.push(playbooks.note);
            for (const pageId of playbooks.failed) failed.add(pageId);
          }
        }
      }

      if (failed.size > 0) notes.push(`failed: ${[...failed].sort().join(', ')}`);
      return { ...totals, note: notes.join(', ') };
    },
  };
}
