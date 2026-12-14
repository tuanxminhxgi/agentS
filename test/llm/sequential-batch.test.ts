import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { asPageId, newRunId } from '../../src/core/ids.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import { SequentialBatchGateway } from '../../src/llm/sequential-batch.js';
import type { BatchItem, LlmGateway, StructuredRequest } from '../../src/llm/types.js';

const schema = z.object({ n: z.number() });
const context = { pageId: asPageId('alpha-news'), runId: newRunId(), stage: 'write' };

function item(customId: string): BatchItem<z.infer<typeof schema>> {
  return {
    customId,
    request: {
      role: 'writer',
      context,
      messages: [{ role: 'user', content: customId }],
      schemaName: 'count',
      schema,
    },
  };
}

function setup() {
  const fake = new FakeLlmGateway();
  const log: string[] = [];
  const gateway: LlmGateway = {
    async generate<T>(req: StructuredRequest<T>) {
      const name = req.messages[0]?.content;
      log.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 1));
      try {
        return await fake.generate(req);
      } finally {
        log.push(`end ${name}`);
      }
    },
  };
  return { fake, log, batches: new SequentialBatchGateway({ gateway, newId: () => 'one' }) };
}

describe('SequentialBatchGateway', () => {
  it('runs items in order, one at a time, and keeps going after a failure', async () => {
    const { fake, log, batches } = setup();
    fake.reply('count', { input: { n: 1 } });
    fake.reply('count', { refusal: true });
    fake.reply('count', { input: { n: 3 } });

    const { batchId } = await batches.submitBatch([item('a'), item('b'), item('c')]);
    const first = await batches.fetchBatch(batchId, schema, {});
    const second = await batches.fetchBatch(batchId, schema, {});

    expect(batchId).toBe('seq_one');
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(first.status).toBe('ended');
    expect(first.items.map((i) => [i.customId, i.ok])).toEqual([
      ['a', true],
      ['b', false],
      ['c', true],
    ]);
    expect(second).toEqual(first);
    expect(fake.requests).toHaveLength(3);
  });

  it.each([
    ['an empty batch', []],
    ['an invalid customId', [item('a b')]],
    ['a duplicate customId', [item('a'), item('a')]],
  ])('rejects %s before any call', async (_name, items) => {
    const { log, batches } = setup();

    await expect(batches.submitBatch(items)).rejects.toThrow(TypeError);
    expect(log).toEqual([]);
  });

  it('rejects an unknown batch id', async () => {
    const { batches } = setup();

    await expect(batches.fetchBatch('seq_missing', schema, {})).rejects.toMatchObject({
      kind: 'api_error',
      retryable: false,
    });
  });
});
