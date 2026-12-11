import Anthropic from '@anthropic-ai/sdk';

import type { AppConfig } from '../core/config/app-schema.js';
import type { Logger } from '../core/logger.js';
import type { AnthropicLike } from './anthropic-client.js';
import { LlmApiError } from './errors.js';
import { modelForRole } from './models.js';
import { interpretReply, outcomeOf } from './outcome.js';
import { toToolDefinition } from './structured.js';
import type {
  AnthropicLikeMessage,
  LlmGateway,
  LlmUsage,
  StructuredRequest,
  StructuredResult,
} from './types.js';
import { ZERO_USAGE, type UsageRecord, type UsageRecorder } from './usage.js';

export function buildMessageParams<T>(
  req: StructuredRequest<T>,
  llm: AppConfig['llm'],
): Anthropic.MessageCreateParamsNonStreaming {
  const tool = toToolDefinition(req.schemaName, req.schema);
  // The cache covers everything up to the marked block, so the per-call text comes after it.
  const system: Anthropic.TextBlockParam[] = [];
  if (req.cachedPrefix) {
    system.push({ type: 'text', text: req.cachedPrefix, cache_control: { type: 'ephemeral' } });
  }
  if (req.system) {
    system.push({ type: 'text', text: req.system });
  }
  return {
    model: modelForRole(llm, req.role),
    max_tokens: req.maxTokens ?? llm.maxTokens,
    ...(system.length > 0 && { system }),
    messages: req.messages.map(({ role, content }) => ({ role, content })),
    tools: [{ ...tool, input_schema: tool.input_schema as Anthropic.Tool.InputSchema }],
    tool_choice: { type: 'tool', name: tool.name },
  };
}

function isRetryable(err: unknown): boolean {
  // Covers timeouts too: no reply arrived.
  if (err instanceof Anthropic.APIConnectionError) return true;
  if (!(err instanceof Anthropic.APIError)) return false;
  const status = err.status as number | undefined;
  return status !== undefined && (status === 429 || status >= 500);
}

export function toLlmApiError(err: unknown): LlmApiError {
  if (err instanceof LlmApiError) return err;
  const reason = err instanceof Error ? err.message : String(err);
  return new LlmApiError(`Anthropic API call failed: ${reason}`, {
    retryable: isRetryable(err),
    cause: err,
  });
}

export function toUsage(usage: AnthropicLikeMessage['usage']): LlmUsage {
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
  };
}

export class AnthropicGateway implements LlmGateway {
  private readonly client: AnthropicLike;
  private readonly llm: AppConfig['llm'];
  private readonly recorder: UsageRecorder;
  private readonly logger: Logger | undefined;

  constructor(deps: {
    client: AnthropicLike;
    llm: AppConfig['llm'];
    recorder: UsageRecorder;
    logger?: Logger;
  }) {
    this.client = deps.client;
    this.llm = deps.llm;
    this.recorder = deps.recorder;
    this.logger = deps.logger;
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const params = buildMessageParams(req, this.llm);

    // These stand for a call that got no reply.
    let model: string = params.model;
    let usage: LlmUsage = ZERO_USAGE;
    let stopReason: string | null = null;
    let outcome: UsageRecord['outcome'] = 'api_error';
    try {
      const message = await this.send(params);
      model = message.model;
      usage = toUsage(message.usage);
      stopReason = message.stop_reason;
      const result = interpretReply(
        { model, usage, stop_reason: stopReason, content: message.content },
        req.schemaName,
        req.schema,
      );
      outcome = 'ok';
      return result;
    } catch (error) {
      outcome = outcomeOf(error);
      throw error;
    } finally {
      await this.recorder.record({
        context: req.context,
        role: req.role,
        model,
        usage,
        stopReason,
        outcome,
      });
    }
  }

  private async send(
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message> {
    this.logger?.debug({ params }, 'llm request');
    try {
      const message = await this.client.messages.create(params);
      this.logger?.debug({ message }, 'llm reply');
      return message;
    } catch (error) {
      throw toLlmApiError(error);
    }
  }
}
