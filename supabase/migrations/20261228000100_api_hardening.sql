-- Reelwright: limits that hold under concurrency, file cleanup, and recovery of stuck work.
-- Run by the owner BEFORE deploying the Worker that goes with it (supabase db push, or paste into the SQL editor).
-- Adds tables, columns, functions and triggers, and widens two size checks. Nothing is dropped from your data.

-- What the finished upload looked like. A signed upload URL lives 15 minutes, so the file is compared again before use.
alter table public.assets add column source_etag text;

-- When a job or export last changed: how the sweeper tells "waiting" from "stuck".
alter table public.jobs add column touched_at timestamptz not null default now();
alter table public.exports add column touched_at timestamptz not null default now();
create function public.touch_touched_at() returns trigger language plpgsql as $$
begin new.touched_at = now(); return new; end $$;
create trigger jobs_touch before update on public.jobs for each row execute function public.touch_touched_at();
create trigger exports_touch before update on public.exports for each row execute function public.touch_touched_at();
create index jobs_live_idx on public.jobs (status, touched_at) where status in ('queued', 'running');
create index exports_live_idx on public.exports (status, touched_at) where status in ('queued', 'running');

-- The API caps documents by their compact size. jsonb's text form adds a space after every ':' and ',', so the
-- database limit has to be looser than the API's or an accepted save fails here.
alter table public.project_documents drop constraint project_documents_document_check;
alter table public.project_documents add constraint project_documents_document_check
  check (jsonb_typeof(document) = 'object' and document ? 'schemaVersion' and octet_length(document::text) <= 8000000);
alter table public.exports drop constraint exports_document_check;
alter table public.exports add constraint exports_document_check
  check (jsonb_typeof(document) = 'object' and document ? 'schemaVersion' and octet_length(document::text) <= 8000000);

-- Files to remove from storage. Filled by triggers, so a delete from anywhere (the browser deleting a project,
-- an account removed in the dashboard) is covered. The Worker's sweeper drains it.
create table public.storage_deletions (
  id bigint generated always as identity primary key,
  prefix text not null check (prefix ~ '^u/[0-9a-f-]{36}/[0-9a-f-]{36}/(exports/)?[0-9a-f-]{36}/$'),
  not_before timestamptz not null default now()
);
create index storage_deletions_due_idx on public.storage_deletions (not_before);
alter table public.storage_deletions enable row level security;
revoke all on public.storage_deletions from anon, authenticated;
grant all on public.storage_deletions to service_role;

-- Twice: now, and a day later for anything an upload or a render that was still running wrote afterwards.
create function public.queue_storage_deletion(p_prefix text) returns void language sql security definer set search_path = public as $$
  insert into public.storage_deletions (prefix, not_before) values (p_prefix, now()), (p_prefix, now() + interval '24 hours');
$$;
create function public.assets_queue_deletion() returns trigger language plpgsql security definer set search_path = public as $$
declare r public.assets;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  perform public.queue_storage_deletion(format('u/%s/%s/%s/', r.owner_id, r.project_id, r.id));
  return null;
end $$;
create trigger assets_deleted after delete on public.assets for each row execute function public.assets_queue_deletion();
create trigger assets_failed after update of status on public.assets for each row
  when (new.status = 'failed' and old.status is distinct from 'failed') execute function public.assets_queue_deletion();
create function public.exports_queue_deletion() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.queue_storage_deletion(format('u/%s/%s/exports/%s/', old.owner_id, old.project_id, old.id));
  return null;
end $$;
create trigger exports_deleted after delete on public.exports for each row execute function public.exports_queue_deletion();

-- Clips that failed before this migration still have their files.
select public.queue_storage_deletion(format('u/%s/%s/%s/', owner_id, project_id, id)) from public.assets where status = 'failed';

-- At most 100 projects per user (LIMITS.maxProjectsPerUser).
create function public.projects_cap() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('projects:' || new.owner_id::text, 0));
  if (select count(*) from public.projects where owner_id = new.owner_id) >= 100 then
    raise exception 'too_many_projects';
  end if;
  return new;
end $$;
create trigger projects_cap before insert on public.projects for each row execute function public.projects_cap();

-- Check the quota and create the asset in one step, one request per user at a time. The sum is made here, so no
-- API row limit can cut it short.
create function public.reserve_asset(
  p_project uuid, p_owner uuid, p_filename text, p_content_type text, p_size bigint, p_ext text, p_kind text,
  p_max_bytes bigint, p_max_assets integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.assets;
begin
  perform pg_advisory_xact_lock(hashtextextended('assets:' || p_owner::text, 0));
  if (select coalesce(sum(size_bytes), 0) from public.assets where owner_id = p_owner and status <> 'failed') + p_size > p_max_bytes then
    return jsonb_build_object('code', 'storage_quota');
  end if;
  if (select count(*) from public.assets where project_id = p_project) >= p_max_assets then
    return jsonb_build_object('code', 'too_many_assets');
  end if;
  insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, kind)
    values (p_project, p_owner, p_filename, p_content_type, p_size, p_ext, p_kind) returning * into a;
  return jsonb_build_object('code', 'ok', 'asset', to_jsonb(a));
end $$;

-- Daily spending limits. Kept apart from the rows they pay for, so deleting a clip or project gives nothing back.
create table public.usage_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('transcribe_ms', 'faces', 'export')),
  amount bigint not null check (amount >= 0),
  created_at timestamptz not null default now()
);
create index usage_events_owner_idx on public.usage_events (owner_id, kind, created_at);
alter table public.usage_events enable row level security;
alter table public.usage_events force row level security;
revoke all on public.usage_events from anon, authenticated;
grant all on public.usage_events to service_role;

/* The new event's id, or null when it would pass the limit for the last 24 hours. */
create function public.spend(p_owner uuid, p_kind text, p_amount bigint, p_limit bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('spend:' || p_owner::text, 0));
  if (select coalesce(sum(amount), 0) from public.usage_events
        where owner_id = p_owner and kind = p_kind and created_at > now() - interval '24 hours') + p_amount > p_limit then
    return null;
  end if;
  insert into public.usage_events (owner_id, kind, amount) values (p_owner, p_kind, p_amount) returning id into new_id;
  return new_id;
end $$;

-- The service role only: these run past row-level security.
revoke all on function public.queue_storage_deletion(text) from public, anon, authenticated;
revoke all on function public.reserve_asset(uuid, uuid, text, text, bigint, text, text, bigint, integer) from public, anon, authenticated;
revoke all on function public.spend(uuid, text, bigint, bigint) from public, anon, authenticated;
grant execute on function public.reserve_asset(uuid, uuid, text, text, bigint, text, text, bigint, integer) to service_role;
grant execute on function public.spend(uuid, text, bigint, bigint) to service_role;
