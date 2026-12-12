import type { PageId } from '../core/ids.js';
import type { SensitivityFlag, Timeliness } from '../ingest/types.js';

export const POST_FORMATS = ['news-brief', 'explainer', 'listicle', 'quote'] as const;
export const HOOK_STYLES = ['question', 'number', 'surprising-fact', 'quote', 'direct'] as const;
export const IMAGE_TEMPLATES = ['headline-card', 'quote-card'] as const;
export type PostFormat = (typeof POST_FORMATS)[number];
export type HookStyle = (typeof HOOK_STYLES)[number];
export type ImageTemplateId = (typeof IMAGE_TEMPLATES)[number];
export type BackgroundKind = 'solid' | 'gradient' | 'stock' | 'ai';

/** `key` is `YYYY-MM-DD#<n>` (n = 1..postsPerDay, local date). */
export interface Slot {
  key: string;
  at: Date;
  windowIndex: number;
}

export interface PlannableArticle {
  id: string;
  title: string;
  canonicalUrl: string;
  publishedAt: Date;
  fetchedAt: Date;
  relevance: number;
  timeliness: Timeliness;
  sensitivity: SensitivityFlag[];
  summary: string;
  body: string;
}

/** `passage` is an exact excerpt of the article body. */
export interface KeyFact {
  fact: string;
  passage: string;
}

export interface BriefContent {
  articleIds: string[];
  angle: string;
  headline: string;
  keyFacts: KeyFact[];
  hookStyle: HookStyle;
  format: PostFormat;
  imageTemplate: ImageTemplateId;
  background: BackgroundKind;
  experimentArm: string | null;
  timeliness: Timeliness;
  publishedAt: string;
  mustStateDate: boolean;
  publishedYear: number;
  sourceName: string;
  sourceUrl: string;
  promptVersion: string;
  model: string;
}

export interface Playbook {
  version: string | null;
  timelyShare: number;
  formats: PostFormat[];
  hookStyles: HookStyle[];
  imageTemplates: ImageTemplateId[];
  experiments: { name: string; arms: string[] }[];
  notes: string[];
}

export interface PlaybookProvider {
  latest(pageId: PageId): Promise<Playbook | null>;
}

export interface WriterOutput {
  text: string;
  hashtags: string[];
}

export const REVIEW_ISSUE_KINDS = [
  'ungrounded',
  'voice',
  'sensitivity',
  'misleading',
  'clickbait',
  'old-news-dating',
  'other',
] as const;

export interface ReviewIssue {
  kind: (typeof REVIEW_ISSUE_KINDS)[number];
  detail: string;
  blocking: boolean;
}

export interface ReviewResult {
  score: number;
  issues: ReviewIssue[];
  model: string;
  promptVersion: string;
}

export const GUARD_RULES = [
  'length',
  'banned',
  'links',
  'contact',
  'repetition',
  'old-news-year',
  'verbatim',
  'source-credit',
  'hashtags',
  'ai-label',
] as const;
export type GuardRule = (typeof GUARD_RULES)[number];

export interface GuardFinding {
  rule: GuardRule;
  detail: string;
}

export interface GuardReport {
  ok: boolean;
  findings: GuardFinding[];
}

export interface Attribution {
  author: string;
  authorUrl: string | null;
  sourceUrl: string;
  license: string;
  provider: string;
}

export interface BackgroundImage {
  bytes: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
  attribution: Attribution;
}

export interface StockBackgroundProvider {
  readonly name: string;
  find(query: string, size: { width: number; height: number }): Promise<BackgroundImage | null>;
}

export interface AiImage {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  provider: string;
  model: string;
}

export interface AiImageProvider {
  readonly name: string;
  generate(prompt: string, size: { width: number; height: number }): Promise<AiImage>;
}

export interface RenderedImage {
  path: string;
  width: number;
  height: number;
  bytes: number;
  template: ImageTemplateId | null;
  background: BackgroundKind;
  attribution: Attribution | null;
  aiGenerated: boolean;
}

export type SlotOutcome =
  | 'scheduled'
  | 'awaiting-approval'
  | 'dropped'
  | 'no-article'
  | 'paused'
  | 'waiting-batch'
  | 'publish-error';
