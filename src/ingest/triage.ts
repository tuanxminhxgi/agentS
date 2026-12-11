import { z } from 'zod';

import type { PageId, RunId } from '../core/ids.js';
import { LlmError } from '../llm/errors.js';
import type { LlmGateway } from '../llm/types.js';
import { articleDataBlock, TRIAGE_PROMPT_VERSION, triagePrefix } from './triage-prompt.js';
import { SENSITIVITY_FLAGS, type ArticleTriage } from './types.js';

export const TriageReplySchema = z.object({
  relevance: z.number().int().min(0).max(10),
  timeliness: z.enum(['timely', 'evergreen']),
  sensitivity: z.array(z.enum(SENSITIVITY_FLAGS)).max(SENSITIVITY_FLAGS.length),
  summary: z.string().min(1).max(600),
  reason: z.string().min(1).max(300),
});

export type TriageOutcome =
  | { ok: true; triage: ArticleTriage }
  | {
      ok: false;
      reason: 'refusal' | 'max_tokens' | 'parse_error' | 'api_error';
      retryable: boolean;
      message: string;
    };

/** One `generate` call per article. Gateway failures become a typed outcome; anything else is rethrown. */
export async function triageArticle(
  deps: { llm: LlmGateway; runId: RunId },
  profile: { key: PageId; name: string; niche: string; bannedTopics: string[] },
  article: {
    title: string;
    url: string;
    publishedAt: Date | null;
    dateUnknown: boolean;
    body: string;
  },
  opts: { maxBodyChars: number },
): Promise<TriageOutcome> {
  try {
    const result = await deps.llm.generate({
      role: 'triage',
      context: { pageId: profile.key, runId: deps.runId, stage: 'ingest.triage' },
      cachedPrefix: triagePrefix(profile),
      messages: [{ role: 'user', content: articleDataBlock(article, opts.maxBodyChars) }],
      schemaName: 'article_triage',
      schema: TriageReplySchema,
    });
    const reply = result.value;
    return {
      ok: true,
      triage: {
        relevance: reply.relevance,
        timeliness: reply.timeliness,
        sensitivity: [...new Set(reply.sensitivity)],
        summary: reply.summary,
        reason: reply.reason,
        model: result.model,
        promptVersion: TRIAGE_PROMPT_VERSION,
      },
    };
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    return {
      ok: false,
      reason: error.kind,
      retryable: 'retryable' in error && error.retryable === true,
      message: error.message,
    };
  }
}
