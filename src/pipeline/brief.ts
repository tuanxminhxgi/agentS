import { z } from 'zod';

import type { PageId, RunId } from '../core/ids.js';
import { LlmError } from '../llm/errors.js';
import type { LlmGateway } from '../llm/types.js';
import { BRIEF_PROMPT_VERSION, briefPrefix, briefUserMessage } from './brief-prompt.js';
import type {
  BackgroundKind,
  BriefContent,
  HookStyle,
  ImageTemplateId,
  KeyFact,
  PlannableArticle,
  PostFormat,
} from './types.js';

export const BriefReplySchema = z.object({
  angle: z.string().trim().min(1).max(300),
  headline: z.string().trim().min(1).max(90),
  keyFacts: z
    .array(
      z.object({
        fact: z.string().trim().min(1).max(300),
        passage: z.string().trim().min(1).max(300),
      }),
    )
    .min(1)
    .max(6),
});

export type BriefOutcome =
  | { ok: true; brief: BriefContent }
  | {
      ok: false;
      reason: 'ungrounded' | 'refusal' | 'max_tokens' | 'parse_error' | 'api_error';
      retryable: boolean;
      message: string;
    };

/** Structurally a subset of the slot pick of the picker, plus the background. */
export interface BriefInput {
  article: PlannableArticle;
  format: PostFormat;
  hookStyle: HookStyle;
  imageTemplate: ImageTemplateId;
  background: BackgroundKind;
  experimentArm: string | null;
  mustStateDate: boolean;
  publishedYear: number;
}

/** NFC, whitespace folded to one space, curly quotes made straight. Case and the rest stay as they are. */
function normalise(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[‘’‚‛′ʼ]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when `passage` is an exact excerpt of `text`, up to Unicode form, whitespace and quote style. */
export function passageInText(passage: string, text: string): boolean {
  const needle = normalise(passage);
  if (needle === '') return false;
  return normalise(text).includes(needle);
}

function sourceNameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * One `planner` `generate` call per article. Facts whose passage is not in the article body are
 * dropped; fewer than `minFacts` left is `ungrounded`. Gateway failures become a typed outcome,
 * anything else is rethrown.
 */
export async function buildBrief(
  deps: { llm: LlmGateway; runId: RunId },
  profile: {
    key: PageId;
    name: string;
    niche: string;
    persona: string;
    voiceRules: string[];
    bannedTopics: string[];
  },
  pick: BriefInput,
  opts: { maxBodyChars: number; minFacts: number },
): Promise<BriefOutcome> {
  let result;
  try {
    result = await deps.llm.generate({
      role: 'planner',
      context: { pageId: profile.key, runId: deps.runId, stage: 'pipeline.brief' },
      cachedPrefix: briefPrefix(profile),
      messages: [{ role: 'user', content: briefUserMessage(pick, opts.maxBodyChars) }],
      schemaName: 'post_brief',
      schema: BriefReplySchema,
    });
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    return {
      ok: false,
      reason: error.kind,
      retryable: 'retryable' in error && error.retryable === true,
      message: error.message,
    };
  }

  const { article } = pick;
  const reply = result.value;
  const keyFacts: KeyFact[] = reply.keyFacts.filter((fact) => passageInText(fact.passage, article.body));
  if (keyFacts.length < opts.minFacts) {
    return {
      ok: false,
      reason: 'ungrounded',
      retryable: false,
      message: `${keyFacts.length} of ${reply.keyFacts.length} key facts have a passage found in the article; at least ${opts.minFacts} needed`,
    };
  }

  return {
    ok: true,
    brief: {
      articleIds: [article.id],
      angle: reply.angle,
      headline: reply.headline,
      keyFacts,
      hookStyle: pick.hookStyle,
      format: pick.format,
      imageTemplate: pick.imageTemplate,
      background: pick.background,
      experimentArm: pick.experimentArm,
      timeliness: article.timeliness,
      publishedAt: article.publishedAt.toISOString(),
      mustStateDate: pick.mustStateDate,
      publishedYear: pick.publishedYear,
      sourceName: sourceNameOf(article.canonicalUrl),
      sourceUrl: article.canonicalUrl,
      promptVersion: BRIEF_PROMPT_VERSION,
      model: result.model,
    },
  };
}
