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

function intIn(min: number, max: number, fallback: number) {
  return z.int().min(min).max(max).default(fallback);
}

export const IngestConfigSchema = z
  .strictObject({
    userAgent: z.string().min(1).max(200).default('Mozilla/5.0 (compatible; NewsReader/1.0)'),
    robotsAgent: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/, 'expected letters, digits, "_" or "-"')
      .default('NewsReader'),
    requestTimeoutMs: intIn(1000, 120_000, 15_000),
    domainDelayMs: intIn(500, 60_000, 3000),
    maxCrawlDelayMs: z.int().max(300_000).default(30_000),
    maxResponseBytes: intIn(100_000, 20_000_000, 5_000_000),
    maxRedirects: intIn(0, 10, 5),
    maxItemsPerSource: intIn(1, 500, 30),
    runLookbackDays: intIn(1, 30, 3),
    minTextChars: intIn(50, 5000, 400),
    dedupe: z
      .strictObject({
        shingleWords: intIn(2, 10, 4),
        maxHammingDistance: intIn(0, 16, 3),
        lookbackDays: intIn(1, 365, 30),
      })
      .prefault({}),
    triage: z
      .strictObject({
        enabled: z.boolean().default(true),
        maxBodyChars: intIn(500, 50_000, 8000),
        maxPerRun: intIn(1, 1000, 100),
      })
      .prefault({}),
    backfill: z
      .strictObject({
        maxRangeDays: intIn(1, 3660, 366),
        maxListingPages: intIn(1, 1000, 60),
        maxArticles: intIn(1, 5000, 200),
      })
      .prefault({}),
  })
  .refine((ingest) => ingest.maxCrawlDelayMs >= ingest.domainDelayMs, {
    path: ['maxCrawlDelayMs'],
    message: 'maxCrawlDelayMs must not be less than domainDelayMs',
  })
  .prefault({});

export type IngestConfig = z.infer<typeof IngestConfigSchema>;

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
  ingest: IngestConfigSchema,
});

export type AppConfig =z.infer<typeof AppConfigSchema>;
