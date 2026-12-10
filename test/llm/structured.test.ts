import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { LlmParseError } from '../../src/llm/errors.js';
import { parseStructured, toToolDefinition } from '../../src/llm/structured.js';

const Draft = z.object({
  title: z.string(),
  meta: z.object({ score: z.number().int(), tags: z.array(z.string()) }),
});

const valid = { title: 'Tin', meta: { score: 7, tags: ['a'] } };

function parseError(run: () => unknown): LlmParseError {
  try {
    run();
  } catch (error) {
    if (error instanceof LlmParseError) return error;
    throw error;
  }
  throw new Error('expected LlmParseError');
}

describe('toToolDefinition', () => {
  it('turns a nested zod schema into a tool definition', () => {
    const tool = toToolDefinition('post_draft', Draft);

    expect(tool.name).toBe('post_draft');
    expect(tool.description).not.toBe('');
    expect(tool.input_schema).toMatchObject({
      type: 'object',
      properties: { meta: { type: 'object', properties: { tags: { type: 'array' } } } },
      required: ['title', 'meta'],
    });
  });

  it.each(['', 'PostDraft', '1draft', 'post-draft', 'a'.repeat(65)])(
    'rejects the schema name %j',
    (name) => {
      expect(() => toToolDefinition(name, Draft)).toThrow(TypeError);
    },
  );
});

describe('parseStructured', () => {
  it('returns the typed value of the tool call', () => {
    const content = [
      { type: 'text' },
      { type: 'tool_use', name: 'post_draft', input: valid },
    ];

    expect(parseStructured(content, 'post_draft', Draft)).toEqual(valid);
  });

  it('raises LlmParseError with the zod issues for an invalid input', () => {
    const content = [
      { type: 'tool_use', name: 'post_draft', input: { title: 'Tin', meta: { score: 'x' } } },
    ];

    const error = parseError(() => parseStructured(content, 'post_draft', Draft));

    expect(error.issues.map((issue) => issue.path.join('.'))).toEqual(['meta.score', 'meta.tags']);
  });

  it.each([
    ['only text', [{ type: 'text' }]],
    ['another tool', [{ type: 'tool_use', name: 'other', input: valid }]],
  ])('raises LlmParseError for a reply with %s', (_label, content) => {
    const error = parseError(() => parseStructured(content, 'post_draft', Draft));

    expect(error.message).toContain('no tool_use block');
    expect(error.issues).toEqual([]);
  });
});
