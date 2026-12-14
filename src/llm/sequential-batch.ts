import { randomUUID } from 'node:crypto';
import type { z } from 'zod';

import type { Logger } from '../core/logger.js';
import { LlmApiError, LlmError } from './errors.js';
import type {
  BatchItem,
  BatchItemResult,
  LlmBatchGateway,
  LlmCallContext,
  LlmGateway,
} from './types.js';

const CUSTOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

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

function asLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  return new LlmApiError(`batch request failed: ${reason}`, { retryable: false, cause: error });
}

/** Batches for a gateway without Message Batches: the items run one after another. */
export class SequentialBatchGateway implements LlmBatchGateway {
  private readonly gateway: LlmGateway;
  private readonly newId: () => string;
  private readonly logger: Logger | undefined;
  /** Lost with the process. */
  private readonly batches = new Map<string, BatchItemResult<unknown>[]>();

  constructor(deps: { gateway: LlmGateway; newId?: () => string; logger?: Logger }) {
    this.gateway = deps.gateway;
    this.newId = deps.newId ?? randomUUID;
    this.logger = deps.logger;
  }

  /** Returns once every item has run. */
  async submitBatch<T>(items: BatchItem<T>[]): Promise<{ batchId: string }> {
    assertValidItems(items);
    const results: BatchItemResult<T>[] = [];
    for (const { customId, request } of items) {
      try {
        results.push({ customId, ok: true, result: await this.gateway.generate(request) });
      } catch (error) {
        this.logger?.warn({ customId }, 'sequential batch item failed');
        results.push({ customId, ok: false, error: asLlmError(error) });
      }
    }
    const batchId = `seq_${this.newId()}`;
    this.batches.set(batchId, results);
    return { batchId };
  }

  /** The values were validated by each request's own schema when they ran. */
  fetchBatch<T>(
    batchId: string,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _schema: z.ZodType<T>,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _contexts: Record<string, LlmCallContext>,
  ): Promise<{ status: 'ended'; items: BatchItemResult<T>[] }> {
    const items = this.batches.get(batchId);
    if (!items) {
      return Promise.reject(
        new LlmApiError(
          `unknown batch ${batchId}: sequential batches live only in the process that submitted them and must be resubmitted`,
          { retryable: false },
        ),
      );
    }
    return Promise.resolve({ status: 'ended', items: items as BatchItemResult<T>[] });
  }
}
