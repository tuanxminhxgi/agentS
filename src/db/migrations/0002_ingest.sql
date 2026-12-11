-- Ingestion state. Names are never schema-qualified: search_path decides where they live.

alter table sources
  add column etag text,
  add column last_modified text,
  add column last_fetched_at timestamptz,
  add column last_status text,
  add column last_error text;

alter table articles
  add column origin text not null default 'run' check (origin in ('run', 'backfill')),
  add column triage_status text not null default 'pending'
    check (triage_status in ('pending', 'done', 'failed')),
  add column triaged_at timestamptz,
  add column relevance smallint check (relevance between 0 and 10),
  add column timeliness text check (timeliness in ('timely', 'evergreen'));
create index articles_page_id_triage_status_idx on articles (page_id, triage_status);
create index articles_page_id_published_at_idx on articles (page_id, published_at);
create index articles_page_id_fetched_at_idx on articles (page_id, fetched_at);

-- Every candidate URL already handled, so that a later run does not fetch it again.
create table ingest_seen (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  url_hash text not null,
  url text not null,
  outcome text not null check (outcome in ('inserted', 'duplicate', 'skipped')),
  reason text,
  article_id bigint references articles (id),
  created_at timestamptz not null default now(),
  unique (page_id, url_hash)
);
create index ingest_seen_page_id_idx on ingest_seen (page_id);
