import type { z } from 'zod';

import type { PageId, RunId } from '../core/ids.js';
import type { LlmError } from './errors.js';

export type LlmRole = string; // 'triage' | 'writer' | 'reviewer' | 'analyst' | 'moderator' | ...

export interface LlmCallContext {
  pageId: PageId | null;
  runId: RunId;
  stage: string;
}

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface StructuredRequest<T> {
  role: LlmRole;
  context: LlmCallContext;
  /** Stable page-profile prefix: sent first in `system`, marked for prompt caching. */
  cachedPrefix?: string;
  /** Per-call instructions, after the cached prefix, not cached. */
  system?: string;
  messages: LlmMessage[];
  /** snake_case, used as the forced tool name. */
  schemaName: string;
  schema: z.ZodType<T>;
  /** Default from config. */
  maxTokens?: number;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export interface StructuredResult<T> {
  value: T;
  model: string;
  usage: LlmUsage;
  stopReason: string;
}

export interface LlmGateway {
  generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>>;
}

export interface BatchItem<T> {
  customId: string;
  request: StructuredRequest<T>;
}

export type BatchItemResult<T> =
  | { customId: string; ok: true; result: StructuredResult<T> }
  | { customId: string; ok: false; error: LlmError };

export interface LlmBatchGateway {
  submitBatch<T>(items: BatchItem<T>[]): Promise<{ batchId: string }>;
  fetchBatch<T>(
    batchId: string,
    schema: z.ZodType<T>,
    contexts: Record<string, LlmCallContext>,
  ): Promise<{ status: 'in_progress' } | { status: 'ended'; items: BatchItemResult<T>[] }>;
}

/** The part of an Anthropic Messages reply the gateway reads (wire field names). */
export interface AnthropicLikeMessage {
  model: string;
  stop_reason: string | null;
  content: ReadonlyArray<{ type: string; name?: string; input?: unknown; text?: string }>;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  };
}
