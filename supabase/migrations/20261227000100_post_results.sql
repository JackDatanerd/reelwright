-- Reelwright Session 29: results of posts, typed in by the owner, and the consent they depend on (SPEC 13.15).
-- Run by the owner (supabase db push, or paste into the SQL editor). Nothing here drops data or changes a table.

-- One row while consent is given. Deleting it (withdrawing) deletes every result, by the cascade below, and without
-- it no result can be stored: the database enforces that, not only the Worker.
create table public.result_consent (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  given_at timestamptz not null default now()
);

create table public.post_results (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.result_consent (owner_id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  export_id uuid not null references public.exports (id) on delete cascade,
  platform text not null check (platform in ('tiktok', 'reels', 'shorts')),
  -- What the video shows (core renderKey): the same video exported twice is still one post.
  render_key text not null check (length(render_key) between 1 and 100),
  posted_on date not null,
  views integer not null check (views >= 0),
  avg_watch_ms integer not null check (avg_watch_ms between 1 and 3600000),
  -- Numbers only (length, cuts per 10 s and so on). No words, names or file names.
  features jsonb not null check (jsonb_typeof(features) = 'object' and octet_length(features::text) <= 2000),
  updated_at timestamptz not null default now(),
  unique (project_id, platform, render_key)
);
create index post_results_owner_idx on public.post_results (owner_id, posted_on);
create index post_results_export_idx on public.post_results (export_id);

-- Keep owner honest even for service-role writes: the project and the export must both be the owner's.
create function public.post_results_check_owner() returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from public.exports e join public.projects p on p.id = e.project_id
    where e.id = new.export_id and e.project_id = new.project_id and e.owner_id = new.owner_id and p.owner_id = new.owner_id
  ) then
    raise exception 'result owner must own the project and its export';
  end if;
  return new;
end $$;
create trigger post_results_check_owner before insert or update on public.post_results
  for each row execute function public.post_results_check_owner();

alter table public.result_consent enable row level security;
alter table public.result_consent force row level security;
alter table public.post_results enable row level security;
alter table public.post_results force row level security;

create policy result_consent_select_own on public.result_consent for select to authenticated using (owner_id = auth.uid());
create policy post_results_select_own on public.post_results for select to authenticated using (owner_id = auth.uid());

-- The browser reads through the Worker with the user's token; every write is the Worker's.
revoke all on public.result_consent, public.post_results from anon, authenticated;
grant select on public.result_consent, public.post_results to authenticated;
grant all on public.result_consent, public.post_results to service_role;
