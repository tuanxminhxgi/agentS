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

function numberIn(min: number, max: number, fallback: number) {
  return z.number().min(min).max(max).default(fallback);
}

function rateBreaker() {
  return z
    .strictObject({
      factor: numberIn(1, 20, 2),
      minDelta: numberIn(0, 1, 0.2),
      minSamples: intIn(1, 10_000, 20),
      maxRateWithoutBaseline: numberIn(0, 1, 0.7),
    })
    .prefault({});
}

const usdPerMTok = z.number().min(0);

export const WatchdogConfigSchema = z
  .strictObject({
    breakers: z
      .strictObject({
        reach: z
          .strictObject({
            metric: z.string().min(1).default('post_media_view'),
            metricsWindow: z.string().min(1).default('24h'),
            recentHours: intIn(12, 336, 72),
            baselineDays: intIn(7, 180, 28),
            minRecentPosts: intIn(1, 50, 3),
            minBaselinePosts: intIn(3, 500, 10),
            dropRatio: numberIn(0.01, 0.99, 0.3),
          })
          .prefault({}),
        graph: z
          .strictObject({
            windowHours: intIn(1, 168, 24),
            tripKinds: z.array(z.string().min(1)).default(['auth', 'permission', 'restricted']),
          })
          .prefault({}),
        negativeComments: z
          .strictObject({
            windowHours: intIn(1, 168, 24),
            baselineDays: intIn(1, 90, 14),
            minComments: intIn(1, 10_000, 20),
            minShare: numberIn(0, 1, 0.5),
            factor: numberIn(1, 20, 3),
          })
          .prefault({}),
        scheduling: z
          .strictObject({
            windowHours: intIn(1, 168, 24),
            maxFailures: intIn(1, 100, 3),
          })
          .prefault({}),
      })
      .prefault({}),
    global: z
      .strictObject({
        windowHours: intIn(1, 168, 24),
        baselineDays: intIn(1, 90, 14),
        reviewRejection: rateBreaker(),
        guardFailure: rateBreaker(),
      })
      .prefault({}),
    moderation: z
      .strictObject({
        enabled: z.boolean().default(true),
        lookbackDays: intIn(1, 30, 3),
        batchSize: intIn(1, 200, 50),
        maxCommentsPerPage: intIn(1, 5000, 500),
        maxHideAttempts: intIn(1, 10, 3),
      })
      .prefault({}),
    digest: z
      .strictObject({
        outputDir: z.string().min(1).default('reports/digest'),
        auditSampleShare: numberIn(0, 1, 0.05),
        bestWorstCount: intIn(0, 20, 3),
        hiddenCommentsListed: intIn(0, 200, 20),
        calibrationDays: intIn(1, 365, 30),
        prices: z
          .record(
            modelId,
            z.strictObject({
              inputPerMTok: usdPerMTok,
              outputPerMTok: usdPerMTok,
              cacheWritePerMTok: usdPerMTok,
              cacheReadPerMTok: usdPerMTok,
            }),
          )
          .default({}),
      })
      .prefault({}),
  })
  .prefault({});

export type WatchdogConfig = z.infer<typeof WatchdogConfigSchema>;

const RunnerConfigSchema = z
  .strictObject({
    concurrency: intIn(1, 16, 4),
    lockFile: z.string().min(1).nullable().default(null),
    schedule: z
      .strictObject({
        times: z
          .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM'))
          .min(1)
          .max(6)
          .default(['05:30']),
        unitName: z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,39}$/, 'expected a lower-case letter, then a-z, 0-9 or "-"')
          .default('agents-daily'),
      })
      .prefault({}),
  })
  .prefault({});

function metricNames(fallback: string[]) {
  return z
    .array(z.string().regex(/^[a-z0-9_]+$/, 'expected lower-case letters, digits or "_"'))
    .min(1)
    .default(fallback);
}

export const MetaConfigSchema = z
  .strictObject({
    graphApiVersion: z
      .string()
      .regex(/^v\d+\.\d+$/, 'expected a version like v24.0')
      .default('v24.0'),
    baseUrl: z
      .url({ protocol: /^https$/, error: 'expected an https URL' })
      .refine((url) => !url.endsWith('/'), 'must not end with "/"')
      .default('https://graph.facebook.com'),
    requestTimeoutMs: intIn(1000, 120_000, 30_000),
    schedule: z
      .strictObject({
        minLeadMinutes: intIn(1, 1440, 10),
        maxLeadDays: intIn(1, 180, 30),
        safetyMarginSeconds: intIn(0, 3600, 120),
      })
      .prefault({}),
    retry: z
      .strictObject({
        maxAttempts: intIn(1, 10, 4),
        baseDelayMs: intIn(10, 60_000, 1000),
        maxDelayMs: z.int().default(60_000),
      })
      .refine((retry) => retry.maxDelayMs >= retry.baseDelayMs, {
        path: ['maxDelayMs'],
        message: 'maxDelayMs must not be less than baseDelayMs',
      })
      .prefault({}),
    rateLimit: z
      .strictObject({
        slowDownAtPercent: intIn(1, 100, 75),
        stopAtPercent: intIn(1, 100, 95),
        slowDownMaxDelayMs: z.int().min(0).default(5000),
        stopWaitMs: z.int().min(0).default(60_000),
        maxWaitMs: z.int().min(0).default(300_000),
      })
      .refine((limit) => limit.slowDownAtPercent < limit.stopAtPercent, {
        path: ['slowDownAtPercent'],
        message: 'slowDownAtPercent must be less than stopAtPercent',
      })
      .prefault({}),
    photo: z.strictObject({ maxBytes: intIn(1, 10_000_000, 4_000_000) }).prefault({}),
    status: z.strictObject({ publishGraceMinutes: intIn(0, 1440, 15) }).prefault({}),
    insights: z
      .strictObject({
        postMetrics: metricNames([
          'post_media_view',
          'post_clicks',
          'post_reactions_by_type_total',
        ]),
        pageMetrics: metricNames(['page_media_view', 'page_post_engagements', 'page_follows']),
      })
      .prefault({}),
  })
  .prefault({});

export type MetaConfig = z.infer<typeof MetaConfigSchema>;

export const PipelineConfigSchema = z
  .strictObject({
    paused: z.boolean().default(false),
    planning: z
      .strictObject({
        minGapMinutes: intIn(15, 720, 90),
        minRelevance: intIn(0, 10, 6),
        timelyMaxAgeDays: intIn(1, 30, 3),
        datingAfterDays: intIn(1, 365, 7),
      })
      .prefault({}),
    review: z
      .strictObject({
        threshold: intIn(0, 10, 8),
        maxRewrites: intIn(0, 2, 2),
      })
      .prefault({}),
    batch: z
      .strictObject({
        pollIntervalMs: intIn(1000, 600_000, 30_000),
        maxWaitMinutes: intIn(1, 1440, 60),
      })
      .prefault({}),
    guards: z
      .strictObject({
        repetitionLookbackDays: intIn(1, 365, 30),
        repetitionMaxHamming: intIn(0, 16, 4),
        verbatimMaxWords: intIn(6, 50, 12),
        bannedWords: z.array(z.string().min(1)).default([]),
      })
      .prefault({}),
    image: z
      .strictObject({
        width: intIn(320, 2048, 1080),
        height: intIn(320, 2048, 1080),
        maxBytes: intIn(100_000, 4_000_000, 3_000_000),
        outputDir: z.string().min(1).default('data/images'),
        stock: z
          .strictObject({ provider: z.enum(['none', 'pexels', 'unsplash']).default('none') })
          .prefault({}),
        ai: z
          .strictObject({
            provider: z.enum(['none', 'fake']).default('none'),
            label: z.string().min(1).default('Ảnh minh họa được tạo bằng AI.'),
          })
          .prefault({}),
      })
      .prefault({}),
  })
  .prefault({});

export type PipelineConfig = z.infer<typeof PipelineConfigSchema>;

const metricName = z.string().regex(/^[a-z0-9_]+$/, 'expected lower-case letters, digits or "_"');

const analyticsWindow = z.enum(['24h', '7d']);

export const AnalyticsConfigSchema = z
  .strictObject({
    objective: z.enum(['reach', 'engagement-rate', 'follower-growth']).default('reach'),
    metrics: z
      .strictObject({
        reach: metricName.default('post_media_view'),
        engagement: z
          .array(metricName)
          .min(1)
          .default(['post_clicks', 'post_reactions_by_type_total']),
        followers: metricName.default('page_follows'),
      })
      .prefault({}),
    collect: z
      .strictObject({
        windows: z
          .array(analyticsWindow)
          .min(1)
          .refine((windows) => new Set(windows).size === windows.length, 'windows must be distinct')
          .default(['24h', '7d']),
        overdueAfterHours: intIn(1, 168, 6),
        maxPostAgeDays: intIn(8, 365, 30),
        maxPostsPerPage: intIn(1, 5000, 200),
        snapshotBackfillDays: intIn(1, 90, 7),
      })
      .prefault({}),
    aggregate: z
      .strictObject({
        window: analyticsWindow.default('7d'),
        lookbackDays: intIn(7, 365, 28),
        minSamples: intIn(2, 1000, 5),
      })
      .prefault({}),
    analyst: z
      .strictObject({
        enabled: z.boolean().default(true),
        intervalDays: intIn(1, 30, 7),
        minPosts: intIn(1, 1000, 10),
        maxExperiments: intIn(0, 5, 2),
      })
      .prefault({}),
  })
  .prefault({});

export type AnalyticsConfig = z.infer<typeof AnalyticsConfigSchema>;

// `prefault` (not `default`) so that an omitted section still gets its field defaults.
export const AppConfigSchema = z.strictObject({
  timezone: z.string().refine(isTimeZone, 'unknown time zone').default('Asia/Ho_Chi_Minh'),
  llm: z
    .strictObject({
      auth: z.enum(['api-key', 'claude-code']).default('claude-code'),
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
  watchdog: WatchdogConfigSchema,
  runner: RunnerConfigSchema,
  meta: MetaConfigSchema,
  pipeline: PipelineConfigSchema,
  analytics: AnalyticsConfigSchema,
});

export type AppConfig =z.infer<typeof AppConfigSchema>;
