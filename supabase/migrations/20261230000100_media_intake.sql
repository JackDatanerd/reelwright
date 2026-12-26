-- Media intake: a clip that failed for a reason that may pass keeps its file, so it can be tried again.
-- Run by the owner AFTER 20261229000100 and BEFORE deploying the matching Worker. No table, column or row is dropped.

-- The files of a failed asset are removed only when the file itself is at fault. The list of passing reasons is
-- TRANSIENT_JOB_ERRORS in packages/media.
drop trigger assets_failed on public.assets;
create trigger assets_failed after update of status on public.assets for each row
  when (new.status = 'failed' and old.status is distinct from 'failed'
        and coalesce(new.error, '') not in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout'))
  execute function public.assets_queue_deletion();

-- A file that is kept is still stored, so it still counts against the quota.
create or replace function public.reserve_asset(
  p_project uuid, p_owner uuid, p_filename text, p_content_type text, p_size bigint, p_ext text, p_kind text,
  p_max_bytes bigint, p_max_assets integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.assets;
begin
  perform pg_advisory_xact_lock(hashtextextended('assets:' || p_owner::text, 0));
  if (select coalesce(sum(size_bytes), 0) from public.assets where owner_id = p_owner
        and (status <> 'failed' or error in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout'))) + p_size > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  if (select count(*) from public.assets where project_id = p_project) >= p_max_assets then
    return jsonb_build_object('code', 'too_many_assets');
  end if;
  insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, kind)
    values (p_project, p_owner, p_filename, p_content_type, p_size, p_ext, p_kind) returning * into a;
  return jsonb_build_object('code', 'ok', 'asset', to_jsonb(a));
end $$;

-- Retries cost compute, so they have a daily limit of their own.
alter table public.usage_events drop constraint usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check check (kind in ('transcribe_ms', 'faces', 'export', 'retry'));
