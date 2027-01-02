-- Saved caption styles and the person's own fonts. Run this BEFORE deploying the code that goes with it.
-- Both tables are reached only through the API Worker, which checks the owner.

create table public.caption_presets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  style jsonb not null check (jsonb_typeof(style) = 'object' and octet_length(style::text) <= 40000),
  updated_at timestamptz not null default now(),
  unique (owner_id, name)
);
alter table public.caption_presets enable row level security;
revoke all on public.caption_presets from anon, authenticated;
grant all on public.caption_presets to service_role;

create table public.user_fonts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  bytes integer not null check (bytes > 0),
  created_at timestamptz not null default now()
);
create index user_fonts_owner_idx on public.user_fonts (owner_id);
alter table public.user_fonts enable row level security;
revoke all on public.user_fonts from anon, authenticated;
grant all on public.user_fonts to service_role;

-- 50 saved styles and 20 fonts per person. Saving over a style of the same name is not a new one.
create function public.caption_presets_cap() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('presets:' || new.owner_id::text, 0));
  if not exists (select 1 from public.caption_presets where owner_id = new.owner_id and name = new.name)
     and (select count(*) from public.caption_presets where owner_id = new.owner_id) >= 50 then
    raise exception 'too_many_presets';
  end if;
  return new;
end $$;
create trigger caption_presets_cap before insert on public.caption_presets for each row execute function public.caption_presets_cap();

create function public.user_fonts_cap() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('fonts:' || new.owner_id::text, 0));
  if (select count(*) from public.user_fonts where owner_id = new.owner_id) >= 20 then
    raise exception 'too_many_fonts';
  end if;
  return new;
end $$;
create trigger user_fonts_cap before insert on public.user_fonts for each row execute function public.user_fonts_cap();

-- A font's file goes when its row does, however the row is deleted (an account removal included).
alter table public.storage_deletions drop constraint storage_deletions_prefix_check;
alter table public.storage_deletions add constraint storage_deletions_prefix_check
  check (prefix ~ '^u/[0-9a-f-]{36}/([0-9a-f-]{36}/(exports/)?|fonts/)[0-9a-f-]{36}/$');

create function public.user_fonts_queue_deletion() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.queue_storage_deletion(format('u/%s/fonts/%s/', old.owner_id, old.id));
  return null;
end $$;
create trigger user_fonts_deleted after delete on public.user_fonts for each row execute function public.user_fonts_queue_deletion();
