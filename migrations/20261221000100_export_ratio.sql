-- Reelwright Session 17: the shape an export is made in (9:16, 4:5 or 1:1).
-- Run by the owner BEFORE deploying the Session 17 Worker (supabase db push, or paste into the SQL editor).
-- Adds one column; every existing row becomes 9:16, which is what it was. Nothing is dropped.

-- On the row, not in the document snapshot, so a retry renders the same shape.
alter table public.exports
  add column ratio text not null default '9:16' check (ratio in ('9:16', '4:5', '1:1'));

-- The browser reads status columns one by one (see 20261214000100_exports.sql); this is one of them.
grant select (ratio) on public.exports to authenticated;
