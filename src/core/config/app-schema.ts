import { z } from 'zod';

const modelId = z.string().regex(/^claude-[a-z0-9-]+$/, 'expected a Claude model id (claude-...)');

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// `prefault` (not `default`) so that an omitted section still gets its field defaults.
export const AppConfigSchema = z.strictObject({
  timezone: z.string().refine(isTimeZone, 'unknown time zone').default('Asia/Ho_Chi_Minh'),
  llm: z
    .strictObject({
      auth: z.enum(['api-key', 'claude-code']).default('api-key'),
      defaultModel: modelId.default('claude-opus-5-5'),
      models: z.record(z.string(), modelId).default({}),
      maxTokens: z.int().min(256).max(64000).default(4096),
    })
    .prefault({}),
  log: z
    .strictObject({
      level: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    })
    .prefault({}),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;
