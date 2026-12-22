-- Reelwright Session 4: accounts, projects, assets, jobs.
-- Run by the owner (supabase db push, or paste into the SQL editor). Safe to read first; nothing here drops data.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_owner_idx on public.projects (owner_id, created_at desc);

create table public.assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  filename text not null check (char_length(filename) between 1 and 255),
  content_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  status text not null default 'uploading'
    check (status in ('uploading', 'uploaded', 'processing', 'ready', 'failed')),
  -- Object keys are NOT stored here: they are always derived from (owner_id, project_id, id, ext)
  -- by packages/media, so a bad row can never point at another user's file.
  ext text not null check (ext in ('mp4', 'mov', 'webm')),
  duration_ms integer,
  width integer,
  height integer,
  fps numeric(8, 3),
  has_audio boolean,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index assets_project_idx on public.assets (project_id, created_at);
create index assets_owner_idx on public.assets (owner_id);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references public.assets (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('process_media')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index jobs_asset_idx on public.jobs (asset_id);
-- At most one live job per asset and kind: makes "complete upload" idempotent.
create unique index jobs_one_live_per_asset on public.jobs (asset_id, kind) where status in ('queued', 'running');

-- Keep asset.owner_id honest even for service-role inserts.
create function public.assets_check_owner() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.projects p where p.id = new.project_id and p.owner_id = new.owner_id) then
    raise exception 'asset owner must equal project owner';
  end if;
  return new;
end $$;
create trigger assets_check_owner before insert or update of project_id, owner_id on public.assets
  for each row execute function public.assets_check_owner();

create function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger projects_touch before update on public.projects for each row execute function public.touch_updated_at();
create trigger assets_touch before update on public.assets for each row execute function public.touch_updated_at();

-- A profile row per new sign-up.
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin insert into public.profiles (id) values (new.id) on conflict do nothing; return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Row-level security. Default deny; policies below are the whole access model.
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.assets enable row level security;
alter table public.jobs enable row level security;
alter table public.profiles force row level security;
alter table public.projects force row level security;
alter table public.assets force row level security;
alter table public.jobs force row level security;

create policy profiles_select_own on public.profiles for select to authenticated using (id = auth.uid());

-- Projects: the owner has full CRUD directly from the browser.
create policy projects_select_own on public.projects for select to authenticated using (owner_id = auth.uid());
create policy projects_insert_own on public.projects for insert to authenticated with check (owner_id = auth.uid());
create policy projects_update_own on public.projects for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy projects_delete_own on public.projects for delete to authenticated using (owner_id = auth.uid());

-- Assets and jobs: owners can only READ. Every write goes through the Worker (service role) after it
-- checks limits and ownership, so a user cannot forge status, sizes or point rows anywhere else.
create policy assets_select_own on public.assets for select to authenticated using (owner_id = auth.uid());
create policy jobs_select_own on public.jobs for select to authenticated using (owner_id = auth.uid());

-- Table privileges: anon gets nothing at all; authenticated gets only what the policies describe.
revoke all on public.profiles, public.projects, public.assets, public.jobs from anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.projects to authenticated;
grant select on public.assets, public.jobs to authenticated;
grant all on public.profiles, public.projects, public.assets, public.jobs to service_role;
