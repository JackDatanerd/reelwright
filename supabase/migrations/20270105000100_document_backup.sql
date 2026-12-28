-- Reelwright: keep an earlier copy of each saved project, so that one that can no longer be read can be brought back.
-- Run by the owner BEFORE deploying the Worker that goes with it (supabase db push, or paste into the SQL editor).
-- Only adds columns and a trigger. Nothing is changed or dropped.

alter table public.project_documents
  add column previous_document jsonb,
  -- when the content of that copy was saved (shown to the person)
  add column previous_saved_at timestamptz,
  -- when the copy was taken (limits how often it is replaced)
  add column previous_taken_at timestamptz;

-- At most one new copy every ten minutes, so the copy stays well behind the newest save while someone is editing.
create function public.project_documents_backup() returns trigger language plpgsql as $$
begin
  if old.previous_taken_at is null or old.previous_taken_at < now() - interval '10 minutes' then
    new.previous_document = old.document;
    new.previous_saved_at = old.updated_at;
    new.previous_taken_at = now();
  end if;
  return new;
end $$;
create trigger project_documents_backup before update of document on public.project_documents
  for each row execute function public.project_documents_backup();
