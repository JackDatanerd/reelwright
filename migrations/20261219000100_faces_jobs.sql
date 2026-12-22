-- Reelwright Session 14: a third kind of background job, "faces" (find faces in a clip for Auto-reframe).
-- Run by the owner (supabase db push, or paste into the SQL editor). Safe to read first; nothing here drops data.
-- Only the allowed kinds change. The one-live-job-per-asset-and-kind index already covers the new kind.

alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('process_media', 'transcribe', 'faces'));
