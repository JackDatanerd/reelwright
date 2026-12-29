-- Section 4 audit, round 3. Containers are limited by the app (the scheduling policy has no max_instances): a new attempt
-- is only claimed while there is room, in all and for its owner. A container that never started uses no attempt.

-- `attempt_base`: attempts that do not count against the budget (exports already have it). `refused`: how many times
-- the container could not be started.
alter table public.jobs add column attempt_base integer not null default 0, add column refused integer not null default 0;
alter table public.exports add column refused integer not null default 0;

-- One claim at a time, so that two deliveries cannot both take the last place. A running row nothing has touched since
-- `p_lease_before` has no consumer and does not hold a place. Transcription uses no container.
create function public.start_container_work(p_table text, p_id uuid, p_attempts integer, p_lease_before timestamptz,
  p_started_at timestamptz, p_max integer, p_max_per_owner integer)
returns text language plpgsql set search_path = '' as $$
declare v_owner uuid; v_all integer; v_own integer; v_ok boolean;
begin
  if p_table not in ('jobs', 'exports') then raise exception 'unknown table'; end if;
  perform pg_advisory_xact_lock(hashtextextended('reelwright.containers', 0));
  execute format('select owner_id from public.%I where id = $1 and attempts = $2 and (status = ''queued'' or (status = ''running'' and touched_at < $3))', p_table)
    into v_owner using p_id, p_attempts, p_lease_before;
  if v_owner is null then return 'taken'; end if;
  select count(*), count(*) filter (where w.owner_id = v_owner) into v_all, v_own from (
    select owner_id from public.jobs where status = 'running' and kind <> 'transcribe' and touched_at >= p_lease_before
    union all
    select owner_id from public.exports where status = 'running' and touched_at >= p_lease_before
  ) w;
  if v_all >= p_max or v_own >= p_max_per_owner then return 'full'; end if;
  if p_table = 'jobs' then v_ok := public.claim_job(p_id, p_attempts, p_lease_before, p_started_at);
  else v_ok := public.claim_export(p_id, p_attempts, p_lease_before, p_started_at); end if;
  return case when v_ok then 'claimed' else 'taken' end;
end $$;
revoke all on function public.start_container_work(text, uuid, integer, timestamptz, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.start_container_work(text, uuid, integer, timestamptz, timestamptz, integer, integer) to service_role;
