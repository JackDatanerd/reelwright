-- Reelwright: replacing a saved project that cannot be read no longer loses the last good copy of it.
-- Run by the owner (supabase db push, or paste into the SQL editor). Before or after deploying: no code depends on it.
-- Only adds columns and replaces one trigger function. Nothing is changed or dropped.

alter table public.project_documents
  -- the earlier copy as it was when the person last replaced a file that could not be read
  add column if not exists set_aside_previous_document jsonb,
  add column if not exists set_aside_previous_saved_at timestamptz;

create or replace function public.project_documents_backup() returns trigger language plpgsql as $$
begin
  -- A copy or a repair replacing an unreadable file. That file is set aside, so it is not also made the earlier copy:
  -- the good one stays, and is held apart from the copies that later saves take.
  if new.set_aside_at is distinct from old.set_aside_at then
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
