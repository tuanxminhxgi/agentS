import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import { createLogger } from '../../src/core/logger.js';
import { createAnthropicClient, type AnthropicLike } from '../../src/llm/anthropic-client.js';
import { AnthropicGateway, buildMessageParams } from '../../src/llm/anthropic.js';
import { LlmApiError, LlmParseError, type StructuredRequest } from '../../src/llm/index.js';
import { InMemoryUsageRecorder } from '../../src/llm/usage.js';

type Message = Awaited<ReturnType<AnthropicLike['messages']['create']>>;

const Caption = z.object({ headline: z.string(), caption: z.string() });
type Caption = z.infer<typeof Caption>;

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
    context: { pageId: asPageId('page-one'), runId: newRunId(), stage: 'write' },
    cachedPrefix: 'page profile',
    system: 'write one caption',
    messages: [{ role: 'user', content: 'secret article body' }],
    schemaName: 'caption',
    schema: Caption,
    ...overrides,
  };
}

function fakeClient(answer: () => Promise<Message>): AnthropicLike {
  const unused = () => Promise.reject(new Error('batches are not used here'));
  return {
    messages: {
      create: answer,
      batches: { create: unused, retrieve: unused, results: unused },
    },
  };
}

/** The real SDK client over a stubbed `fetch`: nothing leaves the process. */
function stubbedClient(respond: () => Response) {
  const sent: { url: string; headers: Headers; body: unknown }[] = [];
  // The SDK also reads variables from the shell that runs the tests (an agent session sets some).
  for (const name of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/.test(name)) vi.stubEnv(name, undefined);
  }
  vi.stubGlobal('fetch', (url: string | URL, init: RequestInit) => {
    sent.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: JSON.parse(init.body as string),
    });
    return Promise.resolve(respond());
  });
  return { sent, client: createAnthropicClient('test-key-not-real') };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('buildMessageParams edges', () => {
  it('sends no empty system blocks', () => {
    expect(buildMessageParams(request({ cachedPrefix: '', system: '' }), llm)).not.toHaveProperty(
      'system',
    );
  });

  it('marks the prefix when there is no per-call system text', () => {
    expect(buildMessageParams(request({ system: undefined }), llm).system).toEqual([
      { type: 'text', text: 'page profile', cache_control: { type: 'ephemeral' } },
    ]);
  });
});

describe('AnthropicGateway edges', () => {
  it.each(['end_turn', 'pause_turn', 'stop_sequence', null])(
    'stop_reason %s without a tool call is a parse error, recorded once',
    async (stopReason) => {
      const recorder = new InMemoryUsageRecorder();
      const reply = { ...fixture('message-refusal'), stop_reason: stopReason } as Message;
      const gateway = new AnthropicGateway({
        client: fakeClient(() => Promise.resolve(reply)),
        llm,
        recorder,
      });

      await expect(gateway.generate(request())).rejects.toThrow(LlmParseError);

      expect(recorder.records).toHaveLength(1);
      expect(recorder.records[0]).toMatchObject({
        outcome: 'parse_error',
        stopReason,
        usage: { inputTokens: 110, outputTokens: 9 },
      });
    },
  );

  it('records each of two concurrent calls with its own role and model', async () => {
    const recorder = new InMemoryUsageRecorder();
    const gateway = new AnthropicGateway({
      client: fakeClient(() => Promise.reject(new Error('down'))),
      llm,
      recorder,
    });

    await Promise.allSettled([
      gateway.generate(request()),
      gateway.generate(request({ role: 'triage' })),
    ]);

    expect(recorder.records.map((r) => [r.role, r.model]).sort()).toEqual([
      ['triage', 'claude-default'],
      ['writer', 'claude-writer'],
    ]);
  });

  it('logs no request or reply body at info', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'info',
      env: {},
      destination: { write: (line: string) => void lines.push(line) },
    });
    const gateway = new AnthropicGateway({
      client: fakeClient(() => Promise.resolve(fixture('message-tool-use'))),
      llm,
      recorder: new InMemoryUsageRecorder(),
      logger,
    });

    await gateway.generate(request());

    expect(lines).toEqual([]);
  });
});

describe('createAnthropicClient over a stubbed fetch', () => {
  it('sends the built params and the API key, and the reply parses', async () => {
    const { sent, client } = stubbedClient(() => json(fixture('message-tool-use')));
    const gateway = new AnthropicGateway({ client, llm, recorder: new InMemoryUsageRecorder() });
    const req = request();

    const result = await gateway.generate(req);

    expect(result.value.headline).toBe('Example headline');
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/v1/messages');
    // Which header carries the key is the SDK's choice. Compare as a boolean, so that a value
    // inherited from the shell is never printed.
    const headers = sent[0]?.headers;
    expect(
      headers?.get('x-api-key') === 'test-key-not-real' ||
        headers?.get('authorization') === 'Bearer test-key-not-real',
    ).toBe(true);
    expect(sent[0]?.body).toEqual(JSON.parse(JSON.stringify(buildMessageParams(req, llm))));
  });

  it('retries a 429 twice by default, then records one api_error', async () => {
    const { sent, client } = stubbedClient(() =>
      json({ type: 'error' }, 429, { 'retry-after-ms': '1' }),
    );
    const recorder = new InMemoryUsageRecorder();
    const gateway = new AnthropicGateway({ client, llm, recorder });

    const error: unknown = await gateway.generate(request()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlmApiError);
    expect(error).toMatchObject({ retryable: true });
    expect(sent).toHaveLength(3);
    expect(recorder.records).toHaveLength(1);
  });

  it('does not retry a 400', async () => {
    const { sent, client } = stubbedClient(() => json({ type: 'error' }, 400));
    const gateway = new AnthropicGateway({ client, llm, recorder: new InMemoryUsageRecorder() });

    await expect(gateway.generate(request())).rejects.toMatchObject({ retryable: false });
    expect(sent).toHaveLength(1);
  });
});
