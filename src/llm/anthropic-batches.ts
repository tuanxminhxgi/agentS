import type Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod';

import type { AppConfig } from '../core/config/app-schema.js';
import type { Logger } from '../core/logger.js';
import type { AnthropicLike } from './anthropic-client.js';
import { buildMessageParams, toLlmApiError, toUsage } from './anthropic.js';
import { LlmApiError, LlmError } from './errors.js';
import { interpretReply, outcomeOf } from './outcome.js';
import type { BatchItem, BatchItemResult, LlmBatchGateway, LlmCallContext } from './types.js';
import { ZERO_USAGE, type UsageRecord, type UsageRecorder } from './usage.js';

const CUSTOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** A batch result carries neither the role nor, without a reply, the model. */
const UNKNOWN = 'unknown';

/** Failures of one request that can succeed when it is submitted again. */
const RETRYABLE_ERROR_TYPES: ReadonlySet<string> = new Set([
  'api_error',
  'overloaded_error',
  'rate_limit_error',
  'timeout_error',
]);

/** What `submitBatch` knows about an item and the results do not say. */
interface SubmittedItem {
  role: string;
  model: string;
  schemaName: string;
}

type Entry = Anthropic.Messages.MessageBatchIndividualResponse;
type FailedResult = Exclude<Entry['result'], { type: 'succeeded' }>;

function assertValidItems<T>(items: BatchItem<T>[]): void {
  if (items.length === 0) {
    throw new TypeError('a batch needs at least one item');
  }
  const seen = new Set<string>();
  for (const { customId } of items) {
    if (!CUSTOM_ID_PATTERN.test(customId)) {
      throw new TypeError(`invalid batch customId: ${JSON.stringify(customId)}`);
    }
    if (seen.has(customId)) {
      throw new TypeError(`duplicate batch customId: ${customId}`);
    }
    seen.add(customId);
  }
}

function failureOf(customId: string, result: FailedResult): LlmApiError {
  if (result.type === 'errored') {
    const { type, message } = result.error.error;
    return new LlmApiError(`batch request ${customId} errored: ${type}: ${message}`, {
      retryable: RETRYABLE_ERROR_TYPES.has(type),
      cause: result.error,
    });
  }
  return new LlmApiError(`batch request ${customId} was not processed: ${result.type}`, {
    retryable: result.type === 'expired',
  });
}

export class AnthropicBatchGateway implements LlmBatchGateway {
  private readonly client: AnthropicLike;
  private readonly llm: AppConfig['llm'];
  private readonly recorder: UsageRecorder;
  private readonly logger: Logger | undefined;
  /** By batch id, then custom id. Lost with the process. */
  private readonly submitted = new Map<string, Map<string, SubmittedItem>>();
  private readonly recorded = new Set<string>();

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

  async submitBatch<T>(items: BatchItem<T>[]): Promise<{ batchId: string }> {
    assertValidItems(items);
    const requests: Anthropic.Messages.BatchCreateParams.Request[] = [];
    const submitted = new Map<string, SubmittedItem>();
    for (const { customId, request } of items) {
      const params = buildMessageParams(request, this.llm);
      requests.push({ custom_id: customId, params });
      submitted.set(customId, {
        role: request.role,
        model: params.model,
        schemaName: request.schemaName,
      });
    }

    this.logger?.debug({ requests }, 'llm batch request');
    let batch: Anthropic.Messages.MessageBatch;
    try {
      batch = await this.client.messages.batches.create({ requests });
    } catch (error) {
      throw toLlmApiError(error);
    }
    this.submitted.set(batch.id, submitted);
    return { batchId: batch.id };
  }

  /** Checks the status once; the caller decides when to ask again. */
  async fetchBatch<T>(
    batchId: string,
    schema: z.ZodType<T>,
    contexts: Record<string, LlmCallContext>,
  ): Promise<{ status: 'in_progress' } | { status: 'ended'; items: BatchItemResult<T>[] }> {
    const entries = await this.readResults(batchId);
    if (!entries) return { status: 'in_progress' };

    const items: BatchItemResult<T>[] = [];
    for (const entry of entries) {
      const context = Object.hasOwn(contexts, entry.custom_id)
        ? contexts[entry.custom_id]
        : undefined;
      items.push(await this.interpretEntry(batchId, entry, schema, context));
    }
    return { status: 'ended', items };
  }

  /** Null while the batch has not ended. Reads everything first, so a broken stream records nothing. */
  private async readResults(batchId: string): Promise<Entry[] | null> {
    try {
      const batch = await this.client.messages.batches.retrieve(batchId);
      if (batch.processing_status !== 'ended') return null;

      const entries: Entry[] = [];
      for await (const entry of await this.client.messages.batches.results(batchId)) {
        entries.push(entry);
      }
      this.logger?.debug({ batchId, entries }, 'llm batch results');
      return entries;
    } catch (error) {
      throw toLlmApiError(error);
    }
  }

  private async interpretEntry<T>(
    batchId: string,
    { custom_id: customId, result }: Entry,
    schema: z.ZodType<T>,
    context: LlmCallContext | undefined,
  ): Promise<BatchItemResult<T>> {
    // Without a context there is nothing to record against. A later fetch that has one records it.
    if (!context) {
      this.logger?.warn({ batchId, customId }, 'llm batch result without a context');
      const error = new LlmApiError(`no call context for batch request ${customId}`, {
        retryable: false,
        usage: result.type === 'succeeded' ? toUsage(result.message.usage) : undefined,
      });
      return { customId, ok: false, error };
    }

    const submitted = this.submitted.get(batchId)?.get(customId);
    const call = {
      context,
      role: submitted?.role ?? UNKNOWN,
      batchId,
      customId,
    };

    if (result.type !== 'succeeded') {
      await this.recordOnce({
        ...call,
        model: submitted?.model ?? UNKNOWN,
        usage: ZERO_USAGE,
        stopReason: null,
        outcome: 'api_error',
      });
      return { customId, ok: false, error: failureOf(customId, result) };
    }

    const { message } = result;
    const usage = toUsage(message.usage);
    // The tool choice is forced, so after a restart the tool call itself names the schema.
    const schemaName =
      submitted?.schemaName ??
      message.content.find((block) => block.type === 'tool_use')?.name ??
      UNKNOWN;
    let outcome: UsageRecord['outcome'] = 'api_error';
    try {
      const reply = interpretReply(
        {
          model: message.model,
          usage,
          stop_reason: message.stop_reason,
          content: message.content,
        },
        schemaName,
        schema,
      );
      outcome = 'ok';
      return { customId, ok: true, result: reply };
    } catch (error) {
      outcome = outcomeOf(error);
      if (!(error instanceof LlmError)) throw error;
      return { customId, ok: false, error };
    } finally {
      await this.recordOnce({
        ...call,
        model: message.model,
        usage,
        stopReason: message.stop_reason,
        outcome,
      });
    }
  }

  private async recordOnce(record: UsageRecord): Promise<void> {
    const key = JSON.stringify([record.batchId, record.customId]);
    if (this.recorded.has(key)) return;
    // Marked before the write, so that overlapping fetches do not both record.
    this.recorded.add(key);
    try {
      await this.recorder.record(record);
    } catch (error) {
      this.recorded.delete(key);
      throw error;
    }
  }
}
