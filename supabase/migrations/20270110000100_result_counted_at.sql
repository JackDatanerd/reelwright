-- Section 13, round 2: when a post result first had enough views to count. The estimate's test takes results in this
-- order, so that one typed in later with an old posting date cannot change which posts were already tested.
alter table public.post_results add column counted_at timestamptz;

-- Set once by the database: the Worker never writes the column, and entering a video again keeps the first moment.
-- 100 is core's RESULT_RULES.minViews.
create function public.mark_result_counted() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then new.counted_at := old.counted_at; else new.counted_at := null; end if;
  if new.counted_at is null and new.views >= 100 then new.counted_at := now(); end if;
  return new;
end $$;

update public.post_results set counted_at = updated_at where views >= 100;

create trigger post_results_counted before insert or update on public.post_results
  for each row execute function public.mark_result_counted();
