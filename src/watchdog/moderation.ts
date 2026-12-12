// Comment moderation for one page. All it can do on Facebook is read comments and hide one: it is
// handed those two calls and nothing else. Events and logs carry ids and counts, never comment text.
import type { WatchdogConfig } from '../core/config/app-schema.js';
import type { PageId, RunId } from '../core/ids.js';
import { withContext, type Logger } from '../core/logger.js';
import type { Db } from '../db/connection.js';
import {
  classifiedCommentIds,
  insertClassifications,
  listPendingHides,
  recordHideResult,
  type CommentModerationRow,
} from '../db/repositories/comment-moderation.js';
import { appendEvent } from '../db/repositories/events.js';
import { selectForPage } from '../db/repositories/scope.js';
import { LlmError } from '../llm/errors.js';
import type { LlmGateway, StructuredResult } from '../llm/types.js';
import type { MetaModerator, PostComment } from '../meta/comments.js';
import {
  buildModerationRequest,
  mapClassifications,
  MODERATION_PROMPT_VERSION,
  type Classification,
} from './moderation-prompt.js';
import { WATCHDOG_EVENTS, type ModerationSummary } from './types.js';

export interface ModerationDeps {
  db: Db;
  llm: LlmGateway;
  listComments: (
    fbPostId: string,
    opts: { since?: Date; limit?: number },
  ) => Promise<PostComment[]>;
  moderator: Pick<MetaModerator, 'hideComment'>;
  cfg: WatchdogConfig;
  runId: RunId;
  now: () => Date;
  logger?: Logger;
}

interface ModeratedPage {
  pageId: PageId;
  fbPageId: string;
  name: string;
  niche: string;
}

interface Candidate {
  id: string;
  message: string;
  createdAt: Date;
  postId: string;
  fbPostId: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STAGE = 'watchdog.moderation';
// Every comment since the lookback start is read: `maxCommentsPerPage` caps what is classified, and
// as a read limit it would hide older comments behind newer ones that are already done.
const NO_READ_LIMIT = Number.MAX_SAFE_INTEGER;
// Postgres takes a limited number of query parameters, so a long id list is looked up in parts.
const ID_LOOKUP_SIZE = 10_000;

/**
 * Classifies the new comments on the page's recent posts, stores each with its text and hides the
 * spam and scams. A comment is stored before it is hidden, so an interrupted or failed hide is
 * retried by a later run. With `dryRun` comments are classified, but nothing is stored or hidden.
 */
export async function moderatePage(
  deps: ModerationDeps,
  page: ModeratedPage,
  opts: { dryRun?: boolean } = {},
): Promise<ModerationSummary> {
  const summary: ModerationSummary = {
    pageId: page.pageId,
    postsChecked: 0,
    commentsClassified: 0,
    hidden: 0,
    hideFailed: 0,
    skipped: 0,
  };
  const { enabled, batchSize, maxHideAttempts } = deps.cfg.moderation;
  if (!enabled) return summary;

  const log =
    deps.logger && withContext(deps.logger, { pageId: page.pageId, runId: deps.runId, stage: STAGE });
  const dryRun = opts.dryRun ?? false;

  // Hides left over from earlier runs, once per run.
  if (!dryRun) {
    const pending = await listPendingHides(deps.db, page.pageId, maxHideAttempts);
    await hideAll(deps, page, pending, summary, log);
  }

  const candidates = await newComments(deps, page, summary, log);
  for (let start = 0; start < candidates.length; start += batchSize) {
    await moderateBatch(deps, page, candidates.slice(start, start + batchSize), dryRun, summary, log);
  }
  return summary;
}

/** This page's posts that went live within the lookback, newest first. */
function recentPosts(db: Db, pageId: PageId, since: Date, until: Date) {
  return selectForPage(db, 'posts', pageId)
    .select(['id', 'fb_post_id'])
    .where('fb_post_id', 'is not', null)
    .where('status', 'in', ['scheduled', 'published'])
    .where('scheduled_at', '>=', since)
    .where('scheduled_at', '<=', until)
    .orderBy('scheduled_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
}

/**
 * The comments to classify in this run. One unreadable post (deleted on Facebook, say) does not stop
 * the others; if no post can be read, the last error is thrown.
 */
async function newComments(
  deps: ModerationDeps,
  page: ModeratedPage,
  summary: ModerationSummary,
  log: Logger | undefined,
): Promise<Candidate[]> {
  const { lookbackDays, maxCommentsPerPage } = deps.cfg.moderation;
  const until = deps.now();
  const since = new Date(until.getTime() - lookbackDays * DAY_MS);
  const found = new Map<string, Candidate>();
  let failure: { error: unknown } | undefined;

  for (const post of await recentPosts(deps.db, page.pageId, since, until)) {
    if (found.size >= maxCommentsPerPage) break;
    const fbPostId = post.fb_post_id!; // the query leaves out posts without one

    let comments: PostComment[];
    try {
      comments = await deps.listComments(fbPostId, { since, limit: NO_READ_LIMIT });
    } catch (error) {
      failure = { error };
      log?.warn({ fbPostId, errorName: nameOf(error) }, 'could not read the comments of a post');
      continue;
    }
    summary.postsChecked += 1;

    const open: PostComment[] = [];
    for (const comment of comments) {
      // NUL cannot be stored in a text column; an empty comment (sticker, photo) has no label.
      const message = comment.message.replaceAll('\u0000', '');
      if (comment.isHidden || comment.author?.id === page.fbPageId || message.trim() === '') {
        summary.skipped += 1;
      } else {
        open.push({ ...comment, message });
      }
    }

    for (let start = 0; start < open.length; start += ID_LOOKUP_SIZE) {
      const part = open.slice(start, start + ID_LOOKUP_SIZE);
      const known = await classifiedCommentIds(
        deps.db,
        page.pageId,
        part.map((comment) => comment.id),
      );
      for (const { id, message, createdAt } of part) {
        if (found.size >= maxCommentsPerPage) break;
        if (!known.has(id)) found.set(id, { id, message, createdAt, postId: post.id, fbPostId });
      }
    }
  }

  if (failure && summary.postsChecked === 0) throw failure.error;
  return [...found.values()];
}

/**
 * One LLM call. A refused, cut-off or unreadable reply leaves the batch unclassified, to be tried
 * again by a later run; a failed API call is thrown.
 */
async function moderateBatch(
  deps: ModerationDeps,
  page: ModeratedPage,
  batch: Candidate[],
  dryRun: boolean,
  summary: ModerationSummary,
  log: Logger | undefined,
): Promise<void> {
  const { request, refs } = buildModerationRequest(page, batch, {
    pageId: page.pageId,
    runId: deps.runId,
    stage: STAGE,
  });

  let result: StructuredResult<Classification>;
  try {
    result = await deps.llm.generate(request);
  } catch (error) {
    if (!(error instanceof LlmError) || error.kind === 'api_error') throw error;
    log?.warn({ kind: error.kind, comments: batch.length }, 'comment batch left unclassified');
    return;
  }

  const labels = mapClassifications(result.value, refs);
  summary.commentsClassified += labels.size;
  if (dryRun) return;

  const rows = batch.flatMap((comment) => {
    const label = labels.get(comment.id);
    if (!label) return [];
    const action: CommentModerationRow['action'] =
      label.category === 'spam-scam' ? 'pending-hide' : 'none';
    return [
      {
        postId: comment.postId,
        fbPostId: comment.fbPostId,
        fbCommentId: comment.id,
        message: comment.message,
        category: label.category,
        sentiment: label.sentiment,
        action,
        model: result.model,
        promptVersion: MODERATION_PROMPT_VERSION,
        commentCreatedAt: comment.createdAt,
      },
    ];
  });
  await insertClassifications(deps.db, page.pageId, rows);

  const stored = new Set(rows.map((row) => row.fbCommentId));
  const pending = await listPendingHides(deps.db, page.pageId, deps.cfg.moderation.maxHideAttempts);
  await hideAll(
    deps,
    page,
    pending.filter((row) => stored.has(row.fbCommentId)),
    summary,
    log,
  );
}

async function hideAll(
  deps: ModerationDeps,
  page: ModeratedPage,
  rows: CommentModerationRow[],
  summary: ModerationSummary,
  log: Logger | undefined,
): Promise<void> {
  for (const row of rows) {
    try {
      await deps.moderator.hideComment(page.fbPageId, row.fbCommentId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await recordHideResult(deps.db, page.pageId, row.id, 'hide-failed', message);
      summary.hideFailed += 1;
      log?.warn(
        { fbCommentId: row.fbCommentId, errorName: nameOf(error) },
        'could not hide a comment',
      );
      continue;
    }
    await recordHideResult(deps.db, page.pageId, row.id, 'hidden');
    await appendEvent(deps.db, {
      pageId: page.pageId,
      runId: deps.runId,
      type: WATCHDOG_EVENTS.commentHidden,
      stage: STAGE,
      payload: { commentId: row.fbCommentId, postId: row.postId, category: row.category },
    });
    summary.hidden += 1;
  }
}

/** The error's class only: its message may quote what was sent. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
