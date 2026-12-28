-- API entry audit (Section 2). Run AFTER 20270103000100 and BEFORE deploying the matching Worker. Nothing is dropped.

-- A transcription job remembers what it took from the day's allowance, so that a failure on our side gives it back.
alter table public.jobs add column spend_id uuid;

-- Retry no longer resets `attempts`: the number fences late writes, so it may only grow. The budget of one request is
-- attempts - attempt_base.
alter table public.exports add column attempt_base integer not null default 0 check (attempt_base >= 0);
grant select (attempt_base) on public.exports to authenticated;

-- What counts towards the storage quota, in one place.
create function public.storage_used(p_owner uuid) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select (
    coalesce((select sum(size_bytes + derived_bytes) from public.assets where owner_id = p_owner
      and (status <> 'failed' or error in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout'))), 0)
    + coalesce((select sum(video_bytes) from public.exports
      where owner_id = p_owner and status = 'done' and files_removed_at is null), 0)
  )::bigint;
$$;

create or replace function public.reserve_asset(
  p_project uuid, p_owner uuid, p_filename text, p_content_type text, p_size bigint, p_ext text, p_kind text,
  p_max_bytes bigint, p_max_assets integer
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.assets;
begin
  perform pg_advisory_xact_lock(hashtextextended('assets:' || p_owner::text, 0));
  if public.storage_used(p_owner) + p_size > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  if (select count(*) from public.assets where project_id = p_project) >= p_max_assets then
    return jsonb_build_object('code', 'too_many_assets');
  end if;
  insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, kind)
    values (p_project, p_owner, p_filename, p_content_type, p_size, p_ext, p_kind) returning * into a;
  return jsonb_build_object('code', 'ok', 'asset', to_jsonb(a));
end $$;

-- The person deletes one finished or failed export. The row stays (saved post results hang on it); its files go, and
-- with them the project copy, by the same rule as prune_exports().
create function public.remove_export(p_id uuid, p_owner uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.exports;
begin
  update public.exports set files_removed_at = now(),
      document = case when status = 'failed' or ratio <> '9:16' or results_meta is not null
        then '{"schemaVersion":0}'::jsonb else document end
    where id = p_id and owner_id = p_owner and status in ('done', 'failed') and files_removed_at is null
    returning * into r;
  if not found then return false; end if;
  perform public.queue_storage_deletion(format('u/%s/%s/exports/%s/', r.owner_id, r.project_id, r.id));
  return true;
end $$;

revoke all on function public.storage_used(uuid) from public, anon, authenticated;
revoke all on function public.remove_export(uuid, uuid) from public, anon, authenticated;
grant execute on function public.storage_used(uuid) to service_role;
grant execute on function public.remove_export(uuid, uuid) to service_role;
