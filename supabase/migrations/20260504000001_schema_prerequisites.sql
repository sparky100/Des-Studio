-- Fresh-database prerequisites from the shared Supabase project.
--
-- Flow, Lens and Loop share one Supabase project. Two things that later Flow
-- migrations depend on exist on the shared live project but are not created
-- by Flow's own migration chain:
--
--   * the `private` schema used by the feedback notification trigger
--     (20260524053043_feedback_notify_trigger.sql);
--   * Lens's public.projects / public.collaborators tables read by
--     get_profile_cards() (20261217090000_profile_cards.sql).
--
-- Without them a fresh `supabase db reset` / `supabase start` fails while
-- replaying the migration chain. Everything here is guarded so the migration
-- is a no-op on the shared project, where the real objects already exist.

create schema if not exists private;

create table if not exists public.projects (
  id      uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade
);

create table if not exists public.collaborators (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  primary key (project_id, user_id)
);

-- RLS is enabled with no policies: only SECURITY DEFINER functions (such as
-- get_profile_cards) and the service role can read these bare local stubs.
alter table public.projects enable row level security;
alter table public.collaborators enable row level security;
