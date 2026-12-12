-- Analytics state. Names are never schema-qualified: search_path decides where they live.

-- One row per page and local day: that day's page metrics.
create table page_snapshots (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  snapshot_date date not null,
  metrics jsonb not null,
  unsupported text[] not null default '{}',
  collected_at timestamptz not null default now(),
  unique (page_id, snapshot_date)
);

-- The weekly analyst's playbooks. A version is immutable: rows are never updated or deleted.
create table playbooks (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  version int not null check (version >= 1),
  content jsonb not null,
  model text not null,
  prompt_version text not null,
  run_id text,
  based_on jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (page_id, version)
);
