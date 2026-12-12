import { z } from 'zod';
import { SENSITIVITY_FLAGS } from '../../ingest/types.js';
import { HOOK_STYLES, POST_FORMATS } from '../../pipeline/types.js';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const time = z.string().regex(TIME_PATTERN, 'expected a time as HH:MM');

const httpUrl = z.url({ protocol: /^https?$/, error: 'expected an http(s) URL' });

const ARCHIVE_PLACEHOLDER = /\{(?:yyyy|mm|dd|page)\}/g;

const archiveUrl = z
  .string()
  .refine(
    (value) => value.search(ARCHIVE_PLACEHOLDER) !== -1,
    'expected at least one of {yyyy}, {mm}, {dd}, {page}',
  )
  .refine(
    (value) => httpUrl.safeParse(value.replace(ARCHIVE_PLACEHOLDER, '1')).success,
    'expected an http(s) URL',
  );

const sourceOptions = {
  enabled: z.boolean().default(true),
  maxItems: z.int().min(1).max(500).optional(),
};

const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rss'), url: httpUrl, ...sourceOptions }),
  z.strictObject({ kind: z.literal('sitemap'), url: httpUrl, ...sourceOptions }),
  z.strictObject({
    kind: z.literal('html'),
    url: httpUrl,
    selectors: z.strictObject({
      item: z.string(),
      link: z.string(),
      title: z.string().optional(),
      date: z.string().optional(),
    }),
    archiveUrl: archiveUrl.optional(),
    ...sourceOptions,
  }),
]);

export type SourceConfig = z.infer<typeof source>;

const postingWindow = z.strictObject({ start: time, end: time }).refine(
  // A malformed time is already reported on its own field.
  ({ start, end }) => !TIME_PATTERN.test(start) || !TIME_PATTERN.test(end) || start < end,
  { path: ['end'], message: 'end must be later than start' },
);

const hexColour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'expected a colour like #0B5FFF');

const PageContentSchema = z
  .strictObject({
    minChars: z.int().min(50).max(3000).default(300),
    maxChars: z.int().min(100).max(5000).default(1500),
    hashtags: z
      .strictObject({
        max: z.int().min(0).max(10).default(3),
        always: z.array(z.string()).default([]),
      })
      .prefault({}),
    links: z.enum(['none', 'source']).default('none'),
    timelyShare: z.number().min(0).max(1).default(0.6),
    formats: z.array(z.enum(POST_FORMATS)).default(() => [...POST_FORMATS]),
    hookStyles: z.array(z.enum(HOOK_STYLES)).default(() => [...HOOK_STYLES]),
    sensitivityAllowed: z.array(z.enum(SENSITIVITY_FLAGS)).default([]),
    branding: z
      .strictObject({
        primary: hexColour.default('#0B5FFF'),
        secondary: hexColour.default('#00C2A8'),
        text: hexColour.default('#FFFFFF'),
        handle: z.string().min(1).nullable().default(null),
      })
      .prefault({}),
  })
  .refine((content) => content.maxChars >= content.minChars, {
    path: ['maxChars'],
    message: 'maxChars must not be less than minChars',
  });

export type PageContentPolicy = z.infer<typeof PageContentSchema>;

const PageAnalyticsSchema = z.strictObject({
  objective: z.enum(['reach', 'engagement-rate', 'follower-growth']).optional(),
});

export type PageAnalyticsPolicy = z.infer<typeof PageAnalyticsSchema>;

export const PageProfileSchema =z.strictObject({
  facebookPageId: z.string().regex(/^\d+$/, 'expected digits only'),
  name: z.string().min(1),
  niche: z.string().min(1),
  language: z.literal('vi').default('vi'),
  persona: z.string(),
  voiceRules: z.array(z.string()).min(1),
  bannedTopics: z.array(z.string()).default([]),
  sources: z.array(source).min(1),
  postingWindows: z.array(postingWindow).min(1),
  postsPerDay: z.int().min(0).max(10),
  imageTemplates: z.array(z.string()).min(1),
  autoPublish: z.boolean().default(false),
  content: PageContentSchema.prefault({}),
  analytics: PageAnalyticsSchema.optional(),
});

export type PageProfile = z.infer<typeof PageProfileSchema>;
