-- Audit of section 4 (background jobs), round 2.
-- Run by the owner AFTER 20270107000100 and BEFORE deploying the matching Worker. No table, column or row is dropped.

-- 1) The wait for a working container is passed from one queue message to the next. Only the delivery that moves `hop`
--    on may send the next message, so a message delivered twice does not become two chains.
alter table public.jobs add column hop integer not null default 0;
alter table public.exports add column hop integer not null default 0;

-- 2) An export remembers what it took from the day's allowance, so that a failure on our side gives it back.
--    (jobs.spend_id exists already.) No grant: the browser never reads it.
alter table public.exports add column spend_id uuid;

-- 3) A file is not deleted while an export that reads it is waiting or running. The places the renderer reads: clips,
--    B-roll, sounds and music. (Words left over in a script name a clip too, but no export reads it for them.)
create function public.export_asset_ids(p_document jsonb) returns text[] language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct id), '{}') from (
    select item ->> 'assetId' as id
    from unnest(array['sequence', 'overlays', 'sfx']) as list,
      lateral jsonb_array_elements(case when jsonb_typeof(p_document -> 'project' -> list) = 'array' then p_document -> 'project' -> list else '[]'::jsonb end) as item
    union all select p_document #>> '{project,music,assetId}'
  ) found where id is not null
$$;
revoke all on function public.export_asset_ids(jsonb) from public, anon, authenticated;
grant execute on function public.export_asset_ids(jsonb) to service_role;

create function public.asset_in_live_export(p_asset uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.exports e
    where e.project_id = (select a.project_id from public.assets a where a.id = p_asset)
      and e.status in ('queued', 'running')
      and p_asset::text = any (public.export_asset_ids(e.document)))
$$;
revoke all on function public.asset_in_live_export(uuid) from public, anon, authenticated;
grant execute on function public.asset_in_live_export(uuid) to service_role;

create or replace function public.delete_asset(p_asset uuid) returns text language plpgsql set search_path = '' as $$
declare v_project uuid;
begin
  -- Waits for any save that is writing this clip's id; the next statement then sees what it wrote.
  select project_id into v_project from public.assets where id = p_asset for update;
  if not found then return 'deleted'; end if;
  if exists (
    select 1 from public.project_documents d
    where d.project_id = v_project and p_asset::text = any (public.document_asset_ids(d.document))
  ) or public.asset_in_live_export(p_asset) then return 'in_use'; end if;
  delete from public.assets where id = p_asset;
  return 'deleted';
end $$;

-- An export that is being queued holds its files, so that a delete running at the same moment waits and then sees it.
create function public.exports_hold_assets() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'queued' then
    perform 1 from public.assets a
    where a.project_id = new.project_id and a.id::text = any (public.export_asset_ids(new.document))
    order by a.id for key share;
  end if;
  return new;
end $$;
revoke all on function public.exports_hold_assets() from public, anon, authenticated;
create trigger exports_hold_assets before insert or update of status on public.exports
  for each row execute function public.exports_hold_assets();
