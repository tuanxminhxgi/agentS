import Anthropic from '@anthropic-ai/sdk';

const DEFAULT_MAX_RETRIES = 2;
// Without an explicit timeout the SDK refuses to send a non-streaming request with a max_tokens above
// about 21,000. 30 minutes is its own estimate for 64,000, the most `llm.maxTokens` accepts.
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

/** The part of the SDK client the gateways use, so that tests can inject a fake. */
export interface AnthropicLike {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
    batches: {
      create(params: Anthropic.Messages.BatchCreateParams): Promise<Anthropic.Messages.MessageBatch>;
      retrieve(id: string): Promise<Anthropic.Messages.MessageBatch>;
      results(
        id: string,
      ): Promise<AsyncIterable<Anthropic.Messages.MessageBatchIndividualResponse>>;
    };
  };
}

/** The SDK itself retries 429 and 5xx replies. */
export function createAnthropicClient(
  apiKey: string,
  opts: { maxRetries?: number; timeoutMs?: number } = {},
): AnthropicLike {
  return new Anthropic({
    apiKey,
    maxRetries: opts.maxRetries ?? DEFAULT_MAX_RETRIES,
    timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
}
