import type { z } from 'zod';

import { LlmError, LlmMaxTokensError, LlmParseError, LlmRefusalError } from './errors.js';
import { parseStructured } from './structured.js';
import type { LlmUsage, StructuredResult } from './types.js';
import type { UsageRecord } from './usage.js';

/** stop_reason handling shared by every gateway implementation. */
export function interpretReply<T>(
  reply: {
    stop_reason: string | null;
    content: ReadonlyArray<{ type: string; name?: string; input?: unknown }>;
    usage: LlmUsage;
    model: string;
  },
  schemaName: string,
  schema: z.ZodType<T>,
): StructuredResult<T> {
  const { stop_reason: stopReason, content, usage, model } = reply;
  switch (stopReason) {
    case 'refusal':
      throw new LlmRefusalError(`${model} refused the request for ${schemaName}`, usage);
    case 'max_tokens':
      throw new LlmMaxTokensError(`reply for ${schemaName} was cut off at max_tokens`, usage);
    case 'tool_use':
    case 'end_turn':
      try {
        return { value: parseStructured(content, schemaName, schema), model, usage, stopReason };
      } catch (error) {
        if (error instanceof LlmParseError) {
          throw new LlmParseError(error.message, error.issues, usage);
        }
        throw error;
      }
    default:
      throw new LlmParseError(
        `unexpected stop_reason for ${schemaName}: ${String(stopReason)}`,
        [],
        usage,
      );
  }
}

/** Anything that is not a typed LLM error counts as a failed API call. */
export function outcomeOf(error: unknown): UsageRecord['outcome'] {
  return error instanceof LlmError ? error.kind : 'api_error';
}
