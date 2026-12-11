import { readFileSync } from 'node:fs';

// The gateway maps the SDK's own error classes, so its test has to throw them.
// eslint-disable-next-line no-restricted-imports
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import type { AnthropicLike } from '../../src/llm/anthropic-client.js';
import { AnthropicGateway, buildMessageParams, toLlmApiError } from '../../src/llm/anthropic.js';
import {
  createLlmGateway,
  LlmApiError,
  LlmMaxTokensError,
  LlmParseError,
  LlmRefusalError,
  type StructuredRequest,
} from '../../src/llm/index.js';
import { InMemoryUsageRecorder } from '../../src/llm/usage.js';

type Params = Parameters<AnthropicLike['messages']['create']>[0];
type Message = Awaited<ReturnType<AnthropicLike['messages']['create']>>;

const Caption = z.object({ headline: z.string(), caption: z.string() });
type Caption = z.infer<typeof Caption>;

const context = { pageId: asPageId('page-one'), runId: newRunId(), stage: 'write' };
const llm = AppConfigSchema.parse({
  llm: { defaultModel: 'claude-default', models: { writer: 'claude-writer' }, maxTokens: 1000 },
}).llm;

function fixture(name: string): Message {
  const url = new URL(`../fixtures/llm/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Message;
}

function request(
  overrides: Partial<StructuredRequest<Caption>> = {},
): StructuredRequest<Caption> {
  return {
    role: 'writer',
    context,
    cachedPrefix: 'page profile',
    system: 'write one caption',
    messages: [{ role: 'user', content: 'the article' }],
    schemaName: 'caption',
    schema: Caption,
    ...overrides,
  };
}

function setup(answer: () => Promise<Message>) {
  const calls: Params[] = [];
  const unused = () => Promise.reject(new Error('batches are not used here'));
  const client: AnthropicLike = {
    messages: {
      create: (params) => {
        calls.push(params);
        return answer();
      },
      batches: { create: unused, retrieve: unused, results: unused },
    },
  };
  const recorder = new InMemoryUsageRecorder();
  const gateway = new AnthropicGateway({ client, llm, recorder });
  return { calls, recorder, gateway };
}

const replying = (name: string) => setup(() => Promise.resolve(fixture(name)));

describe('buildMessageParams', () => {
  it('takes the model of the role and falls back to the default model', () => {
    expect(buildMessageParams(request(), llm).model).toBe('claude-writer');
    expect(buildMessageParams(request({ role: 'triage' }), llm).model).toBe('claude-default');
  });

  it('marks only the cached prefix for prompt caching', () => {
    expect(buildMessageParams(request(), llm).system).toEqual([
      { type: 'text', text: 'page profile', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'write one caption' },
    ]);
  });

  it('leaves out what the request does not have', () => {
    const only = buildMessageParams(request({ cachedPrefix: undefined }), llm);
    expect(only.system).toEqual([{ type: 'text', text: 'write one caption' }]);

    const none = buildMessageParams(request({ cachedPrefix: undefined, system: undefined }), llm);
    expect(none).not.toHaveProperty('system');
  });

  it('forces one tool named after the schema', () => {
    const params = buildMessageParams(request(), llm);

    expect(params.tools).toHaveLength(1);
    expect(params.tools?.[0]).toMatchObject({
      name: 'caption',
      input_schema: { type: 'object', required: ['headline', 'caption'] },
    });
    expect(params.tool_choice).toEqual({ type: 'tool', name: 'caption' });
    expect(params.messages).toEqual([{ role: 'user', content: 'the article' }]);
  });

  it('takes max_tokens from the request, else from the config', () => {
    expect(buildMessageParams(request(), llm).max_tokens).toBe(1000);
    expect(buildMessageParams(request({ maxTokens: 300 }), llm).max_tokens).toBe(300);
  });
});

describe('AnthropicGateway.generate', () => {
  it('returns the typed value and records the usage once', async () => {
    const { calls, recorder, gateway } = replying('message-tool-use');

    const result = await gateway.generate(request());

    const usage = {
      inputTokens: 120,
      outputTokens: 45,
      cacheCreationInputTokens: 300,
      cacheReadInputTokens: 2048,
    };
    expect(result).toEqual({
      value: { headline: 'Example headline', caption: 'An example caption for a made-up page.' },
      model: 'claude-fixture-model',
      usage,
      stopReason: 'tool_use',
    });
    expect(calls).toEqual([buildMessageParams(request(), llm)]);
    expect(recorder.records).toEqual([
      {
        context,
        role: 'writer',
        model: 'claude-fixture-model',
        usage,
        stopReason: 'tool_use',
        outcome: 'ok',
      },
    ]);
  });

  it.each([
    ['message-refusal', LlmRefusalError, 'refusal', 'refusal', 9],
    ['message-max-tokens', LlmMaxTokensError, 'max_tokens', 'max_tokens', 4096],
    ['message-invalid-input', LlmParseError, 'parse_error', 'tool_use', 20],
  ])(
    '%s: throws the typed error and still records the usage',
    async (name, errorClass, outcome, stopReason, outputTokens) => {
      const { recorder, gateway } = replying(name);

      const error: unknown = await gateway.generate(request()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(errorClass);
      expect(error).toMatchObject({ usage: { outputTokens } });
      expect(recorder.records).toHaveLength(1);
      expect(recorder.records[0]).toMatchObject({ outcome, stopReason, usage: { outputTokens } });
    },
  );

  it('records zero cache tokens when the reply has none', async () => {
    const { recorder, gateway } = replying('message-refusal');

    await expect(gateway.generate(request())).rejects.toThrow(LlmRefusalError);

    expect(recorder.records[0]?.usage).toMatchObject({
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    });
  });

  it('records a failed call with zero usage', async () => {
    const { recorder, gateway } = setup(() => Promise.reject(new Error('socket closed')));

    await expect(gateway.generate(request())).rejects.toThrow(LlmApiError);

    expect(recorder.records).toEqual([
      {
        context,
        role: 'writer',
        model: 'claude-writer',
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
        },
        stopReason: null,
        outcome: 'api_error',
      },
    ]);
  });
});

describe('toLlmApiError', () => {
  const apiError = (status: number) =>
    Anthropic.APIError.generate(status, { type: 'error' }, 'failed', new Headers());

  it.each([
    [429, true],
    [500, true],
    [529, true],
    [400, false],
    [401, false],
  ])('status %i: retryable is %s', (status, retryable) => {
    const cause = apiError(status);

    const error = toLlmApiError(cause);

    expect(error).toBeInstanceOf(LlmApiError);
    expect(error.retryable).toBe(retryable);
    expect(error.cause).toBe(cause);
  });

  it('retries a lost connection but not an unknown error', () => {
    const lost = new Anthropic.APIConnectionError({ message: 'connection lost' });

    expect(toLlmApiError(lost).retryable).toBe(true);
    expect(toLlmApiError(new TypeError('bug')).retryable).toBe(false);
  });

  it('is what a thrown SDK error becomes in generate', async () => {
    const { gateway } = setup(() => Promise.reject(apiError(429)));

    await expect(gateway.generate(request())).rejects.toMatchObject({
      kind: 'api_error',
      retryable: true,
    });
  });
});

describe('createLlmGateway', () => {
  const db = {} as Db; // never queried: nothing is called on the gateway

  it('refuses claude-code for now', () => {
    const cfg = AppConfigSchema.parse({ llm: { auth: 'claude-code' } });

    expect(() => createLlmGateway(cfg, { db, env: {} })).toThrow(
      'llm.auth claude-code is not implemented yet (T-010, Q-003)',
    );
  });

  it('needs the API key for api-key auth', () => {
    const cfg = AppConfigSchema.parse({});

    expect(() => createLlmGateway(cfg, { db, env: {} })).toThrow(
      'missing environment variable ANTHROPIC_API_KEY',
    );
    expect(
      createLlmGateway(cfg, { db, env: { ANTHROPIC_API_KEY: 'test-key-not-real' } }),
    ).toBeInstanceOf(AnthropicGateway);
  });
});
