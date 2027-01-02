-- Database and access rules audit (Section 1, round 2). Run AFTER 20270123000100 and BEFORE deploying the API Worker and the web app.
-- No table, column or row of yours is dropped.

-- 1) A storage hold that has run out counted for nothing and stayed for ever, unless the same person deleted something
--    else. The sweeper's retention step now clears them. (Otherwise as in 20270114000100.)
create or replace function public.prune_exports(p_superseded_before timestamptz, p_failed_before timestamptz, p_limit integer)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  delete from public.storage_holds where until <= now();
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

-- 2) A second replacement of an unreadable project wrote over the files the first one had set aside. Earlier ones are
--    now moved here first (the newest five of each project are kept).
create table public.set_aside_history (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  set_aside_at timestamptz not null,
  document jsonb not null,
  previous_document jsonb,
  previous_saved_at timestamptz
);
create index set_aside_history_project_idx on public.set_aside_history (project_id, id desc);
create index set_aside_history_owner_idx on public.set_aside_history (owner_id);
alter table public.set_aside_history enable row level security;
alter table public.set_aside_history force row level security;
create policy set_aside_history_select_own on public.set_aside_history for select to authenticated using (owner_id = (select auth.uid()));
revoke all on public.set_aside_history from anon, authenticated;
grant select on public.set_aside_history to authenticated;
grant all on public.set_aside_history to service_role;

create or replace function public.project_documents_backup() returns trigger language plpgsql set search_path = '' as $$
begin
  -- A copy or a repair replacing an unreadable file. That file is set aside, so it is not also made the earlier copy:
  -- the good one stays, and is held apart from the copies that later saves take.
  if new.set_aside_at is distinct from old.set_aside_at then
    if old.set_aside_document is not null then
      insert into public.set_aside_history (project_id, owner_id, set_aside_at, document, previous_document, previous_saved_at)
        values (old.project_id, old.owner_id, coalesce(old.set_aside_at, now()), old.set_aside_document, old.set_aside_previous_document, old.set_aside_previous_saved_at);
      delete from public.set_aside_history h where h.project_id = old.project_id and h.id not in (
        select k.id from public.set_aside_history k where k.project_id = old.project_id order by k.id desc limit 5);
    end if;
    if old.previous_document is not null then
      new.set_aside_previous_document = old.previous_document;
      new.set_aside_previous_saved_at = old.previous_saved_at;
    end if;
    return new;
  end if;
  if old.previous_taken_at is null or old.previous_taken_at < now() - interval '10 minutes' then
    new.previous_document = old.document;
    new.previous_saved_at = old.updated_at;
    new.previous_taken_at = now();
  end if;
  return new;
end $$;

-- 3) A transcript made again kept the date of the first one, so "the latest choice of language" could be an old one.
create function public.transcripts_remade() returns trigger language plpgsql set search_path = '' as $$
begin
  new.created_at = now();
  return new;
end $$;
create trigger transcripts_remade before update of tokens on public.transcripts
  for each row execute function public.transcripts_remade();

-- 4) Saved moments belong to their video's owner and project, as every other child table already requires.
create function public.moments_check_owner() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.assets a where a.id = new.asset_id and a.project_id = new.project_id and a.owner_id = new.owner_id) then
    raise exception 'moments owner and project must match their asset';
  end if;
  return new;
end $$;
create trigger moments_check_owner before insert or update of asset_id, project_id, owner_id on public.moments
  for each row execute function public.moments_check_owner();

alter table public.assets add constraint assets_sound_tracks_check
  check (sound_tracks is null or jsonb_typeof(sound_tracks) = 'array');

-- 5) Trigger functions look names up in no schema but the ones they spell out.
alter function public.assets_check_owner() set search_path = '';
alter function public.exports_check_owner() set search_path = '';
alter function public.post_results_check_owner() set search_path = '';
alter function public.project_documents_guard() set search_path = '';
alter function public.touch_touched_at() set search_path = '';
alter function public.touch_updated_at() set search_path = '';
alter function public.transcripts_check_owner() set search_path = '';

-- 6) Row-level security forced on the tables that missed it, and no rights for the browser on ID sequences.
alter table public.storage_holds force row level security;
alter table public.sweep_state force row level security;
alter table public.caption_presets force row level security;
alter table public.user_fonts force row level security;
revoke all on all sequences in schema public from anon, authenticated;

-- 7) The sweeper's two questions that had no index.
create index assets_processing_idx on public.assets (updated_at) where status = 'processing';
create index storage_deletions_prefix_idx on public.storage_deletions (prefix);

-- 8) What this database is made of, so that the deploy check can tell when a migration was not run, or not run whole:
--    the tables and columns an API shows are not enough to see a changed constraint, trigger, function or permission.
--    Definitions only, never a row. For the service role alone.
create function public.schema_fingerprint() returns jsonb language sql stable set search_path = '' as $$
  with items (k, v) as (
    select 'function ' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
      pg_catalog.md5(pg_catalog.btrim(pg_catalog.regexp_replace(p.prosrc, '\s+', ' ', 'g')))
        || ' definer=' || p.prosecdef::text || ' config=' || coalesce(pg_catalog.array_to_string(p.proconfig, ','), '')
        || case when p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype then ''
             else ' anon=' || pg_catalog.has_function_privilege('anon', p.oid, 'execute')::text
               || ' authenticated=' || pg_catalog.has_function_privilege('authenticated', p.oid, 'execute')::text end
    from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::pg_catalog.regnamespace
      and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass and d.objid = p.oid and d.deptype = 'e')
    union all
    select 'constraint ' || t.relname || '.' || c.conname, pg_catalog.pg_get_constraintdef(c.oid)
    from pg_catalog.pg_constraint c join pg_catalog.pg_class t on t.oid = c.conrelid
    where t.relnamespace = 'public'::pg_catalog.regnamespace and c.contype in ('c', 'f', 'p', 'u', 'x')
    union all
    select 'trigger ' || t.relname || '.' || g.tgname, pg_catalog.pg_get_triggerdef(g.oid) || ' enabled=' || g.tgenabled::text
    from pg_catalog.pg_trigger g join pg_catalog.pg_class t on t.oid = g.tgrelid join pg_catalog.pg_proc p on p.oid = g.tgfoid
    where not g.tgisinternal and p.pronamespace = 'public'::pg_catalog.regnamespace
    union all
    select 'index ' || i.indexname, i.indexdef from pg_catalog.pg_indexes i where i.schemaname = 'public'
    union all
    select 'policy ' || y.tablename || '.' || y.policyname,
      y.permissive || ' ' || y.cmd || ' ' || y.roles::text || ' using=' || coalesce(y.qual, '') || ' check=' || coalesce(y.with_check, '')
    from pg_catalog.pg_policies y where y.schemaname = 'public'
    union all
    select 'table ' || t.relname,
      'rls=' || t.relrowsecurity::text || ' forced=' || t.relforcerowsecurity::text
        || (select pg_catalog.string_agg(' ' || r.role || '.' || w.what || '=' || pg_catalog.has_table_privilege(r.role, t.oid, w.what)::text, '' order by r.role, w.what)
            from (values ('anon'), ('authenticated')) r (role), (values ('select'), ('insert'), ('update'), ('delete')) w (what))
    from pg_catalog.pg_class t where t.relnamespace = 'public'::pg_catalog.regnamespace and t.relkind = 'r'
    union all
    select 'column ' || t.relname || '.' || a.attname,
      pg_catalog.format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull::text
        || ' default=' || coalesce(pg_catalog.pg_get_expr(d.adbin, d.adrelid), '')
        || (select pg_catalog.string_agg(' ' || r.role || '.' || w.what || '=' || pg_catalog.has_column_privilege(r.role, t.oid, a.attnum, w.what)::text, '' order by r.role, w.what)
            from (values ('anon'), ('authenticated')) r (role), (values ('select'), ('insert'), ('update')) w (what))
    from pg_catalog.pg_class t
      join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
      left join pg_catalog.pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
    where t.relnamespace = 'public'::pg_catalog.regnamespace and t.relkind = 'r'
    union all
    select 'sequence ' || t.relname,
      'anon=' || pg_catalog.has_sequence_privilege('anon', t.oid, 'usage')::text
        || ' authenticated=' || pg_catalog.has_sequence_privilege('authenticated', t.oid, 'usage')::text
    from pg_catalog.pg_class t where t.relnamespace = 'public'::pg_catalog.regnamespace and t.relkind = 'S'
  )
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from items
$$;
revoke all on function public.schema_fingerprint() from public, anon, authenticated;
grant execute on function public.schema_fingerprint() to service_role;
