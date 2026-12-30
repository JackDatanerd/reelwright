-- Storage access, round 4. Run this BEFORE deploying the API Worker that uses it.

-- What the browser read from the file, so that choosing it again on another device continues the same upload.
alter table public.assets add column if not exists fingerprint text check (fingerprint ~ '^[0-9a-f]{64}$');

-- What each project keeps, counted the way storage_used counts it. (Space held for deleted files belongs to no project.)
create or replace function public.storage_by_project(p_owner uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('projectId', project_id, 'bytes', bytes)), '[]'::jsonb) from (
    select project_id, sum(bytes)::bigint as bytes from (
      select project_id, size_bytes + case when derived_bytes = 0 and status in ('uploading', 'uploaded', 'processing')
          then size_bytes / 4 else derived_bytes end as bytes from public.assets where owner_id = p_owner
        and (status <> 'failed' or error in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout'))
      union all
      select project_id, case when status = 'done' then coalesce(video_bytes, 0) else reserved_bytes end from public.exports
        where owner_id = p_owner and status in ('queued', 'running', 'done') and files_removed_at is null
    ) held group by project_id
  ) per_project;
$$;
revoke all on function public.storage_by_project(uuid) from public, anon, authenticated;
grant execute on function public.storage_by_project(uuid) to service_role;
