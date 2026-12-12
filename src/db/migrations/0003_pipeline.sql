-- Pipeline state. Names are never schema-qualified: search_path decides where they live.
-- briefs, drafts and reviews are still empty when this runs, so the new constraints cannot fail on old rows.

-- One brief per (page, slot): a slot planned once is never planned again.
alter table briefs
  add column slot_key text,
  add column attributes jsonb not null default '{}',
  add column dropped_reason text,
  add column updated_at timestamptz not null default now(),
  add constraint briefs_status_check
    check (status in ('briefed', 'accepted', 'awaiting-approval', 'scheduled', 'dropped', 'no-article')),
  add constraint briefs_page_id_slot_key_key unique (page_id, slot_key);

-- Every version of a draft is kept, with its guard result and image.
alter table drafts
  add column caption text,
  add column hashtags text[] not null default '{}',
  add column guard jsonb,
  add column image jsonb,
  add column prompt_version text,
  add column model text,
  add column fingerprint text,
  add column updated_at timestamptz not null default now(),
  add constraint drafts_status_check
    check (status in ('pending-review', 'guard-failed', 'rejected', 'accepted')),
  add constraint drafts_brief_id_version_key unique (brief_id, version);

alter table reviews
  add column prompt_version text,
  add column passed boolean not null default false;
