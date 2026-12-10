import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { asPageId, newRunId } from '../../src/core/ids.js';
import { LlmMaxTokensError, LlmParseError, LlmRefusalError } from '../../src/llm/errors.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import type { StructuredRequest } from '../../src/llm/types.js';
import { InMemoryUsageRecorder } from '../../src/llm/usage.js';

const Answer = z.object({ text: z.string() });
const context = { pageId: asPageId('page-one'), runId: newRunId(), stage: 'write' };

function request(
  overrides: Partial<StructuredRequest<z.infer<typeof Answer>>> = {},
): StructuredRequest<z.infer<typeof Answer>> {
  return {
    role: 'writer',
    context,
    cachedPrefix: 'page profile',
    messages: [{ role: 'user', content: 'write' }],
    schemaName: 'answer',
    schema: Answer,
    ...overrides,
  };
}

function setup() {
  const recorder = new InMemoryUsageRecorder();
  const gateway = new FakeLlmGateway({ recorder, model: 'claude-test' });
  return { recorder, gateway };
}

describe('FakeLlmGateway.generate', () => {
  it('returns the typed value of a scripted reply and records its usage', async () => {
    const { recorder, gateway } = setup();
    gateway.reply('answer', { input: { text: 'hi' }, usage: { inputTokens: 3 } });

    const result = await gateway.generate(request());

    const usage = {
      inputTokens: 3,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    };
    expect(result).toEqual({
      value: { text: 'hi' },
      model: 'claude-test',
      usage,
      stopReason: 'tool_use',
    });
    expect(recorder.records).toEqual([
      {
        context,
        role: 'writer',
        model: 'claude-test',
        usage,
        stopReason: 'tool_use',
        outcome: 'ok',
      },
    ]);
  });

  it.each([
    ['refusal', { refusal: true as const }, LlmRefusalError],
    ['max_tokens', { maxTokens: true as const }, LlmMaxTokensError],
    ['parse_error', { input: { text: 1 } }, LlmParseError],
  ])('records a %s failure exactly once', async (outcome, reply, type) => {
    const { recorder, gateway } = setup();
    gateway.reply('answer', reply);

    await expect(gateway.generate(request())).rejects.toBeInstanceOf(type);

    expect(recorder.records.map((r) => r.outcome)).toEqual([outcome]);
  });

  it('interprets a raw message, with absent cache counters as 0', async () => {
    const { gateway } = setup();
    gateway.reply('answer', {
      raw: {
        model: 'claude-raw',
        stop_reason: 'end_turn',
        content: [{ type: 'tool_use', name: 'answer', input: { text: 'raw' } }],
        usage: { input_tokens: 4, output_tokens: 2, cache_read_input_tokens: null },
      },
    });

    await expect(gateway.generate(request())).resolves.toMatchObject({
      value: { text: 'raw' },
      model: 'claude-raw',
      usage: { inputTokens: 4, outputTokens: 2, cacheCreationInputTokens: 0 },
    });
  });

  it('consumes queued replies in order and lets a script read the request', async () => {
    const { gateway } = setup();
    gateway.reply('answer', { input: { text: 'first' } });
    gateway.reply('answer', (req) => ({ input: { text: req.role } }));

    await expect(gateway.generate(request())).resolves.toMatchObject({ value: { text: 'first' } });
    await expect(gateway.generate(request())).resolves.toMatchObject({ value: { text: 'writer' } });
    await expect(gateway.generate(request())).rejects.toThrow(
      'FakeLlmGateway: no scripted reply for answer',
    );
  });

  it('captures the requests as they were sent', async () => {
    const { gateway } = setup();
    gateway.reply('answer', { input: { text: 'hi' } });
    const sent = request();

    await gateway.generate(sent);
    sent.messages.push({ role: 'assistant', content: 'later' });

    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]).toMatchObject({
      role: 'writer',
      cachedPrefix: 'page profile',
      messages: [{ role: 'user', content: 'write' }],
    });
    expect(gateway.requests[0]?.messages).toHaveLength(1);
  });
});

describe('FakeLlmGateway batches', () => {
  it('matches ok and refused items by customId and records each once', async () => {
    const { recorder, gateway } = setup();
    gateway.reply('answer', { input: { text: 'one' } });
    gateway.reply('answer', { refusal: true });

    const { batchId } = await gateway.submitBatch([
      { customId: 'a', request: request() },
      { customId: 'b', request: request({ role: 'reviewer' }) },
    ]);
    expect(recorder.records).toEqual([]);

    const contexts = { a: context, b: { ...context, stage: 'review' } };
    const fetched = await gateway.fetchBatch(batchId, Answer, contexts);
    await gateway.fetchBatch(batchId, Answer, contexts);

    expect(fetched).toMatchObject({
      status: 'ended',
      items: [
        { customId: 'a', ok: true, result: { value: { text: 'one' } } },
        { customId: 'b', ok: false, error: { kind: 'refusal' } },
      ],
    });
    expect(recorder.records).toMatchObject([
      { batchId, customId: 'a', role: 'writer', outcome: 'ok', context: contexts.a },
      { batchId, customId: 'b', role: 'reviewer', outcome: 'refusal', context: contexts.b },
    ]);
    expect(recorder.records).toHaveLength(2);
    expect(gateway.requests.map((r) => r.role)).toEqual(['writer', 'reviewer']);
  });

  it('rejects a batch item without a scripted reply', async () => {
    const { gateway } = setup();

    await expect(gateway.submitBatch([{ customId: 'a', request: request() }])).rejects.toThrow(
      'no scripted reply for answer',
    );
  });
});
