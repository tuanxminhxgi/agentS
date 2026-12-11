import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { AnthropicBatchGateway } from '../../src/llm/anthropic-batches.js';
import type { AnthropicLike } from '../../src/llm/anthropic-client.js';
import { buildMessageParams } from '../../src/llm/anthropic.js';
import {
  createLlmBatchGateway,
  LlmApiError,
  LlmMaxTokensError,
  LlmParseError,
  LlmRefusalError,
  type BatchItem,
  type LlmCallContext,
} from '../../src/llm/index.js';
import { InMemoryUsageRecorder } from '../../src/llm/usage.js';

type Batches = AnthropicLike['messages']['batches'];
type CreateParams = Parameters<Batches['create']>[0];
type Batch = Awaited<ReturnType<Batches['retrieve']>>;
type Results = Awaited<ReturnType<Batches['results']>>;
type Entry = Results extends AsyncIterable<infer E> ? E : never;

const Caption = z.object({ headline: z.string(), caption: z.string() });
type Caption = z.infer<typeof Caption>;

const llm = AppConfigSchema.parse({
  llm: { defaultModel: 'claude-default', models: { writer: 'claude-writer' }, maxTokens: 1000 },
}).llm;

const recorded = readFileSync(new URL('../fixtures/llm/batch-results.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Entry);

const ids = [
  'item-ok',
  'item-refusal',
  'item-max-tokens',
  'item-errored',
  'item-expired',
  'item-canceled',
];

const contexts: Record<string, LlmCallContext> = Object.fromEntries(
  ids.map((id) => [id, { pageId: asPageId(`page-${id}`), runId: newRunId(), stage: 'write' }]),
);

function item(customId: string): BatchItem<Caption> {
  return {
    customId,
    request: {
      role: 'writer',
      context: { pageId: asPageId('page-one'), runId: newRunId(), stage: 'write' },
      cachedPrefix: 'page profile',
      messages: [{ role: 'user', content: `article of ${customId}` }],
      schemaName: 'caption',
      schema: Caption,
    },
  };
}

function setup(
  options: { status?: Batch['processing_status']; entries?: Entry[]; failure?: Error } = {},
) {
  const created: CreateParams[] = [];
  const counts = { retrieve: 0, results: 0 };
  const state = { status: options.status ?? 'ended', failure: options.failure };
  // The gateway reads only these two fields of a batch.
  const batch = () => ({ id: 'msgbatch_test', processing_status: state.status }) as Batch;
  const answer = <T>(value: T): Promise<T> =>
    state.failure ? Promise.reject(state.failure) : Promise.resolve(value);

  const client: AnthropicLike = {
    messages: {
      create: () => Promise.reject(new Error('single calls are not used here')),
      batches: {
        create: (params) => {
          created.push(params);
          return answer(batch());
        },
        retrieve: () => {
          counts.retrieve += 1;
          return answer(batch());
        },
        results: () => {
          counts.results += 1;
          return answer(stream(options.entries ?? recorded));
        },
      },
    },
  };
  const recorder = new InMemoryUsageRecorder();
  const gateway = new AnthropicBatchGateway({ client, llm, recorder });
  return { created, counts, state, client, recorder, gateway };
}

async function* stream(entries: Entry[]): AsyncGenerator<Entry> {
  for (const entry of entries) {
    yield await Promise.resolve(entry);
  }
}

async function ended(gateway: AnthropicBatchGateway, given = contexts) {
  const fetched = await gateway.fetchBatch('msgbatch_test', Caption, given);
  if (fetched.status !== 'ended') throw new Error('expected an ended batch');
  return new Map(fetched.items.map((result) => [result.customId, result]));
}

describe('AnthropicBatchGateway.submitBatch', () => {
  it('sends one request per item with the params of a single call', async () => {
    const { created, recorder, gateway } = setup();
    const items = [item('first'), item('second')];

    await expect(gateway.submitBatch(items)).resolves.toEqual({ batchId: 'msgbatch_test' });

    expect(created).toEqual([
      {
        requests: items.map(({ customId, request }) => ({
          custom_id: customId,
          params: buildMessageParams(request, llm),
        })),
      },
    ]);
    expect(recorder.records).toEqual([]);
  });

  it.each([
    ['no item', [], 'at least one item'],
    ['a duplicate id', [item('same'), item('same')], 'duplicate batch customId'],
    ['an empty id', [item('')], 'invalid batch customId'],
    ['an id with a space', [item('fine'), item('not fine')], 'invalid batch customId'],
    ['an id of 65 characters', [item('a'.repeat(65))], 'invalid batch customId'],
  ])('rejects %s before any call', async (_name, items, message) => {
    const { created, gateway } = setup();

    await expect(gateway.submitBatch(items)).rejects.toThrow(message);

    expect(created).toEqual([]);
  });

  it('accepts an id of 64 characters', async () => {
    const { gateway } = setup();

    await expect(gateway.submitBatch([item('a'.repeat(64))])).resolves.toBeDefined();
  });

  it('turns a failed call into an LlmApiError', async () => {
    const { gateway } = setup({ failure: new Error('socket closed') });

    await expect(gateway.submitBatch([item('first')])).rejects.toThrow(LlmApiError);
  });
});

describe('AnthropicBatchGateway.fetchBatch', () => {
  it.each(['in_progress', 'canceling'] as const)(
    'is in progress while the batch is %s, after one status check',
    async (status) => {
      const { counts, recorder, gateway } = setup({ status });

      await expect(gateway.fetchBatch('msgbatch_test', Caption, contexts)).resolves.toEqual({
        status: 'in_progress',
      });

      expect(counts).toEqual({ retrieve: 1, results: 0 });
      expect(recorder.records).toEqual([]);
    },
  );

  it('maps every result to a typed item, matched by customId', async () => {
    const { gateway } = setup();
    await gateway.submitBatch(ids.map(item));

    const items = await ended(gateway);

    expect(items.size).toBe(ids.length);
    expect(items.get('item-ok')).toEqual({
      customId: 'item-ok',
      ok: true,
      result: {
        value: { headline: 'Example headline', caption: 'An example caption for a made-up page.' },
        model: 'claude-fixture-model',
        usage: {
          inputTokens: 120,
          outputTokens: 45,
          cacheCreationInputTokens: 300,
          cacheReadInputTokens: 2048,
        },
        stopReason: 'tool_use',
      },
    });
    expect(items.get('item-refusal')).toMatchObject({ ok: false, error: { kind: 'refusal' } });
    expect(items.get('item-refusal')).toHaveProperty('error', expect.any(LlmRefusalError));
    expect(items.get('item-max-tokens')).toHaveProperty('error', expect.any(LlmMaxTokensError));
    expect(items.get('item-errored')).toMatchObject({
      ok: false,
      error: { kind: 'api_error', retryable: true },
    });
    expect(items.get('item-expired')).toMatchObject({
      ok: false,
      error: { kind: 'api_error', retryable: true },
    });
    expect(items.get('item-canceled')).toMatchObject({
      ok: false,
      error: { kind: 'api_error', retryable: false },
    });
  });

  it('records the usage of each item with its own context', async () => {
    const { recorder, gateway } = setup();
    await gateway.submitBatch(ids.map(item));

    await ended(gateway);

    const byId = new Map(recorder.records.map((record) => [record.customId, record]));
    expect(recorder.records).toHaveLength(ids.length);
    for (const id of ids) {
      expect(byId.get(id)).toMatchObject({
        context: contexts[id],
        role: 'writer',
        batchId: 'msgbatch_test',
      });
    }
    expect(ids.map((id) => byId.get(id)?.outcome)).toEqual([
      'ok',
      'refusal',
      'max_tokens',
      'api_error',
      'api_error',
      'api_error',
    ]);
    expect(ids.map((id) => byId.get(id)?.usage.outputTokens)).toEqual([45, 9, 4096, 0, 0, 0]);
    expect(byId.get('item-expired')).toMatchObject({
      model: 'claude-writer',
      stopReason: null,
      usage: { inputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
    });
  });

  it('returns the same items again without recording usage twice', async () => {
    const { recorder, gateway } = setup();

    const first = await ended(gateway);
    const second = await ended(gateway);

    expect(second).toEqual(first);
    expect(recorder.records).toHaveLength(ids.length);
  });

  it('collects a batch that another instance submitted', async () => {
    const { recorder, gateway } = setup();

    const items = await ended(gateway);

    expect(items.get('item-ok')).toMatchObject({ ok: true });
    expect(recorder.records.find((record) => record.customId === 'item-ok')).toMatchObject({
      role: 'unknown',
      model: 'claude-fixture-model',
    });
    expect(recorder.records.find((record) => record.customId === 'item-errored')).toMatchObject({
      role: 'unknown',
      model: 'unknown',
    });
  });

  it('makes a result without a context an error item and records it once one is given', async () => {
    const { recorder, gateway } = setup();
    const { 'item-ok': context, ...others } = contexts;

    const items = await ended(gateway, others);

    expect(items.get('item-ok')).toMatchObject({
      ok: false,
      error: { kind: 'api_error', retryable: false, usage: { outputTokens: 45 } },
    });
    expect(items.get('item-refusal')).toHaveProperty('error', expect.any(LlmRefusalError));
    expect(recorder.records).toHaveLength(ids.length - 1);

    await ended(gateway);

    expect(recorder.records).toHaveLength(ids.length);
    expect(recorder.records.at(-1)).toMatchObject({ customId: 'item-ok', context });
  });

  it('does not take a context from the object prototype', async () => {
    const { recorder, gateway } = setup({
      entries: [{ custom_id: 'constructor', result: { type: 'expired' } }],
    });

    const items = await ended(gateway);

    expect(items.get('constructor')).toHaveProperty('error', expect.any(LlmApiError));
    expect(recorder.records).toEqual([]);
  });

  it('reports a reply that does not match the schema', async () => {
    const { recorder, gateway } = setup({ entries: recorded });

    const fetched = await gateway.fetchBatch('msgbatch_test', z.object({ other: z.string() }), {
      'item-ok': contexts['item-ok']!,
    });

    expect(fetched).toMatchObject({ status: 'ended' });
    const items = fetched.status === 'ended' ? fetched.items : [];
    expect(items.find((result) => result.customId === 'item-ok')).toHaveProperty(
      'error',
      expect.any(LlmParseError),
    );
    expect(recorder.records).toMatchObject([{ outcome: 'parse_error' }]);
  });

  it('records nothing when a call fails, and everything on the next fetch', async () => {
    const { state, recorder, gateway } = setup({ failure: new Error('socket closed') });

    await expect(gateway.fetchBatch('msgbatch_test', Caption, contexts)).rejects.toThrow(
      LlmApiError,
    );
    expect(recorder.records).toEqual([]);

    state.failure = undefined;
    await ended(gateway);

    expect(recorder.records).toHaveLength(ids.length);
  });
});

describe('createLlmBatchGateway', () => {
  const db = {} as Db; // never queried: nothing is called on the gateway

  it('refuses claude-code', () => {
    const cfg = AppConfigSchema.parse({ llm: { auth: 'claude-code' } });

    expect(() => createLlmBatchGateway(cfg, { db, env: {} })).toThrow(
      'batches need llm.auth api-key',
    );
  });

  it('needs the API key for api-key auth', () => {
    const cfg = AppConfigSchema.parse({});

    expect(() => createLlmBatchGateway(cfg, { db, env: {} })).toThrow(
      'missing environment variable ANTHROPIC_API_KEY',
    );
    expect(
      createLlmBatchGateway(cfg, { db, env: { ANTHROPIC_API_KEY: 'test-key-not-real' } }),
    ).toBeInstanceOf(AnthropicBatchGateway);
  });
});
