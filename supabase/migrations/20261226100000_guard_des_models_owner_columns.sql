-- Stop editor collaborators taking over a model.
--
-- The des_models "Allow update" policy (20260827130000_editor_write_access.sql)
-- lets an editor update the row, and its WITH CHECK accepts
-- `owner_id = auth.uid()`. An editor could therefore set owner_id to
-- themselves, rewrite the `access` map or flip `visibility`, and from then on
-- pass every owner-only check (publish_model, delete, sharing).
--
-- This BEFORE UPDATE trigger puts those three columns back to their old values
-- unless the caller is the model's current owner or a platform admin. It
-- changes them silently rather than raising, because saveModel() sends the
-- row's owner_id, visibility and access with every save: raising would break
-- ordinary editor saves, and a stale local copy of `access` would fail
-- spuriously. Content edits by an editor are unaffected.
--
-- Does not apply to the service role or SECURITY DEFINER functions (current_user
-- is then not authenticated/anon), so server-side tools keep working.
--
-- Security (nothing else changes who can see or change data):
--   * trigger-only function, no execute for public/anon/authenticated
--   * fixed search_path
--   * tests: tests/integration/db/editor-role.test.js (editor and other-user
--     cases, real RLS) and tests/db/des-models-owner-guard-migration.test.js

CREATE OR REPLACE FUNCTION public.guard_des_models_owner_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- Fail closed: only a positively identified owner or admin may change these.
  IF (OLD.owner_id = (SELECT auth.uid())) IS NOT TRUE
     AND public.is_admin((SELECT auth.uid())) IS NOT TRUE THEN
    NEW.owner_id   := OLD.owner_id;
    NEW.access     := OLD.access;
    NEW.visibility := OLD.visibility;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_des_models_owner_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_des_models_owner_columns ON public.des_models;
CREATE TRIGGER trg_des_models_owner_columns
  BEFORE UPDATE ON public.des_models
  FOR EACH ROW EXECUTE FUNCTION public.guard_des_models_owner_columns();
