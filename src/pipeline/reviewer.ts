import { z } from 'zod';

import type { PageContentPolicy, PageProfile } from '../core/config/page-schema.js';
import type { PageId, RunId } from '../core/ids.js';
import type { BatchItem } from '../llm/types.js';
import { REVIEWER_PROMPT_VERSION, reviewerPrefix, reviewerUserMessage } from './reviewer-prompt.js';
import {
  REVIEW_ISSUE_KINDS,
  type BriefContent,
  type ReviewIssue,
  type ReviewResult,
} from './types.js';

export const ReviewReplySchema = z.object({
  score: z.number().min(0).max(10),
  issues: z
    .array(
      z.object({
        kind: z.enum(REVIEW_ISSUE_KINDS),
        detail: z.string().min(1).max(400),
        blocking: z.boolean(),
      }),
    )
    .max(10),
});

export type ReviewReply = z.infer<typeof ReviewReplySchema>;

/** The requirement's hard constraints: a high score never overrides them. */
const ALWAYS_BLOCKING: ReadonlySet<ReviewIssue['kind']> = new Set([
  'ungrounded',
  'old-news-dating',
  'sensitivity',
]);

const CUSTOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

function isBlocking(issue: ReviewIssue): boolean {
  return issue.blocking || ALWAYS_BLOCKING.has(issue.kind);
}

export function reviewerCustomId(draftId: string): string {
  const customId = `r-${draftId}`;
  if (!CUSTOM_ID_PATTERN.test(customId)) {
    throw new TypeError(`invalid draft id for a batch custom id: ${JSON.stringify(draftId)}`);
  }
  return customId;
}

export function reviewerBatchItem(args: {
  pageId: PageId;
  runId: RunId;
  draftId: string;
  profile: PageProfile;
  policy: PageContentPolicy;
  caption: string;
  brief: BriefContent;
  sourceExcerpt: string;
}): BatchItem<ReviewReply> {
  return {
    customId: reviewerCustomId(args.draftId),
    request: {
      role: 'reviewer',
      context: { pageId: args.pageId, runId: args.runId, stage: 'pipeline.review' },
      cachedPrefix: reviewerPrefix(args.profile, args.policy),
      messages: [
        {
          role: 'user',
          content: reviewerUserMessage({
            caption: args.caption,
            brief: args.brief,
            sourceExcerpt: args.sourceExcerpt,
          }),
        },
      ],
      schemaName: 'post_review',
      schema: ReviewReplySchema,
    },
  };
}

export function toReviewResult(reply: ReviewReply, meta: { model: string }): ReviewResult {
  return {
    score: reply.score,
    issues: reply.issues.map((issue) => ({ ...issue, blocking: isBlocking(issue) })),
    model: meta.model,
    promptVersion: REVIEWER_PROMPT_VERSION,
  };
}

/** Passes when the score reaches the threshold and no issue blocks. */
export function reviewPasses(r: ReviewResult, threshold: number): boolean {
  return r.score >= threshold && !r.issues.some(isBlocking);
}
