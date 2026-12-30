-- A clip can be made from a file that is cut off or damaged. The person is told, so the missing footage is not a surprise.
alter table public.assets add column if not exists warning text
  check (warning is null or warning in ('cut_short', 'damaged'));
