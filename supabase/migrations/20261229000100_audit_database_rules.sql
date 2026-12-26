-- Audit of section 1 (database and access rules): what 20261228000100_api_hardening.sql did not cover.
-- Run by the owner AFTER 20261228000100 and BEFORE deploying the matching Worker. No table, column or row is dropped.

-- 1) A job belongs to its asset's owner (every other child table already has this rule).
create function public.jobs_check_owner() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.assets a where a.id = new.asset_id and a.owner_id = new.owner_id) then
    raise exception 'job owner must equal asset owner';
  end if;
  return new;
end $$;
create trigger jobs_check_owner before insert or update of asset_id, owner_id on public.jobs
  for each row execute function public.jobs_check_owner();

-- 2) The browser writes a project's name (and owner_id, which row-level security pins to itself) and nothing else:
--    not the id, not the dates.
revoke insert, update on public.projects from authenticated;
grant insert (name, owner_id), update (name) on public.projects to authenticated;

-- 3) Cost records that survive deleting a clip or project (usage_events is for the daily limits and is pruned).
create table public.usage_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  kind text not null check (kind in ('transcribe', 'export')),
  duration_ms bigint not null check (duration_ms >= 0),
  created_at timestamptz not null default now()
);
create index usage_log_owner_idx on public.usage_log (owner_id, created_at desc);
create index usage_log_project_idx on public.usage_log (project_id);
alter table public.usage_log enable row level security;
alter table public.usage_log force row level security;
revoke all on public.usage_log from anon, authenticated;
grant all on public.usage_log to service_role;

create function public.transcripts_meter() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.usage_log (owner_id, project_id, kind, duration_ms) values (new.owner_id, new.project_id, 'transcribe', new.audio_ms);
  return new;
end $$;
create trigger transcripts_meter after insert on public.transcripts for each row execute function public.transcripts_meter();

create function public.exports_meter() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.usage_log (owner_id, project_id, kind, duration_ms) values (new.owner_id, new.project_id, 'export', coalesce(new.duration_ms, 0));
  return new;
end $$;
create trigger exports_meter after update of status on public.exports
  for each row when (new.status = 'done' and old.status <> 'done') execute function public.exports_meter();

-- 4) Media facts cannot be negative, and an extreme frame rate cannot overflow the column (which left a clip stuck).
alter table public.assets alter column fps type numeric(12, 3);
alter table public.assets add constraint assets_facts_check check (
  coalesce(duration_ms, 0) >= 0 and coalesce(width, 0) >= 0 and coalesce(height, 0) >= 0 and coalesce(fps, 0) >= 0);

-- 5) Unindexed foreign keys, and auth.uid() evaluated once per query instead of once per row.
create index jobs_owner_idx on public.jobs (owner_id);
create index transcripts_owner_idx on public.transcripts (owner_id);
create index project_documents_owner_idx on public.project_documents (owner_id);
create index command_log_project_idx on public.command_log (project_id);

alter table public.storage_deletions force row level security;

alter policy profiles_select_own on public.profiles using (id = (select auth.uid()));
alter policy projects_select_own on public.projects using (owner_id = (select auth.uid()));
alter policy projects_insert_own on public.projects with check (owner_id = (select auth.uid()));
alter policy projects_update_own on public.projects using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
alter policy projects_delete_own on public.projects using (owner_id = (select auth.uid()));
alter policy assets_select_own on public.assets using (owner_id = (select auth.uid()));
alter policy jobs_select_own on public.jobs using (owner_id = (select auth.uid()));
alter policy transcripts_select_own on public.transcripts using (owner_id = (select auth.uid()));
alter policy project_documents_select_own on public.project_documents using (owner_id = (select auth.uid()));
alter policy exports_select_own on public.exports using (owner_id = (select auth.uid()));
alter policy result_consent_select_own on public.result_consent using (owner_id = (select auth.uid()));
alter policy post_results_select_own on public.post_results using (owner_id = (select auth.uid()));
