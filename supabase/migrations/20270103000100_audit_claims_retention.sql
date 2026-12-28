-- Audit of section 1 (database and access rules), round 1.
-- Run by the owner AFTER 20270102000100 and BEFORE deploying the matching Worker. No table, column or row is dropped.
-- Until this has run, no background job can finish: the Worker claims work through claim_job() and claim_export().

-- 1) Claiming a job or an export. It was a filtered update through the API with an `or=` condition. The API applies
--    that condition again to the row it returns, which no longer matches once claimed: the claim was made and the
--    Worker was told it had failed, so nothing was ever processed. A function answers from the update itself.
create function public.claim_job(p_id uuid, p_attempts integer, p_lease_before timestamptz, p_started_at timestamptz)
returns boolean language plpgsql set search_path = '' as $$
begin
  update public.jobs set status = 'running', attempts = p_attempts + 1, started_at = p_started_at
  where id = p_id and attempts = p_attempts
    and (status = 'queued' or (status = 'running' and touched_at < p_lease_before));
  return found;
end $$;
revoke all on function public.claim_job(uuid, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_job(uuid, integer, timestamptz, timestamptz) to service_role;

create function public.claim_export(p_id uuid, p_attempts integer, p_lease_before timestamptz, p_started_at timestamptz)
returns boolean language plpgsql set search_path = '' as $$
begin
  update public.exports set status = 'running', attempts = p_attempts + 1, started_at = p_started_at
  where id = p_id and attempts = p_attempts
    and (status = 'queued' or (status = 'running' and touched_at < p_lease_before));
  return found;
end $$;
revoke all on function public.claim_export(uuid, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_export(uuid, integer, timestamptz, timestamptz) to service_role;

-- 2) What a post result needs from an export, kept small, so that the full project copy can go with the files.
--    Written by the Worker when the video is ready. No grant: the owner's browser never reads it.
alter table public.exports add column results_meta jsonb
  check (results_meta is null or (jsonb_typeof(results_meta) = 'object' and octet_length(results_meta::text) <= 4000));

-- 3) Old export files. "Newer" now means made later AND ready later: an older export tried again and finished last
--    was removed by the next sweep, minutes after the person asked for it.
--    With the files goes the project copy (`document`), when nothing can read it again: a failed export is not tried
--    again, only 9:16 videos take results, and a video with results_meta has what results need.
create or replace function public.prune_exports(p_superseded_before timestamptz, p_failed_before timestamptz, p_limit integer)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  with due as (
    select e.id from public.exports e
    where e.files_removed_at is null and (
      (e.status = 'done' and exists (
        select 1 from public.exports x
        where x.project_id = e.project_id and x.ratio = e.ratio and x.opening is not distinct from e.opening
          and x.status = 'done' and x.finished_at < p_superseded_before
          and (x.created_at, x.id) > (e.created_at, e.id)
          and x.finished_at >= coalesce(e.finished_at, e.created_at)))
      or (e.status = 'failed' and coalesce(e.finished_at, e.created_at) < p_failed_before))
    order by e.created_at
    limit p_limit
    for update skip locked
  ), marked as (
    update public.exports m set files_removed_at = now(),
      document = case when m.status = 'failed' or m.ratio <> '9:16' or m.results_meta is not null
        then '{"schemaVersion":0}'::jsonb else m.document end
    from due where m.id = due.id
    returning m.owner_id, m.project_id, m.id
  )
  insert into public.storage_deletions (prefix)
    select format('u/%s/%s/exports/%s/', owner_id, project_id, id) from marked;
  get diagnostics n = row_count;
  return n;
end $$;

-- Rows whose files went before this migration.
update public.exports set document = '{"schemaVersion":0}'::jsonb
  where files_removed_at is not null and (status = 'failed' or ratio <> '9:16');

-- 4) A cost record for every paid transcription. It was written when a transcript was stored, so a call that was paid
--    for and found no speech left none. The Worker now writes it when the provider answers.
drop trigger transcripts_meter on public.transcripts;
drop function public.transcripts_meter();

-- 5) A saved project can never name a clip that does not exist. A save checked the clips and then wrote; a delete
--    read the project and then deleted; between them neither saw the other. Both now lock the clip.
-- The clips a saved project names: the same places as documentAssetIds() in packages/core/src/document.ts. A new
-- place there must be added here. (Each list is walked directly: a search of the whole document took a second on
-- the largest one, on every save.)
create function public.document_asset_ids(p_document jsonb) returns text[] language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct id), '{}') from (
    select item ->> 'assetId' as id
    from unnest(array['tokens', 'sequence', 'overlays', 'sfx']) as list,
      lateral jsonb_array_elements(case when jsonb_typeof(p_document -> 'project' -> list) = 'array' then p_document -> 'project' -> list else '[]'::jsonb end) as item
    union all select p_document #>> '{project,music,assetId}'
    union all select p_document #>> '{project,publish,cover,assetId}'
  ) named where id is not null
$$;
revoke all on function public.document_asset_ids(jsonb) from public, anon, authenticated;
grant execute on function public.document_asset_ids(jsonb) to service_role;

create function public.project_documents_assets() returns trigger language plpgsql set search_path = '' as $$
declare wanted text[]; held integer;
begin
  wanted := public.document_asset_ids(new.document);
  select count(*) into held from (
    select a.id from public.assets a where a.project_id = new.project_id and a.id::text = any (wanted) for key share
  ) locked;
  if held < cardinality(wanted) then
    raise exception 'unknown_asset' using errcode = 'foreign_key_violation';
  end if;
  return new;
end $$;
create trigger project_documents_assets before insert or update of document on public.project_documents
  for each row execute function public.project_documents_assets();

create function public.delete_asset(p_asset uuid) returns text language plpgsql set search_path = '' as $$
declare v_project uuid;
begin
  -- Waits for any save that is writing this clip's id; the next statement then sees what it wrote.
  select project_id into v_project from public.assets where id = p_asset for update;
  if not found then return 'deleted'; end if;
  if exists (
    select 1 from public.project_documents d
    where d.project_id = v_project and p_asset::text = any (public.document_asset_ids(d.document))
  ) then return 'in_use'; end if;
  delete from public.assets where id = p_asset;
  return 'deleted';
end $$;
revoke all on function public.delete_asset(uuid) from public, anon, authenticated;
grant execute on function public.delete_asset(uuid) to service_role;

-- 6) The cap counted another person's projects before row-level security refused a forged owner_id, which told the
--    caller whether that person had reached it.
create or replace function public.projects_cap() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (select auth.uid()) is not null and new.owner_id is distinct from (select auth.uid()) then
    return new; -- row-level security refuses it next
  end if;
  perform pg_advisory_xact_lock(hashtextextended('projects:' || new.owner_id::text, 0));
  if (select count(*) from public.projects where owner_id = new.owner_id) >= 100 then
    raise exception 'too_many_projects';
  end if;
  return new;
end $$;

-- 7) Temporary tables are searched first unless a search path says otherwise. Say so.
alter function public.handle_new_user() set search_path = public, pg_temp;
alter function public.assets_queue_deletion() set search_path = public, pg_temp;
alter function public.exports_queue_deletion() set search_path = public, pg_temp;
alter function public.queue_storage_deletion(text) set search_path = public, pg_temp;
alter function public.reserve_asset(uuid, uuid, text, text, bigint, text, text, bigint, integer) set search_path = public, pg_temp;
alter function public.spend(uuid, text, bigint, bigint) set search_path = public, pg_temp;

-- 8) The sweeper's questions, which had no index to use.
create index assets_uploaded_idx on public.assets (updated_at) where status = 'uploaded';
create index assets_uploading_idx on public.assets (created_at) where status = 'uploading';
create index exports_retention_idx on public.exports (created_at) where files_removed_at is null and status in ('done', 'failed');
create index usage_events_created_idx on public.usage_events (created_at);
