/**
 * A minimal stand-in for what Supabase provides before the first migration: the API roles, `auth`, and its DEFAULT
 * PRIVILEGES. Supabase hands every new table, sequence AND function to the API roles, so a migration that forgets a
 * revoke is open to browsers. Without all three here such a mistake would go unnoticed.
 */
export const BOOTSTRAP_SQL = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  -- Like the Supabase postgres role: not a superuser, but it bypasses row-level security (sign-up depends on that).
  create role migrator nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  -- As Supabase writes it: no claims can read as an empty string, not only as null.
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  grant usage on schema auth to migrator;
  grant references, trigger on auth.users to migrator;
  grant execute on all functions in schema auth to migrator;
  grant usage, create on schema public to migrator;
  alter default privileges for role migrator in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges for role migrator in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges for role migrator in schema public grant all on functions to anon, authenticated, service_role;
`;
