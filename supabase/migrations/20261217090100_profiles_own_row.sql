-- Close the profiles table to its own row (plus platform admins).
--
-- APPLY ONLY AFTER Flow, Lens and Loop read other people through
-- get_profile_cards() / find_profile_id_by_email()
-- (20261217090000_profile_cards.sql). Before that, Flow's people picker and
-- model cards and Lens's owner names and invites rely on reading every row.
--
-- Before: "profiles: authenticated users can read all", USING
-- (auth.uid() IS NOT NULL), so any signed-in user could read every user's
-- email, role, plan, suspension and activity times.
-- After: your own row, or every row if you are a platform admin (the admin
-- user lists in Flow and Lens read the table directly).
--
-- The SECURITY DEFINER helpers (is_admin, is_platform_admin, the admin stats
-- functions, publish_model, the signup triggers) bypass RLS and are not
-- affected. The templates policies only look up the caller's own row.

DROP POLICY IF EXISTS "profiles: authenticated users can read all" ON public.profiles;
DROP POLICY IF EXISTS "profiles: read own or admin" ON public.profiles;

CREATE POLICY "profiles: read own or admin"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = id
    OR public.is_admin((SELECT auth.uid()))
  );
