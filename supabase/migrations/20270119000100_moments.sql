-- Moment finding: the parts of a long recording proposed as short videos.
-- Run by the owner (supabase db push, or paste into the SQL editor). Nothing here drops data.

-- The search is a paid model call, logged and limited like the command bar's.
alter table public.command_log drop constraint command_log_kind_check;
alter table public.command_log add constraint command_log_kind_check check (kind in ('command', 'voice', 'moments'));

-- The last search of each video, so that it is still there after a reload. A new search replaces it.
create table public.moments (
  asset_id uuid primary key references public.assets (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  length text not null check (length in ('short', 'medium', 'long')),
  items jsonb not null check (jsonb_typeof(items) = 'array' and pg_column_size(items) <= 65536),
  created_at timestamptz not null default now()
);
create index moments_project_idx on public.moments (project_id);
create index moments_owner_idx on public.moments (owner_id);

alter table public.moments enable row level security;
alter table public.moments force row level security;

-- No policy and no grant for users: only the Worker reads and writes this table.
revoke all on public.moments from anon, authenticated;
grant all on public.moments to service_role;
