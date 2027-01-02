-- API entry and auth audit (Section 2, round 2). Run AFTER 20270122000100 and BEFORE deploying the matching Worker.
-- No table, column or row is dropped.

-- 1) A face search may name up to 60 parts of a recording, which did not fit the 1000 bytes a job's params had.
alter table public.jobs drop constraint jobs_params_check;
alter table public.jobs add constraint jobs_params_check check (jsonb_typeof(params) = 'object' and octet_length(params::text) <= 4000);

-- 2) Work deleted before it ever ran (its clip or project was deleted) gives back what it took from the day's allowance.
--    Done here, so that a delete made straight from the browser is covered too, and in the same transaction.
create function public.refund_unrun_work() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.usage_events where id = old.spend_id;
  return null;
end $$;
revoke all on function public.refund_unrun_work() from public, anon, authenticated;
create trigger jobs_refund_unrun after delete on public.jobs for each row
  when (old.status = 'queued' and old.spend_id is not null and old.attempts <= old.attempt_base)
  execute function public.refund_unrun_work();
create trigger exports_refund_unrun after delete on public.exports for each row
  when (old.status = 'queued' and old.spend_id is not null and old.attempts <= old.attempt_base)
  execute function public.refund_unrun_work();

-- A constraint, a trigger and a function body cannot be seen from outside, so this is what the deploy check looks for.
create function public.entry_audit_ready() returns boolean language sql immutable set search_path = '' as $$ select true $$;
revoke all on function public.entry_audit_ready() from public, anon, authenticated;
grant execute on function public.entry_audit_ready() to service_role;
