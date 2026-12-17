-- Profile cards: a narrow way to see other people, ahead of closing the
-- profiles table to its own row (20261217090100_profiles_own_row.sql).
--
-- The profiles SELECT policy "profiles: authenticated users can read all"
-- lets any signed-in user of any app on this project (Flow, Lens, Loop) read
-- every profile row: email, role, plan, suspended status, signup and last
-- active times. The apps only need a name and an avatar for other people,
-- plus two narrower things:
--
--   * Lens shows a collaborator's email when they have no display name, and
--     invites people by typing their exact email address.
--   * Flow's Access tab searches every user by name to grant access.
--
-- This migration only ADDS the two functions below, so it is safe to apply
-- while the old policy is still in place. The apps move onto them, and only
-- then does the second migration narrow the policy.
--
-- get_profile_cards(ids)
--   Name, initials and colour for the given users (or everyone, when ids is
--   null, for Flow's people picker). The email comes back only for yourself,
--   for a platform admin, or for someone you share work with: the same Lens
--   project (owner or collaborator) or the same Flow model (owner or listed
--   in its access map). Never role, plan, suspension or activity times.
--
-- find_profile_id_by_email(email)
--   Exact, case-insensitive email match to a user id, for Lens's invite box.
--   It answers "is this address a user" and nothing else; no wildcards.

CREATE OR REPLACE FUNCTION public.get_profile_cards(p_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  display_name text,
  full_name text,
  initials text,
  color text,
  email text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH me AS (
    SELECT auth.uid() AS uid, public.is_admin(auth.uid()) AS admin
  ),
  -- Everyone the caller shares a Lens project or a Flow model with.
  shared AS (
    SELECT pr.user_id AS other
      FROM public.projects pr, me
     WHERE EXISTS (SELECT 1 FROM public.collaborators c
                    WHERE c.project_id = pr.id AND c.user_id = me.uid)
    UNION
    SELECT c2.user_id
      FROM public.collaborators c2
      JOIN public.projects pr ON pr.id = c2.project_id, me
     WHERE pr.user_id = me.uid
        OR EXISTS (SELECT 1 FROM public.collaborators c
                    WHERE c.project_id = pr.id AND c.user_id = me.uid)
    UNION
    SELECT m.owner_id
      FROM public.des_models m, me
     WHERE coalesce(m.access, '{}'::jsonb) ? me.uid::text
    UNION
    SELECT k.key::uuid
      FROM public.des_models m
      CROSS JOIN LATERAL jsonb_object_keys(
        CASE WHEN jsonb_typeof(m.access) = 'object' THEN m.access ELSE '{}'::jsonb END
      ) AS k(key), me
     WHERE (m.owner_id = me.uid OR coalesce(m.access, '{}'::jsonb) ? me.uid::text)
       AND k.key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
  SELECT p.id, p.display_name, p.full_name, p.initials, p.color,
         CASE
           WHEN p.id = me.uid OR me.admin OR p.id IN (SELECT other FROM shared)
           THEN p.email
         END AS email
    FROM public.profiles p, me
   WHERE me.uid IS NOT NULL
     AND (p_ids IS NULL OR p.id = ANY (p_ids));
$$;

COMMENT ON FUNCTION public.get_profile_cards(uuid[]) IS
  'Name, initials and colour for other users; email only for self, admins and people you share a Lens project or Flow model with. Signed-in callers only.';

REVOKE ALL ON FUNCTION public.get_profile_cards(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_profile_cards(uuid[]) TO authenticated;


CREATE OR REPLACE FUNCTION public.find_profile_id_by_email(p_email text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.id
    FROM public.profiles p
   WHERE auth.uid() IS NOT NULL
     AND nullif(btrim(p_email), '') IS NOT NULL
     AND lower(p.email) = lower(btrim(p_email))
   ORDER BY p.created_at
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.find_profile_id_by_email(text) IS
  'Exact, case-insensitive email to user id, for invites. Signed-in callers only.';

REVOKE ALL ON FUNCTION public.find_profile_id_by_email(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_profile_id_by_email(text) TO authenticated;
