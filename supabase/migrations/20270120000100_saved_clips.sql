-- Saved clips: several short videos kept in one project, each exported on its own.
-- Run by the owner (supabase db push, or paste into the SQL editor). Nothing here drops data.

-- An export of a saved clip says which one, in the column Hook lab openings already use. Retention replaces a finished
-- video only with a newer one of the same project, shape and value here, so one clip never replaces another.
alter table public.exports drop constraint exports_opening_check;
alter table public.exports add constraint exports_opening_check
  check (opening in ('command', 'result', 'object') or opening ~ '^clip:[A-Za-z0-9_-]{1,40}$');

-- The files a saved document names now include those of its stored clips: they are just as much in use.
create or replace function public.document_asset_ids(p_document jsonb) returns text[] language sql immutable set search_path = '' as $$
  with timelines as (
    select p_document -> 'project' as t
    union all select p_document #> '{project,saved,main}'
    union all select clip from jsonb_array_elements(case when jsonb_typeof(p_document #> '{project,saved,clips}') = 'array' then p_document #> '{project,saved,clips}' else '[]'::jsonb end) as clip
  )
  select coalesce(array_agg(distinct id), '{}') from (
    select item ->> 'assetId' as id
    from timelines, unnest(array['tokens', 'sequence', 'overlays', 'sfx']) as list,
      lateral jsonb_array_elements(case when jsonb_typeof(t -> list) = 'array' then t -> list else '[]'::jsonb end) as item
    union all select p_document #>> '{project,music,assetId}'
    union all select t #>> '{publish,cover,assetId}' from timelines
  ) named where id is not null
$$;

-- A constraint and a function body cannot be seen from outside, so this is what the deploy check looks for.
create or replace function public.saved_clips_ready() returns boolean language sql immutable set search_path = '' as $$ select true $$;
revoke all on function public.saved_clips_ready() from public, anon, authenticated;
grant execute on function public.saved_clips_ready() to service_role;
