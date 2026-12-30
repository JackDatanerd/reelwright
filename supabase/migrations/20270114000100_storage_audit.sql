-- Storage audit (Section 3). Run this BEFORE deploying the Worker that goes with it.
--   1. prune_exports deleted the only kept video of a shape after its newer twin was deleted by the person.
--   2. A single-piece upload link outlives a delete: the bytes stay counted until it has expired.
--   3. Unfinished multipart uploads are aborted when their file record goes (also by deleting a project or account).
--   4. Uploads and exports reserve room for what will be made from them.
--   5. Files in storage that no record claims can be found (and, when switched on, removed).

-- 1) A newer video only replaces an older one while the newer one still has its files.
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
          and x.status = 'done' and x.finished_at < p_superseded_before and x.files_removed_at is null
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

-- 2 and 3)
alter table public.assets add column if not exists link_until timestamptz;
alter table public.storage_deletions add column if not exists upload_key text;
alter table public.storage_deletions add column if not exists upload_id text;

create table public.storage_holds (
  id bigint generated always as identity primary key,
  owner_id uuid not null,
  bytes bigint not null check (bytes >= 0),
  until timestamptz not null
);
create index storage_holds_owner_idx on public.storage_holds (owner_id, until);
alter table public.storage_holds enable row level security;
revoke all on public.storage_holds from anon, authenticated;
grant all on public.storage_holds to service_role;

create or replace function public.assets_queue_deletion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  prefix text := format('u/%s/%s/%s/', old.owner_id, old.project_id, old.id);
  given_up boolean := old.status = 'failed' and coalesce(old.error, '') not in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout');
begin
  perform public.queue_storage_deletion(prefix);
  -- Parts of an unfinished upload are not objects: deleting the folder does not remove them.
  if old.status = 'uploading' and old.upload_id is not null then
    insert into public.storage_deletions (prefix, upload_key, upload_id)
      values (prefix, prefix || 'original.' || old.ext, old.upload_id);
  end if;
  -- A single-piece link that is still good can write the file again: keep its size counted until then, and look again.
  if old.link_until is not null and old.link_until > now() and not (tg_op = 'DELETE' and given_up) then
    delete from public.storage_holds where owner_id = old.owner_id and until <= now();
    insert into public.storage_holds (owner_id, bytes, until) values (old.owner_id, old.size_bytes, old.link_until);
    insert into public.storage_deletions (prefix, not_before) values (prefix, old.link_until + interval '5 minutes');
  end if;
  return null;
end $$;

-- 4)
alter table public.exports add column if not exists reserved_bytes bigint not null default 0;

create or replace function public.storage_used(p_owner uuid) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select (
    -- A file not yet processed counts a quarter more, for the preview, sound and waveform made from it.
    coalesce((select sum(size_bytes + case when derived_bytes = 0 and status in ('uploading', 'uploaded', 'processing')
        then size_bytes / 4 else derived_bytes end) from public.assets where owner_id = p_owner
      and (status <> 'failed' or error in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout'))), 0)
    + coalesce((select sum(case when status = 'done' then coalesce(video_bytes, 0) else reserved_bytes end) from public.exports
      where owner_id = p_owner and status in ('queued', 'running', 'done') and files_removed_at is null), 0)
    + coalesce((select sum(bytes) from public.storage_holds where owner_id = p_owner and until > now()), 0)
  )::bigint;
$$;

create or replace function public.reserve_asset(
  p_project uuid, p_owner uuid, p_filename text, p_content_type text, p_size bigint, p_ext text, p_kind text,
  p_max_bytes bigint, p_max_assets integer
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.assets;
begin
  perform pg_advisory_xact_lock(hashtextextended('assets:' || p_owner::text, 0));
  if public.storage_used(p_owner) + p_size + p_size / 4 > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  if (select count(*) from public.assets where project_id = p_project) >= p_max_assets then
    return jsonb_build_object('code', 'too_many_assets');
  end if;
  insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, kind)
    values (p_project, p_owner, p_filename, p_content_type, p_size, p_ext, p_kind) returning * into a;
  return jsonb_build_object('code', 'ok', 'asset', to_jsonb(a));
end $$;

-- A new export, with room set aside for its video. "live": the project already has one waiting or running.
create function public.create_export(
  p_project uuid, p_owner uuid, p_doc_version integer, p_document jsonb, p_ratio text, p_opening text, p_spend uuid,
  p_bytes bigint, p_max_bytes bigint
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.exports;
begin
  perform pg_advisory_xact_lock(hashtextextended('assets:' || p_owner::text, 0));
  -- Asked first: the one that is running holds room of its own, and "wait for it" is the true answer, not "no room".
  if exists (select 1 from public.exports where project_id = p_project and status in ('queued', 'running')) then
    return jsonb_build_object('code', 'live');
  end if;
  if public.storage_used(p_owner) + p_bytes > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  begin
    insert into public.exports (project_id, owner_id, doc_version, document, ratio, opening, spend_id, reserved_bytes)
      values (p_project, p_owner, p_doc_version, p_document, p_ratio, p_opening, p_spend, p_bytes) returning * into e;
  exception when unique_violation then
    return jsonb_build_object('code', 'live');
  end;
  return jsonb_build_object('code', 'ok', 'export', to_jsonb(e));
end $$;

-- A failed export queued again. "live": it moved, or the project has another one waiting or running.
create function public.requeue_export(p_id uuid, p_attempts integer, p_spend uuid, p_bytes bigint, p_max_bytes bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.exports; owner uuid; project uuid;
begin
  select owner_id, project_id into owner, project from public.exports where id = p_id;
  if owner is null then return jsonb_build_object('code', 'live'); end if;
  perform pg_advisory_xact_lock(hashtextextended('assets:' || owner::text, 0));
  if exists (select 1 from public.exports where project_id = project and status in ('queued', 'running')) then
    return jsonb_build_object('code', 'live');
  end if;
  if public.storage_used(owner) + p_bytes > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  begin
    update public.exports set status = 'queued', error = null, attempt_base = p_attempts, started_at = null,
        finished_at = null, spend_id = p_spend, refused = 0, reserved_bytes = p_bytes
      where id = p_id and status = 'failed' and attempts = p_attempts and files_removed_at is null returning * into e;
  exception when unique_violation then
    return jsonb_build_object('code', 'live');
  end;
  if e.id is null then return jsonb_build_object('code', 'live'); end if;
  return jsonb_build_object('code', 'ok', 'export', to_jsonb(e));
end $$;

-- 5) Where the bucket scan got to.
create table public.sweep_state (name text primary key, cursor text not null default '');
alter table public.sweep_state enable row level security;
revoke all on public.sweep_state from anon, authenticated;
grant all on public.sweep_state to service_role;

-- Which of these storage folders no record claims. With p_delete they are queued for removal.
create function public.orphan_prefixes(p_prefixes text[], p_delete boolean) returns text[]
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  found_ text[];
begin
  -- A database with no files in it at all is far more likely the wrong database than a bucket full of leftovers.
  if not exists (select 1 from public.assets) then return '{}'; end if;
  with c as (
    select distinct p, string_to_array(p, '/') as s from unnest(p_prefixes) p
    where p ~ ('^u/' || u || '/' || u || '/(exports/)?' || u || '/$')
  )
  select coalesce(array_agg(c.p), '{}') into found_ from c
  where not exists (select 1 from public.storage_deletions d where d.prefix = c.p)
    and case when c.s[4] = 'exports'
      then not exists (select 1 from public.exports e where e.id = c.s[5]::uuid and e.owner_id = c.s[2]::uuid
        and e.project_id = c.s[3]::uuid and e.files_removed_at is null)
      else not exists (select 1 from public.assets a where a.id = c.s[4]::uuid and a.owner_id = c.s[2]::uuid
        and a.project_id = c.s[3]::uuid)
    end;
  if p_delete then
    insert into public.storage_deletions (prefix) select unnest(found_);
  end if;
  return found_;
end $$;

revoke all on function public.create_export(uuid, uuid, integer, jsonb, text, text, uuid, bigint, bigint) from public, anon, authenticated;
revoke all on function public.requeue_export(uuid, integer, uuid, bigint, bigint) from public, anon, authenticated;
revoke all on function public.orphan_prefixes(text[], boolean) from public, anon, authenticated;
grant execute on function public.create_export(uuid, uuid, integer, jsonb, text, text, uuid, bigint, bigint) to service_role;
grant execute on function public.requeue_export(uuid, integer, uuid, bigint, bigint) to service_role;
grant execute on function public.orphan_prefixes(text[], boolean) to service_role;
