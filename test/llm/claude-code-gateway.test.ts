import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { ClaudeCodeGateway, type ClaudeRunner } from '../../src/llm/claude-code.js';
import {
  ClaudeCodeGateway as ExportedGateway,
  createLlmBatchGateway,
  createLlmGateway,
  SequentialBatchGateway,
} from '../../src/llm/index.js';
import type { StructuredRequest } from '../../src/llm/types.js';
import { InMemoryUsageRecorder } from '../../src/llm/usage.js';

const llm = AppConfigSchema.parse({ llm: { models: { writer: 'claude-sonnet-5-5' } } }).llm;

const schema = z.object({ headline: z.string(), score: z.number() });

function request(overrides: Partial<StructuredRequest<z.infer<typeof schema>>> = {}) {
  return {
    role: 'writer',
    context: { pageId: asPageId('alpha-news'), runId: newRunId(), stage: 'write' },
    cachedPrefix: 'PREFIX-TEXT',
    system: 'SYSTEM-TEXT',
    messages: [{ role: 'user' as const, content: 'MESSAGE-TEXT' }],
    schemaName: 'post',
    schema,
    ...overrides,
  };
}

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/llm/claude-code-${name}.json`, import.meta.url)),
    'utf8',
  );
}

type Output = Awaited<ReturnType<ClaudeRunner>>;

function setup(output: Partial<Output>) {
  const calls: { args: string[]; stdin: string; opts: Parameters<ClaudeRunner>[2] }[] = [];
  const run: ClaudeRunner = (args, stdin, opts) => {
    calls.push({ args, stdin, opts });
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', timedOut: false, ...output });
  };
  const recorder = new InMemoryUsageRecorder();
  const gateway = new ClaudeCodeGateway({
    run,
    llm,
    recorder,
    env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'y' },
  });
  return { gateway, recorder, calls };
}

const usage = {
  inputTokens: 120,
  outputTokens: 30,
  cacheCreationInputTokens: 200,
  cacheReadInputTokens: 50,
};

describe('ClaudeCodeGateway', () => {
  it('returns the typed value and records its usage', async () => {
    const { gateway, recorder } = setup({ stdout: fixture('result') });

    const result = await gateway.generate(request());

    expect(result.value).toEqual({ headline: 'Tin thử', score: 7 });
    expect(result.usage).toEqual(usage);
    expect(recorder.records).toEqual([expect.objectContaining({ outcome: 'ok', usage })]);
  });

  it('asks for JSON with no tools and keeps page content out of argv', async () => {
    const { gateway, calls } = setup({ stdout: fixture('result') });

    await gateway.generate(request());
    const [{ args, stdin, opts } = {} as never] = calls;

    expect(args).toContain('--json-schema');
    expect(args[args.indexOf('--output-format') + 1]).toBe('json');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--model') + 1]).toBe('claude-sonnet-5-5');
    for (const text of ['PREFIX-TEXT', 'SYSTEM-TEXT', 'MESSAGE-TEXT']) {
      expect(stdin).toContain(text);
      expect(args.some((arg) => arg.includes(text))).toBe(false);
    }
    expect(stdin.indexOf('PREFIX-TEXT')).toBeLessThan(stdin.indexOf('SYSTEM-TEXT'));
    expect(opts.env).toEqual({ PATH: '/usr/bin' });
    expect(opts.cwd).not.toBe(process.cwd());
  });

  it('uses the default model for a role without an override', async () => {
    const { gateway, calls } = setup({ stdout: fixture('result') });

    await gateway.generate(request({ role: 'triage' }));

    expect(calls[0]?.args[calls[0].args.indexOf('--model') + 1]).toBe(llm.defaultModel);
  });

  it.each([
    ['an invalid value', { stdout: fixture('invalid') }, { kind: 'parse_error' }],
    ['a refusal', { stdout: fixture('refusal') }, { kind: 'refusal' }],
    ['a usage limit', { stdout: fixture('error'), exitCode: 1 }, { kind: 'api_error', retryable: true }],
    ['unreadable output', { stdout: 'boom', exitCode: 1 }, { kind: 'api_error', retryable: false }],
    ['a timeout', { timedOut: true, exitCode: null }, { kind: 'api_error', retryable: true }],
  ])('maps %s to a typed error and records it once', async (_name, output, expected) => {
    const { gateway, recorder } = setup(output);

    await expect(gateway.generate(request())).rejects.toMatchObject(expected);

    expect(recorder.records.map((r) => r.outcome)).toEqual([expected.kind]);
  });
});

describe('claude-code wiring', () => {
  const db = {} as Db; // never queried: nothing is called on the gateway

  it('is the default auth and builds both gateways without an API key', () => {
    const cfg = AppConfigSchema.parse({});

    expect(cfg.llm.auth).toBe('claude-code');
    expect(createLlmGateway(cfg, { db, env: {} })).toBeInstanceOf(ExportedGateway);
    expect(createLlmBatchGateway(cfg, { db, env: {} })).toBeInstanceOf(SequentialBatchGateway);
  });
});
