-- Paid AI calls (Section 5 audit).
-- command_log tells apart a request that timed out (the provider may still bill it, so it counts against the day) from
-- one the provider could not serve at all (nothing billed, so it does not count). Voice audio has its own daily meter.
alter table public.command_log drop constraint command_log_outcome_check;
alter table public.command_log add constraint command_log_outcome_check
  check (outcome in ('pending', 'ok', 'refused', 'bad_output', 'provider_error', 'limit', 'timeout', 'unavailable'));

alter table public.usage_events drop constraint usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check
  check (kind in ('transcribe_ms', 'faces', 'export', 'retry', 'voice_ms'));
