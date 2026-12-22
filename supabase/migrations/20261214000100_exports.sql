-- Reelwright Session 8: exports.
-- Run by the owner AFTER 20261213000200_transcripts_documents.sql (supabase db push, or paste into the SQL editor).
-- Nothing here drops data or changes an existing table.

-- One row per export. It keeps a SNAPSHOT of the project document taken when the user pressed Export, so a retry
-- renders exactly what was asked for even if the project changed since. The Worker writes; the owner can only read.
-- Object keys are never stored: they come from (owner, project, export) ids, like everything else.
create table public.exports (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  error text,
  doc_version integer not null check (doc_version >= 0),
  document jsonb not null
    check (jsonb_typeof(document) = 'object' and document ? 'schemaVersion' and octet_length(document::text) <= 4000000),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),  -- for cost metering per exported minute (Session 11)
  video_bytes bigint check (video_bytes is null or video_bytes >= 0),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index exports_project_idx on public.exports (project_id, created_at desc);
create index exports_owner_idx on public.exports (owner_id);
-- At most one live export per project: pressing Export twice (or Retry next to a running export) cannot start two renders.
create unique index exports_one_live_per_project on public.exports (project_id) where status in ('queued', 'running');

-- Keep owner honest even for service-role inserts.
create function public.exports_check_owner() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.projects p where p.id = new.project_id and p.owner_id = new.owner_id) then
    raise exception 'export owner must equal project owner';
  end if;
  return new;
end $$;
create trigger exports_check_owner before insert or update of project_id, owner_id on public.exports
  for each row execute function public.exports_check_owner();

alter table public.exports enable row level security;
alter table public.exports force row level security;

create policy exports_select_own on public.exports for select to authenticated using (owner_id = auth.uid());

-- The browser may read the status columns only, not the document snapshot (it can fetch the document itself, but
-- there is no reason to send it with every poll). No insert, update or delete for users: every write is the Worker's.
revoke all on public.exports from anon, authenticated;
grant select (id, project_id, owner_id, status, attempts, error, doc_version, duration_ms, video_bytes, created_at, started_at, finished_at)
  on public.exports to authenticated;
grant all on public.exports to service_role;
