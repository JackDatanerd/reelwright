-- Reelwright Session 5: transcripts and saved project documents.
-- Run by the owner AFTER 20261213000100_core_schema.sql (supabase db push, or paste into the SQL editor).
-- Nothing here drops data. It changes one existing constraint (jobs.kind now also allows 'transcribe').

-- 1) Jobs can now be transcription jobs. `params` holds the language choice; the queue message carries only the job id.
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('process_media', 'transcribe'));
alter table public.jobs add column params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object' and octet_length(params::text) <= 1000);
-- (jobs_one_live_per_asset already covers (asset_id, kind): one live transcription per asset, one live media job per asset.)

-- 2) One transcript per asset. The provider's raw response lives in R2 (key derived from ids, never stored here);
--    this row holds metadata and the tokens derived from it, so the browser can merge them into the project.
create table public.transcripts (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null unique references public.assets (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  model text not null,
  language text,                                   -- as reported by the provider
  main_language text,
  secondary_languages text[] not null default '{}',
  audio_ms integer not null check (audio_ms >= 0),  -- for cost metering (Session 11)
  word_count integer not null check (word_count >= 0),
  warnings jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  tokens jsonb not null check (jsonb_typeof(tokens) = 'array' and octet_length(tokens::text) <= 4000000),
  created_at timestamptz not null default now()
);
create index transcripts_project_idx on public.transcripts (project_id);

-- Keep owner and project honest even for service-role inserts.
create function public.transcripts_check_owner() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.assets a where a.id = new.asset_id and a.project_id = new.project_id and a.owner_id = new.owner_id) then
    raise exception 'transcript owner and project must match its asset';
  end if;
  return new;
end $$;
create trigger transcripts_check_owner before insert or update of asset_id, project_id, owner_id on public.transcripts
  for each row execute function public.transcripts_check_owner();

-- 3) One saved document per project, written ONLY by the Worker (service role) on behalf of the owner,
--    with a compare-and-set on `version` so two tabs cannot silently overwrite each other.
create table public.project_documents (
  project_id uuid primary key references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  version integer not null check (version >= 0),
  document jsonb not null
    check (jsonb_typeof(document) = 'object' and document ? 'schemaVersion' and octet_length(document::text) <= 4000000)
    -- the version column must equal the version inside the document, so the two can never drift apart
    check (case when (document #>> '{project,version}') ~ '^[0-9]{1,10}$' then (document #>> '{project,version}')::bigint = version else false end),
  updated_at timestamptz not null default now()
);

create function public.project_documents_guard() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.projects p where p.id = new.project_id and p.owner_id = new.owner_id) then
    raise exception 'document owner must equal project owner';
  end if;
  if tg_op = 'UPDATE' then
    if new.project_id <> old.project_id or new.owner_id <> old.owner_id then
      raise exception 'document project and owner cannot change';
    end if;
    if new.version <= old.version then
      raise exception 'document version must increase (% -> %)', old.version, new.version;
    end if;
  end if;
  new.updated_at = now();
  return new;
end $$;
create trigger project_documents_guard before insert or update on public.project_documents
  for each row execute function public.project_documents_guard();

-- 4) Row-level security, same model as Session 4: owners READ their own rows, every write goes through the Worker.
alter table public.transcripts enable row level security;
alter table public.project_documents enable row level security;
alter table public.transcripts force row level security;
alter table public.project_documents force row level security;

create policy transcripts_select_own on public.transcripts for select to authenticated using (owner_id = auth.uid());
create policy project_documents_select_own on public.project_documents for select to authenticated using (owner_id = auth.uid());

revoke all on public.transcripts, public.project_documents from anon, authenticated;
grant select on public.transcripts, public.project_documents to authenticated;
grant all on public.transcripts, public.project_documents to service_role;
