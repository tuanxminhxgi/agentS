import type { z } from 'zod';

import type { LlmUsage } from './types.js';

export abstract class LlmError extends Error {
  abstract readonly kind: 'refusal' | 'max_tokens' | 'parse_error' | 'api_error';
  /** Tokens the failed call cost, when known. */
  readonly usage: LlmUsage | undefined;

  constructor(message: string, usage?: LlmUsage, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.usage = usage;
  }
}

export class LlmRefusalError extends LlmError {
  readonly kind = 'refusal';
}

/** The reply was cut off; it is never parsed. */
export class LlmMaxTokensError extends LlmError {
  readonly kind = 'max_tokens';
}

export class LlmParseError extends LlmError {
  readonly kind = 'parse_error';
  /** Empty when the reply could not be validated at all (no tool call, unexpected stop reason). */
  readonly issues: z.core.$ZodIssue[];

  constructor(message: string, issues: z.core.$ZodIssue[] = [], usage?: LlmUsage) {
    super(message, usage);
    this.issues = issues;
  }
}

export class LlmApiError extends LlmError {
  readonly kind = 'api_error';
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { retryable: boolean; usage?: LlmUsage; cause?: unknown },
  ) {
    super(message, options.usage, { cause: options.cause });
    this.retryable = options.retryable;
  }
}
