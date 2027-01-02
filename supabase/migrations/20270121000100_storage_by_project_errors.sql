-- Storage access, round 5. Safe to run before or after deploying: nothing but this function changes.

-- The per-project list kept its own copy of the failures that keep their file, without `unavailable`, so it left out
-- clips that the total counted. It now asks asset_error_passes(), as storage_used does.
create or replace function public.storage_by_project(p_owner uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('projectId', project_id, 'bytes', bytes)), '[]'::jsonb) from (
    select project_id, sum(bytes)::bigint as bytes from (
      select project_id, size_bytes + case when derived_bytes = 0 and status in ('uploading', 'uploaded', 'processing')
          then size_bytes / 4 else derived_bytes end as bytes from public.assets where owner_id = p_owner
        and (status <> 'failed' or public.asset_error_passes(error))
      union all
      select project_id, case when status = 'done' then coalesce(video_bytes, 0) else reserved_bytes end from public.exports
        where owner_id = p_owner and status in ('queued', 'running', 'done') and files_removed_at is null
    ) held group by project_id
  ) per_project;
$$;
