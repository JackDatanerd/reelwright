-- Reelwright Session 25: the command bar's log, for cost per command and the daily limit.
-- Run by the owner (supabase db push, or paste into the SQL editor). Nothing here drops data or changes a table.
-- The command itself is NOT stored: only who, which provider, how many tokens, what it cost and how it ended.

create table public.command_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- Kept when the project is deleted, so deleting a project does not reset the daily limit or lose its cost.
  project_id uuid references public.projects (id) on delete set null,
  kind text not null check (kind in ('command', 'voice')),
  provider text not null,
  model text not null,
  outcome text not null check (outcome in ('pending', 'ok', 'refused', 'bad_output', 'provider_error', 'limit')),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  audio_ms integer check (audio_ms is null or audio_ms >= 0),
  cost_usd numeric(12, 8) check (cost_usd is null or cost_usd >= 0),
  created_at timestamptz not null default now()
);
create index command_log_owner_idx on public.command_log (owner_id, created_at desc);

alter table public.command_log enable row level security;
alter table public.command_log force row level security;

-- No policy and no grant for users: only the Worker reads and writes this table.
revoke all on public.command_log from anon, authenticated;
grant all on public.command_log to service_role;
