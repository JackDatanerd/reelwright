-- Audit of section 3 (storage access): old export files are removed, and everything that stays is counted.
-- Run by the owner AFTER 20261230000100 and BEFORE deploying the matching Worker. No table, column or row is dropped.

-- What was made from an upload (proxy, audio, waveform). Clips processed before this migration stay at 0.
alter table public.assets add column derived_bytes bigint not null default 0 check (derived_bytes >= 0);

-- When an export's files were removed. The row stays: cost records and posted results refer to it.
alter table public.exports add column files_removed_at timestamptz;
grant select (files_removed_at) on public.exports to authenticated;

-- Removes the files of (a) a finished export once a newer one of the same project, shape and opening has been ready
-- since p_superseded_before, and (b) an export that failed before p_failed_before. The sweeper does the deleting.
-- One pass, unlike a deleted row: nothing is still writing here. An export marked here is never tried again (a
-- removal still waiting could take the new render's files), which is why a failed one is kept for a week first.
create function public.prune_exports(p_superseded_before timestamptz, p_failed_before timestamptz, p_limit integer)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with due as (
    select e.id from public.exports e
    where e.files_removed_at is null and (
      (e.status = 'done' and exists (
        select 1 from public.exports x
        where x.project_id = e.project_id and x.ratio = e.ratio and x.opening is not distinct from e.opening
          and x.status = 'done' and x.finished_at < p_superseded_before and (x.created_at, x.id) > (e.created_at, e.id)))
      or (e.status = 'failed' and coalesce(e.finished_at, e.created_at) < p_failed_before))
    order by e.created_at
    limit p_limit
    for update skip locked
  ), marked as (
    update public.exports m set files_removed_at = now() from due where m.id = due.id
    returning m.owner_id, m.project_id, m.id
  )
  insert into public.storage_deletions (prefix)
    select format('u/%s/%s/exports/%s/', owner_id, project_id, id) from marked;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.prune_exports(timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.prune_exports(timestamptz, timestamptz, integer) to service_role;

-- The quota counts what is stored: uploads, what was made from them, and finished videos.
create or replace function public.reserve_asset(
  p_project uuid, p_owner uuid, p_filename text, p_content_type text, p_size bigint, p_ext text, p_kind text,
  p_max_bytes bigint, p_max_assets integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.assets; used numeric;
begin
  perform pg_advisory_xact_lock(hashtextextended('assets:' || p_owner::text, 0));
  select coalesce(sum(size_bytes + derived_bytes), 0) into used from public.assets where owner_id = p_owner
    and (status <> 'failed' or error in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout'));
  used := used + (select coalesce(sum(video_bytes), 0) from public.exports
    where owner_id = p_owner and status = 'done' and files_removed_at is null);
  if used + p_size > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  if (select count(*) from public.assets where project_id = p_project) >= p_max_assets then
    return jsonb_build_object('code', 'too_many_assets');
  end if;
  insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, kind)
    values (p_project, p_owner, p_filename, p_content_type, p_size, p_ext, p_kind) returning * into a;
  return jsonb_build_object('code', 'ok', 'asset', to_jsonb(a));
end $$;
