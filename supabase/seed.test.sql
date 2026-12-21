-- Local integration-test seed (Sprint 100 Phase 2, ADR-026).
-- Applied by `supabase db reset` after migrations. Not used in production.
--
-- Test users themselves are created through the Supabase Admin API by the
-- integration harness (real auth.users + GoTrue password flow). This file only
-- adds the one fixture operation that cannot go through the normal client API:
-- promoting a test user to platform admin (the guard trigger on profiles
-- blocks direct role changes for non-admins).

create or replace function public.test_set_profile_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_role not in ('user', 'admin') then
    raise exception 'test_set_profile_role: invalid role %', p_role;
  end if;
  begin
    alter table public.profiles disable trigger guard_profile_privileged_columns;
    update public.profiles set role = p_role where id = p_user_id;
  exception when others then
    alter table public.profiles enable trigger guard_profile_privileged_columns;
    raise;
  end;
  alter table public.profiles enable trigger guard_profile_privileged_columns;
end;
$$;

revoke all on function public.test_set_profile_role(uuid, text) from public, anon, authenticated;
grant execute on function public.test_set_profile_role(uuid, text) to service_role;
