-- Initial tables. Names are never schema-qualified: search_path decides where they live.

create table pages (
  id text primary key,
  fb_page_id text unique,
  name text not null,
  niche text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table page_state (
  page_id text primary key references pages (id),
  paused boolean not null default false,
  reason text,
  updated_at timestamptz not null default now()
);

create table sources (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  kind text not null check (kind in ('rss', 'sitemap', 'html')),
  url text not null,
  settings jsonb not null default '{}',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  unique (page_id, url)
);
create index sources_page_id_idx on sources (page_id);

create table articles (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  source_id bigint references sources (id),
  url text not null,
  canonical_url text not null,
  url_hash text not null,
  title text not null,
  author text,
  published_at timestamptz,
  date_unknown boolean not null default false,
  language text,
  body text not null,
  fingerprint text,
  triage jsonb,
  fetched_at timestamptz not null default now(),
  unique (page_id, url_hash)
);
create index articles_page_id_idx on articles (page_id);

create table briefs (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  article_ids bigint[] not null,
  slot_at timestamptz,
  content jsonb not null,
  status text not null,
  created_at timestamptz not null default now()
);
create index briefs_page_id_idx on briefs (page_id);

create table drafts (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  brief_id bigint not null references briefs (id),
  version int not null,
  text text not null,
  image_path text,
  status text not null,
  created_at timestamptz not null default now()
);
create index drafts_page_id_idx on drafts (page_id);

create table reviews (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  draft_id bigint not null references drafts (id),
  score numeric(4, 2) not null,
  issues jsonb not null default '[]',
  model text not null,
  created_at timestamptz not null default now()
);
create index reviews_page_id_idx on reviews (page_id);

create table posts (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  draft_id bigint references drafts (id),
  idempotency_key text not null unique,
  fb_post_id text,
  scheduled_at timestamptz,
  status text not null,
  permalink text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index posts_page_id_idx on posts (page_id);

-- "window" is a reserved word in Postgres, hence the quotes.
create table post_metrics (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  post_id bigint not null references posts (id),
  "window" text not null,
  metrics jsonb not null,
  collected_at timestamptz not null default now(),
  unique (post_id, "window")
);
create index post_metrics_page_id_idx on post_metrics (page_id);

-- page_id is null for global/run-level events.
create table events (
  id bigint generated always as identity primary key,
  page_id text references pages (id),
  run_id text,
  type text not null,
  stage text,
  payload jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index events_page_id_created_at_idx on events (page_id, created_at);
create index events_type_created_at_idx on events (type, created_at);
