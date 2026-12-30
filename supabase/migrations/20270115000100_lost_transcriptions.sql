-- Audio sent to the paid transcriber with nothing to show for it. Its minutes go back to the daily allowance, so it is
-- counted on its own and limited. Run this BEFORE deploying the Worker that writes it.
alter table public.usage_events drop constraint usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check
  check (kind in ('transcribe_ms', 'faces', 'export', 'retry', 'voice_ms', 'transcribe_lost_ms'));
