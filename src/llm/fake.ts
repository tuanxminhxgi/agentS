import type { z } from 'zod';

import { LlmError } from './errors.js';
import { interpretReply, outcomeOf } from './outcome.js';
import { toToolDefinition } from './structured.js';
import type {
  AnthropicLikeMessage,
  BatchItem,
  BatchItemResult,
  LlmBatchGateway,
  LlmCallContext,
  LlmGateway,
  LlmUsage,
  StructuredRequest,
  StructuredResult,
} from './types.js';
import { ZERO_USAGE, type UsageRecorder } from './usage.js';

export type FakeReply =
  | { input: unknown; usage?: Partial<LlmUsage> }
  | { refusal: true }
  | { maxTokens: true }
  | { raw: AnthropicLikeMessage };

type FakeScript = FakeReply | ((req: StructuredRequest<unknown>) => FakeReply);

interface FakeBatch {
  items: { customId: string; request: StructuredRequest<unknown>; message: AnthropicLikeMessage }[];
  usageRecorded: boolean;
}

/** In-memory gateway for tests: scripted replies, same outcome and usage handling as a real one. */
export class FakeLlmGateway implements LlmGateway, LlmBatchGateway {
  /** Every request received, batch items included, in call order. */
  readonly requests: StructuredRequest<unknown>[] = [];

  private readonly recorder: UsageRecorder | undefined;
  private readonly model: string;
  private readonly scripts = new Map<string, FakeScript[]>();
  private readonly batches = new Map<string, FakeBatch>();

  constructor(opts: { recorder?: UsageRecorder; model?: string } = {}) {
    this.recorder = opts.recorder;
    this.model = opts.model ?? 'fake-model';
  }

  /** Queues one reply for `schemaName`; each call consumes one. */
  reply(schemaName: string, script: FakeScript): void {
    const queue = this.scripts.get(schemaName) ?? [];
    queue.push(script);
    this.scripts.set(schemaName, queue);
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const message = this.answer(req);
    return this.interpret(message, req, req.schema, req.context, this.recorder);
  }

  submitBatch<T>(items: BatchItem<T>[]): Promise<{ batchId: string }> {
    // The executor turns a missing script into a rejection.
    return new Promise((resolve) => {
      const batchId = `fake-batch-${this.batches.size + 1}`;
      this.batches.set(batchId, {
        items: items.map(({ customId, request }) => ({
          customId,
          request,
          message: this.answer(request),
        })),
        usageRecorded: false,
      });
      resolve({ batchId });
    });
  }

  /** A fake batch has always ended. Usage is recorded on the first fetch only. */
  async fetchBatch<T>(
    batchId: string,
    schema: z.ZodType<T>,
    contexts: Record<string, LlmCallContext>,
  ): Promise<{ status: 'ended'; items: BatchItemResult<T>[] }> {
    const batch = this.batches.get(batchId);
    if (!batch) {
      throw new Error(`FakeLlmGateway: unknown batch ${batchId}`);
    }
    const jobs = batch.items.map((item) => {
      const context = contexts[item.customId];
      if (!context) {
        throw new Error(`FakeLlmGateway: no context for customId ${item.customId}`);
      }
      return { ...item, context };
    });
    const recorder = batch.usageRecorded ? undefined : this.recorder;
    batch.usageRecorded = true;

    const items: BatchItemResult<T>[] = [];
    for (const { customId, request, message, context } of jobs) {
      try {
        const result = await this.interpret(message, request, schema, context, recorder, {
          batchId,
          customId,
        });
        items.push({ customId, ok: true, result });
      } catch (error) {
        if (!(error instanceof LlmError)) throw error;
        items.push({ customId, ok: false, error });
      }
    }
    return { status: 'ended', items };
  }

  /** Captures the request and builds the reply message from the next script. */
  private answer(req: StructuredRequest<unknown>): AnthropicLikeMessage {
    // Copy `messages`: a caller may keep appending to its array after the call.
    this.requests.push({ ...req, messages: [...req.messages] });
    toToolDefinition(req.schemaName, req.schema); // rejects what a real gateway could not send
    const script = this.scripts.get(req.schemaName)?.shift();
    if (!script) {
      throw new Error(`FakeLlmGateway: no scripted reply for ${req.schemaName}`);
    }
    const reply = typeof script === 'function' ? script(req) : script;
    if ('raw' in reply) return reply.raw;

    const usage = { ...ZERO_USAGE, ...('input' in reply ? reply.usage : undefined) };
    const message = {
      model: this.model,
      usage: {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_creation_input_tokens: usage.cacheCreationInputTokens,
        cache_read_input_tokens: usage.cacheReadInputTokens,
      },
    };
    if ('refusal' in reply) return { ...message, stop_reason: 'refusal', content: [] };
    if ('maxTokens' in reply) return { ...message, stop_reason: 'max_tokens', content: [] };
    return {
      ...message,
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', name: req.schemaName, input: reply.input }],
    };
  }

  private async interpret<T>(
    message: AnthropicLikeMessage,
    req: StructuredRequest<unknown>,
    schema: z.ZodType<T>,
    context: LlmCallContext,
    recorder: UsageRecorder | undefined,
    batch?: { batchId: string; customId: string },
  ): Promise<StructuredResult<T>> {
    const usage: LlmUsage = {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheCreationInputTokens: message.usage.cache_creation_input_tokens ?? 0,
      cacheReadInputTokens: message.usage.cache_read_input_tokens ?? 0,
    };
    const record = {
      context,
      role: req.role,
      model: message.model,
      usage,
      stopReason: message.stop_reason,
      ...batch,
    };
    let result: StructuredResult<T>;
    try {
      result = interpretReply({ ...message, usage }, req.schemaName, schema);
    } catch (error) {
      await recorder?.record({ ...record, outcome: outcomeOf(error) });
      throw error;
    }
    await recorder?.record({ ...record, outcome: 'ok' });
    return result;
  }
}
