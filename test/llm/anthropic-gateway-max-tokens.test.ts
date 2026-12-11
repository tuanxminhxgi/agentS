import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { newRunId } from '../../src/core/ids.js';
import { createAnthropicClient } from '../../src/llm/anthropic-client.js';
import { AnthropicGateway } from '../../src/llm/anthropic.js';
import { InMemoryUsageRecorder } from '../../src/llm/usage.js';

const reply = readFileSync(
  new URL('../fixtures/llm/message-tool-use.json', import.meta.url),
  'utf8',
);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('AnthropicGateway with a large max_tokens', () => {
  // 64000 is the highest llm.maxTokens the config schema accepts.
  it.each([21_000, 32_000, 64_000])('sends the request with llm.maxTokens %i', async (max) => {
    let requests = 0;
    // The real SDK client over a stubbed `fetch`: nothing leaves the process.
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9');
    vi.stubGlobal('fetch', () => {
      requests += 1;
      return Promise.resolve(
        new Response(reply, { headers: { 'content-type': 'application/json' } }),
      );
    });
    const gateway = new AnthropicGateway({
      client: createAnthropicClient('test-key-not-real'),
      llm: AppConfigSchema.parse({ llm: { maxTokens: max } }).llm,
      recorder: new InMemoryUsageRecorder(),
    });

    await gateway.generate({
      role: 'writer',
      context: { pageId: null, runId: newRunId(), stage: 'write' },
      messages: [{ role: 'user', content: 'the article' }],
      schemaName: 'caption',
      schema: z.object({ headline: z.string(), caption: z.string() }),
    });

    expect(requests).toBe(1);
  });
});
