-- Reelwright: room for about two hours of speech in one project.
-- Run by the owner BEFORE deploying the Worker that goes with it (supabase db push, or paste into the SQL editor).
-- Only widens two size checks. Nothing is dropped from your data.

-- The API caps a document at 8,000,000 bytes of compact JSON. jsonb's text form adds a space after every ':' and ',',
-- so these are twice that: a save the API accepts must never fail here.
alter table public.project_documents drop constraint project_documents_document_check;
alter table public.project_documents add constraint project_documents_document_check
  check (jsonb_typeof(document) = 'object' and document ? 'schemaVersion' and octet_length(document::text) <= 16000000);
alter table public.exports drop constraint exports_document_check;
alter table public.exports add constraint exports_document_check
  check (jsonb_typeof(document) = 'object' and document ? 'schemaVersion' and octet_length(document::text) <= 16000000);
