import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  LlmApiError,
  LlmMaxTokensError,
  LlmParseError,
  LlmRefusalError,
} from '../../src/llm/errors.js';
import { modelForRole } from '../../src/llm/models.js';
import { interpretReply, outcomeOf } from '../../src/llm/outcome.js';
import { addUsage, ZERO_USAGE } from '../../src/llm/usage.js';

const Answer = z.object({ ok: z.boolean() });
const usage = {
  inputTokens: 10,
  outputTokens: 5,
  cacheCreationInputTokens: 2,
  cacheReadInputTokens: 1,
};

function reply(stop_reason: string | null, input: unknown = { ok: true }) {
  return {
    stop_reason,
    content: [{ type: 'tool_use', name: 'answer', input }],
    usage,
    model: 'claude-test',
  };
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('interpretReply', () => {
  it.each(['tool_use', 'end_turn'])('parses a %s reply', (stopReason) => {
    expect(interpretReply(reply(stopReason), 'answer', Answer)).toEqual({
      value: { ok: true },
      model: 'claude-test',
      usage,
      stopReason,
    });
  });

  it.each([
    ['refusal', LlmRefusalError, 'refusal'],
    ['max_tokens', LlmMaxTokensError, 'max_tokens'],
    ['pause_turn', LlmParseError, 'parse_error'],
    ['stop_sequence', LlmParseError, 'parse_error'],
    [null, LlmParseError, 'parse_error'],
  ])('maps stop_reason %s to an error that carries the usage', (stopReason, type, outcome) => {
    // The tool input is valid: these replies must fail on the stop reason alone.
    const error = thrownBy(() => interpretReply(reply(stopReason), 'answer', Answer));

    expect(error).toBeInstanceOf(type);
    expect(error).toMatchObject({ kind: outcome, usage });
    expect(outcomeOf(error)).toBe(outcome);
  });

  it('keeps the issues and adds the usage when the input does not match', () => {
    const error = thrownBy(() =>
      interpretReply(reply('tool_use', { ok: 'yes' }), 'answer', Answer),
    );

    expect(error).toBeInstanceOf(LlmParseError);
    expect(error).toMatchObject({ usage, issues: [{ path: ['ok'] }] });
  });
});

describe('outcomeOf', () => {
  it('reports api and unknown errors as api_error', () => {
    expect(outcomeOf(new LlmApiError('overloaded', { retryable: true }))).toBe('api_error');
    expect(outcomeOf(new Error('socket hang up'))).toBe('api_error');
  });
});

describe('modelForRole', () => {
  const llm = {
    auth: 'api-key' as const,
    defaultModel: 'claude-default',
    models: { triage: 'claude-small' },
    maxTokens: 4096,
  };

  it('prefers the model of the role over the default', () => {
    expect(modelForRole(llm, 'triage')).toBe('claude-small');
    expect(modelForRole(llm, 'writer')).toBe('claude-default');
  });
});

describe('addUsage', () => {
  it('adds every counter', () => {
    expect(addUsage(usage, usage)).toEqual({
      inputTokens: 20,
      outputTokens: 10,
      cacheCreationInputTokens: 4,
      cacheReadInputTokens: 2,
    });
    expect(addUsage(ZERO_USAGE, usage)).toEqual(usage);
  });
});
