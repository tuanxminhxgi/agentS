import type { LlmCallContext, LlmRole, LlmUsage } from './types.js';

export interface UsageRecord {
  context: LlmCallContext;
  role: LlmRole;
  model: string;
  usage: LlmUsage;
  /** Null when the call got no reply or the reply had none. */
  stopReason: string | null;
  outcome: 'ok' | 'refusal' | 'max_tokens' | 'parse_error' | 'api_error';
  batchId?: string;
  customId?: string;
}

export interface UsageRecorder {
  record(u: UsageRecord): Promise<void>;
}

export class InMemoryUsageRecorder implements UsageRecorder {
  readonly records: UsageRecord[] = [];

  record(u: UsageRecord): Promise<void> {
    this.records.push(u);
    return Promise.resolve();
  }
}

export const ZERO_USAGE: Readonly<LlmUsage> = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
});

export function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
  };
}
