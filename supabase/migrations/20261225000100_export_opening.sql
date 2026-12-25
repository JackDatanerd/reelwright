-- Reelwright Session 24: which Hook lab opening an export is, if any.
-- Run by the owner BEFORE deploying the Session 24 Worker (supabase db push, or paste into the SQL editor).
-- Adds one column; every existing row stays null, which means an ordinary export. Nothing is dropped.

alter table public.exports
  add column opening text check (opening in ('command', 'result', 'object'));

-- The browser reads status columns one by one (see 20261214000100_exports.sql); this is one of them.
grant select (opening) on public.exports to authenticated;
