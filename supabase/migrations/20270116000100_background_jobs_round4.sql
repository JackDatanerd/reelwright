-- Audit of section 4 (background jobs), round 4.
-- Run by the owner AFTER 20270115000100 and BEFORE deploying the matching Worker. No table, column or row is dropped.

-- 1) A new passing reason, "unavailable": no container could be started, or contact with it was lost. A clip that
--    fails for it keeps its file and still counts against the quota. The list is TRANSIENT_JOB_ERRORS in packages/media,
--    and is now written in one place.
create function public.asset_error_passes(p_error text) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_error, '') in ('ffmpeg_failed', 'storage_failed', 'output_failed', 'timeout', 'unavailable')
$$;
revoke all on function public.asset_error_passes(text) from public, anon, authenticated;
grant execute on function public.asset_error_passes(text) to service_role;

drop trigger assets_failed on public.assets;
create trigger assets_failed after update of status on public.assets for each row
  when (new.status = 'failed' and old.status is distinct from 'failed' and not public.asset_error_passes(new.error))
  execute function public.assets_queue_deletion();

create or replace function public.assets_queue_deletion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  prefix text := format('u/%s/%s/%s/', old.owner_id, old.project_id, old.id);
  given_up boolean := old.status = 'failed' and not public.asset_error_passes(old.error);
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

create or replace function public.storage_used(p_owner uuid) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select (
    -- A file not yet processed counts a quarter more, for the preview, sound and waveform made from it.
    coalesce((select sum(size_bytes + case when derived_bytes = 0 and status in ('uploading', 'uploaded', 'processing')
        then size_bytes / 4 else derived_bytes end) from public.assets where owner_id = p_owner
      and (status <> 'failed' or public.asset_error_passes(error))), 0)
    + coalesce((select sum(case when status = 'done' then coalesce(video_bytes, 0) else reserved_bytes end) from public.exports
      where owner_id = p_owner and status in ('queued', 'running', 'done') and files_removed_at is null), 0)
    + coalesce((select sum(bytes) from public.storage_holds where owner_id = p_owner and until > now()), 0)
  )::bigint;
$$;

-- 2) Work waiting for a container is served in the order it began to wait. `waiting_since` is set the first time it
--    asks for one, kept while it is tried (a container that does not start must not send it to the back), and cleared
--    when the work is over.
alter table public.jobs add column waiting_since timestamptz;
alter table public.exports add column waiting_since timestamptz;

create function public.clear_waiting_since() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status in ('done', 'failed') then new.waiting_since = null; end if;
  return new;
end $$;
revoke all on function public.clear_waiting_since() from public, anon, authenticated;
create trigger jobs_waiting before update on public.jobs for each row execute function public.clear_waiting_since();
create trigger exports_waiting before update on public.exports for each row execute function public.clear_waiting_since();

-- A place is left for whatever has waited longer and could use it: its owner has room, and it has asked in the last
-- three minutes (a waiting row asks every half minute; one whose message was lost must not hold others up).
create or replace function public.start_container_work(p_table text, p_id uuid, p_attempts integer, p_lease_before timestamptz,
  p_started_at timestamptz, p_max integer, p_max_per_owner integer)
returns text language plpgsql set search_path = '' as $$
declare v_owner uuid; v_status text; v_since timestamptz; v_all integer; v_own integer; v_ok boolean;
begin
  if p_table not in ('jobs', 'exports') then raise exception 'unknown table'; end if;
  perform pg_advisory_xact_lock(hashtextextended('reelwright.containers', 0));
  execute format('select owner_id, status, waiting_since from public.%I where id = $1 and attempts = $2 and (status = ''queued'' or (status = ''running'' and touched_at < $3))', p_table)
    into v_owner, v_status, v_since using p_id, p_attempts, p_lease_before;
  if v_owner is null then return 'taken'; end if;
  -- Its place in line, from its first ask. Not a stale running row: touching it would make it look alive.
  if v_status = 'queued' and v_since is null then
    v_since := clock_timestamp();
    execute format('update public.%I set waiting_since = $2 where id = $1', p_table) using p_id, v_since;
  end if;
  with running as (
    select w.owner_id, count(*) as n from (
      select owner_id from public.jobs where status = 'running' and kind <> 'transcribe' and touched_at >= p_lease_before
      union all
      select owner_id from public.exports where status = 'running' and touched_at >= p_lease_before
    ) w group by w.owner_id
  ), waiting as (
    select w.owner_id, count(*) as n from (
      select id, owner_id, status, waiting_since, touched_at from public.jobs
      union all
      select id, owner_id, status, waiting_since, touched_at from public.exports
    ) w
    where w.status = 'queued' and w.id <> p_id and w.waiting_since < coalesce(v_since, clock_timestamp())
      and w.touched_at >= now() - interval '3 minutes'
    group by w.owner_id
  ), taken as (
    -- What each owner holds, plus what its older waiting work would take, never past the owner's own limit.
    select owner_id, coalesce(r.n, 0) + least(coalesce(q.n, 0), greatest(p_max_per_owner - coalesce(r.n, 0), 0)) as n
    from running r full join waiting q using (owner_id)
  )
  select coalesce(sum(t.n), 0), coalesce(sum(t.n) filter (where t.owner_id = v_owner), 0) into v_all, v_own from taken t;
  if v_all >= p_max or v_own >= p_max_per_owner then return 'full'; end if;
  if p_table = 'jobs' then v_ok := public.claim_job(p_id, p_attempts, p_lease_before, p_started_at);
  else v_ok := public.claim_export(p_id, p_attempts, p_lease_before, p_started_at); end if;
  return case when v_ok then 'claimed' else 'taken' end;
end $$;
