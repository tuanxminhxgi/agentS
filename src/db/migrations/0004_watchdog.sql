-- Watchdog state. Names are never schema-qualified: search_path decides where they live.

-- One row per classified comment: the unique (page, comment) means a comment is paid for once.
-- The text is kept so the owner can reverse a wrong hide. No author name or id is stored.
create table comment_moderation (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  post_id bigint references posts (id),
  fb_post_id text not null,
  fb_comment_id text not null,
  message text not null,
  category text not null check (category in ('spam-scam', 'abusive', 'normal')),
  sentiment text not null check (sentiment in ('negative', 'neutral', 'positive')),
  action text not null default 'none'
    check (action in ('none', 'pending-hide', 'hidden', 'hide-failed')),
  hide_attempts int not null default 0,
  last_error text,
  model text not null,
  prompt_version text not null,
  comment_created_at timestamptz not null,
  classified_at timestamptz not null default now(),
  hidden_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (page_id, fb_comment_id)
);
create index comment_moderation_page_id_classified_at_idx
  on comment_moderation (page_id, classified_at);

-- The owner's score of a sampled post: one per post, scoring again overwrites it.
create table audit_scores (
  id bigint generated always as identity primary key,
  page_id text not null references pages (id),
  post_id bigint not null unique references posts (id),
  score smallint not null check (score between 1 and 5),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index audit_scores_page_id_idx on audit_scores (page_id);
