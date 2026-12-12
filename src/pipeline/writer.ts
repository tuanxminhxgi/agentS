import { z } from 'zod';

import type { PageProfile, PageContentPolicy } from '../core/config/page-schema.js';
import type { PageId, RunId } from '../core/ids.js';
import type { BatchItem } from '../llm/types.js';
import type { BriefContent, WriterOutput } from './types.js';
import { writerPrefix, writerUserMessage, type WriterRewriteInput } from './writer-prompt.js';

const CUSTOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_HASHTAGS = 10;
const OVERSHOOT_CHARS = 200;
/** Page policy allows `maxChars` up to 5000. */
const ABSOLUTE_MAX_TEXT = 5000 + OVERSHOOT_CHARS;

function replySchema(maxText: number): z.ZodType<WriterOutput> {
  return z.object({
    text: z.string().trim().min(1).max(maxText),
    hashtags: z.array(z.string().trim().min(1).max(60).regex(/^\S+$/, 'a hashtag has no spaces')).max(MAX_HASHTAGS),
  });
}

/** Widest reply any page accepts; the per-page length is enforced by the item's own schema and the `length` guard. */
export const WriterReplySchema: z.ZodType<WriterOutput> = replySchema(ABSOLUTE_MAX_TEXT);

export function writerCustomId(briefId: string, version: number): string {
  const customId = `w-${briefId}-v${version}`;
  if (!CUSTOM_ID_PATTERN.test(customId)) {
    throw new TypeError(`invalid writer custom id: ${JSON.stringify(customId)}`);
  }
  return customId;
}

export function writerBatchItem(args: {
  pageId: PageId;
  runId: RunId;
  briefId: string;
  version: number;
  profile: PageProfile;
  brief: BriefContent;
  policy: PageContentPolicy;
  rewrite?: WriterRewriteInput;
}): BatchItem<WriterOutput> {
  const { policy } = args;
  const message = writerUserMessage(args.brief, {
    minChars: policy.minChars,
    maxChars: policy.maxChars,
    ...(args.rewrite ? { rewrite: args.rewrite } : {}),
  });

  return {
    customId: writerCustomId(args.briefId, args.version),
    request: {
      role: 'writer',
      context: { pageId: args.pageId, runId: args.runId, stage: 'pipeline.write' },
      cachedPrefix: writerPrefix(args.profile, policy),
      messages: [{ role: 'user', content: message }],
      schemaName: 'post_draft',
      schema: replySchema(policy.maxChars + OVERSHOOT_CHARS),
    },
  };
}
