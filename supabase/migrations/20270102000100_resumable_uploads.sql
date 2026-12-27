-- Resumable uploads: a large file is sent to storage in parts. This remembers which storage upload belongs to the
-- file, so the parts that have arrived can be kept after a dropped connection or a closed tab.
-- Only the API Worker writes it (service role). Reading it gives nothing without a signed link.
alter table public.assets add column if not exists upload_id text;
