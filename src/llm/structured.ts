import { z } from 'zod';

import { LlmParseError } from './errors.js';

const SCHEMA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** The only place that turns a zod schema into the wire format of structured output. */
export function toToolDefinition(
  schemaName: string,
  schema: z.ZodType,
): { name: string; description: string; input_schema: Record<string, unknown> } {
  if (!SCHEMA_NAME_PATTERN.test(schemaName)) {
    throw new TypeError(`invalid schema name: ${JSON.stringify(schemaName)}`);
  }
  return {
    name: schemaName,
    description: `Return the result as ${schemaName}.`,
    input_schema: z.toJSONSchema(schema),
  };
}

export function parseStructured<T>(
  content: ReadonlyArray<{ type: string; name?: string; input?: unknown }>,
  schemaName: string,
  schema: z.ZodType<T>,
): T {
  const block = content.find((b) => b.type === 'tool_use' && b.name === schemaName);
  if (!block) {
    throw new LlmParseError(`reply has no tool_use block named ${schemaName}`);
  }
  const parsed = schema.safeParse(block.input);
  if (!parsed.success) {
    throw new LlmParseError(
      `reply does not match schema ${schemaName}: ${z.prettifyError(parsed.error)}`,
      parsed.error.issues,
    );
  }
  return parsed.data;
}
