// Mirrors src/db/migrations. bigint, bigint[] and numeric values come back from pg as strings.
// jsonb is written as a JSON string: pg would send a JS array as a Postgres array.
import type { ColumnType, Generated, GeneratedAlways } from 'kysely';

type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type UpdatedAt = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;

type OptionalText = ColumnType<string | null, string | null | undefined, string | null>;
type OptionalJson = ColumnType<unknown, string | null | undefined, string | null>;

export interface PagesTable {
  id: string;
  fb_page_id: string | null;
  name: string;
  niche: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface PageStateTable {
  page_id: string;
  paused: Generated<boolean>;
  reason: string | null;
  updated_at: UpdatedAt;
}

export interface SourcesTable {
  id: GeneratedAlways<string>;
  page_id: string;
  kind: 'rss' | 'sitemap' | 'html';
  url: string;
  settings: ColumnType<unknown, string | undefined, string>;
  enabled: Generated<boolean>;
  created_at: CreatedAt;
  etag: string | null;
  last_modified: string | null;
  last_fetched_at: NullableTimestamp;
  last_status: string | null;
  last_error: string | null;
}

export interface ArticlesTable {
  id: GeneratedAlways<string>;
  page_id: string;
  source_id: string | null;
  url: string;
  canonical_url: string;
  url_hash: string;
  title: string;
  author: string | null;
  published_at: NullableTimestamp;
  date_unknown: Generated<boolean>;
  language: string | null;
  body: string;
  fingerprint: string | null;
  triage: ColumnType<unknown, string | null | undefined, string | null>;
  fetched_at: CreatedAt;
  origin: Generated<'run' | 'backfill'>;
  triage_status: Generated<'pending' | 'done' | 'failed'>;
  triaged_at: NullableTimestamp;
  relevance: number | null;
  timeliness: 'timely' | 'evergreen' | null;
}

export interface IngestSeenTable {
  id: GeneratedAlways<string>;
  page_id: string;
  url_hash: string;
  url: string;
  outcome: 'inserted' | 'duplicate' | 'skipped';
  reason: string | null;
  article_id: string | null;
  created_at: CreatedAt;
}

export interface BriefsTable {
  id: GeneratedAlways<string>;
  page_id: string;
  article_ids: string[];
  slot_at: NullableTimestamp;
  content: ColumnType<unknown, string, string>;
  status: string;
  created_at: CreatedAt;
  slot_key: OptionalText;
  attributes: ColumnType<unknown, string | undefined, string>;
  dropped_reason: OptionalText;
  updated_at: UpdatedAt;
}

export interface DraftsTable {
  id: GeneratedAlways<string>;
  page_id: string;
  brief_id: string;
  version: number;
  text: string;
  image_path: string | null;
  status: string;
  created_at: CreatedAt;
  caption: OptionalText;
  hashtags: ColumnType<string[], string[] | undefined, string[]>;
  guard: OptionalJson;
  image: OptionalJson;
  prompt_version: OptionalText;
  model: OptionalText;
  fingerprint: OptionalText;
  updated_at: UpdatedAt;
}

export interface ReviewsTable {
  id: GeneratedAlways<string>;
  page_id: string;
  draft_id: string;
  score: ColumnType<string, number | string, number | string>;
  issues: ColumnType<unknown, string | undefined, string>;
  model: string;
  created_at: CreatedAt;
  prompt_version: OptionalText;
  passed: Generated<boolean>;
}

export interface PostsTable {
  id: GeneratedAlways<string>;
  page_id: string;
  draft_id: string | null;
  idempotency_key: string;
  fb_post_id: string | null;
  scheduled_at: NullableTimestamp;
  status: string;
  permalink: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface PostMetricsTable {
  id: GeneratedAlways<string>;
  page_id: string;
  post_id: string;
  window: string;
  metrics: ColumnType<unknown, string, string>;
  collected_at: CreatedAt;
}

export interface CommentModerationTable {
  id: GeneratedAlways<string>;
  page_id: string;
  post_id: string | null;
  fb_post_id: string;
  fb_comment_id: string;
  message: string;
  category: string;
  sentiment: string;
  action: Generated<string>;
  hide_attempts: Generated<number>;
  last_error: OptionalText;
  model: string;
  prompt_version: string;
  comment_created_at: ColumnType<Date, Date | string, never>;
  classified_at: CreatedAt;
  hidden_at: NullableTimestamp;
  updated_at: UpdatedAt;
}

export interface AuditScoresTable {
  id: GeneratedAlways<string>;
  page_id: string;
  post_id: string;
  score: number;
  note: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface PageSnapshotsTable {
  id: GeneratedAlways<string>;
  page_id: string;
  /** pg parses a `date` as local midnight: read it with `to_char`, not as this Date. */
  snapshot_date: ColumnType<Date, string, never>;
  metrics: ColumnType<unknown, string, never>;
  unsupported: ColumnType<string[], string[] | undefined, never>;
  collected_at: CreatedAt;
}

export interface PlaybooksTable {
  id: GeneratedAlways<string>;
  page_id: string;
  version: ColumnType<number, number, never>;
  content: ColumnType<unknown, string, never>;
  model: ColumnType<string, string, never>;
  prompt_version: ColumnType<string, string, never>;
  run_id: ColumnType<string | null, string | null | undefined, never>;
  based_on: ColumnType<unknown, string | undefined, never>;
  created_at: CreatedAt;
}

export interface EventsTable {
  id: GeneratedAlways<string>;
  page_id: string | null;
  run_id: string | null;
  type: string;
  stage: string | null;
  payload: ColumnType<unknown, string | undefined, string>;
  created_at: CreatedAt;
}

export interface Database {
  pages: PagesTable;
  page_state: PageStateTable;
  sources: SourcesTable;
  articles: ArticlesTable;
  briefs: BriefsTable;
  drafts: DraftsTable;
  reviews: ReviewsTable;
  posts: PostsTable;
  post_metrics: PostMetricsTable;
  events: EventsTable;
  ingest_seen: IngestSeenTable;
  comment_moderation: CommentModerationTable;
  audit_scores: AuditScoresTable;
  page_snapshots: PageSnapshotsTable;
  playbooks: PlaybooksTable;
}

/** Tables whose rows always belong to one page. `events` is left out: its page_id is nullable. */
export const PAGE_OWNED_TABLES = [
  'page_state',
  'sources',
  'articles',
  'briefs',
  'drafts',
  'reviews',
  'posts',
  'post_metrics',
  'ingest_seen',
  'comment_moderation',
  'audit_scores',
  'page_snapshots',
  'playbooks',
] as const;

export type PageOwnedTable = (typeof PAGE_OWNED_TABLES)[number];
