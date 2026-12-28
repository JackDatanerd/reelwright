-- Reelwright: a saved project that cannot be read is set aside, not written over, when a copy or a repair replaces it.
-- Run by the owner BEFORE deploying the Worker that goes with it (supabase db push, or paste into the SQL editor).
-- Only adds columns. Nothing is changed or dropped.

alter table public.project_documents
  -- the file as it was when the person last replaced one that could not be read
  add column if not exists set_aside_document jsonb,
  add column if not exists set_aside_at timestamptz;
