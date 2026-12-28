-- An upload in parts can be continued for hours. The sweeper removes abandoned uploads by age, so it has to know when
-- this one was last worked on, not only when it began. Written by the API Worker (service role) only.
alter table public.assets add column if not exists upload_seen_at timestamptz;
