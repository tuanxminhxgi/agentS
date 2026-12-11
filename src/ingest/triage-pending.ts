// Triage of the articles a page has stored but not yet scored, one `generate` call each.
import type { PageId, RunId } from '../core/ids.js';
import type { Logger } from '../core/logger.js';
import type { PageProfile } from '../core/config/page-schema.js';
import type { Db } from '../db/connection.js';
import { listPendingTriage, markTriageFailed, saveTriage } from '../db/repositories/articles.js';
import type { LlmGateway } from '../llm/types.js';
import { triageArticle } from './triage.js';

/** Retryable gateway errors in a row after which the rest is left for the next run. */
const MAX_RETRYABLE_IN_A_ROW = 3;
const MAX_REASON_CHARS = 300;

export interface TriageCounts {
  triaged: number;
  failed: number;
  deferred: number;
}

/**
 * A retryable `api_error` leaves the article `pending` (counted `deferred`); every other failure
 * marks it `failed`. Articles beyond `maxPerRun` stay pending and are not counted.
 */
export async function triagePending(
  deps: { db: Db; llm: LlmGateway; runId: RunId; logger?: Logger },
  profile: PageProfile & { key: PageId },
  opts: { maxPerRun: number; maxBodyChars: number },
): Promise<TriageCounts> {
  const { db, logger } = deps;
  const pageId = profile.key;
  const pending = await listPendingTriage(db, pageId, opts.maxPerRun);
  const counts: TriageCounts = { triaged: 0, failed: 0, deferred: 0 };
  let retryableInARow = 0;

  for (const [index, article] of pending.entries()) {
    const outcome = await triageArticle(deps, profile, article, {
      maxBodyChars: opts.maxBodyChars,
    });

    if (outcome.ok) {
      await saveTriage(db, pageId, article.id, outcome.triage);
      counts.triaged += 1;
      retryableInARow = 0;
      continue;
    }

    if (outcome.reason === 'api_error' && outcome.retryable) {
      counts.deferred += 1;
      retryableInARow += 1;
      logger?.warn({ articleId: article.id, message: outcome.message }, 'triage deferred');
      if (retryableInARow >= MAX_RETRYABLE_IN_A_ROW) {
        counts.deferred += pending.length - index - 1;
        logger?.warn(
          { left: pending.length - index - 1 },
          'triage stopped after repeated api errors',
        );
        break;
      }
      continue;
    }

    retryableInARow = 0;
    counts.failed += 1;
    logger?.warn({ articleId: article.id, reason: outcome.reason }, 'triage failed');
    await markTriageFailed(
      db,
      pageId,
      article.id,
      `${outcome.reason}: ${outcome.message}`.slice(0, MAX_REASON_CHARS),
    );
  }

  return counts;
}
