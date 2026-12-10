import { z } from 'zod';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const time = z.string().regex(TIME_PATTERN, 'expected a time as HH:MM');

const httpUrl = z.url({ protocol: /^https?$/, error: 'expected an http(s) URL' });

const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rss'), url: httpUrl }),
  z.strictObject({ kind: z.literal('sitemap'), url: httpUrl }),
  z.strictObject({
    kind: z.literal('html'),
    url: httpUrl,
    selectors: z.strictObject({
      item: z.string(),
      link: z.string(),
      title: z.string().optional(),
      date: z.string().optional(),
    }),
  }),
]);

const postingWindow = z.strictObject({ start: time, end: time }).refine(
  // A malformed time is already reported on its own field.
  ({ start, end }) => !TIME_PATTERN.test(start) || !TIME_PATTERN.test(end) || start < end,
  { path: ['end'], message: 'end must be later than start' },
);

export const PageProfileSchema = z.strictObject({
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
});

export type PageProfile = z.infer<typeof PageProfileSchema>;
