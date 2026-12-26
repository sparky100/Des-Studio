-- Saved weekly patterns: a person's own reusable arrivals and staffing grids.
--
-- Flow ships ready-made patterns (src/library/weeklyPatterns.js). This table
-- lets a person keep their own, to reuse across their models. Applying one
-- copies its periods into the model; nothing in a model refers back here.
--
-- Private to the owner for now. Sharing between people is a later, separate
-- decision and would add its own policy. Not readable by anon.
--
--   kind            'arrivals' (arrivals per hour) or 'staff' (people on duty)
--   default_capacity the off-window value, as in a pattern's defaultCapacity
--   periods         [{ dayOfWeek 1-7, start "HH:MM", end "HH:MM", capacity }]

CREATE TABLE IF NOT EXISTS public.weekly_patterns (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         uuid        NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  kind             text        NOT NULL CHECK (kind IN ('arrivals', 'staff')),
  name             text        NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  description      text        NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  source           text        NOT NULL DEFAULT '' CHECK (char_length(source) <= 2000),
  assumptions      text        NOT NULL DEFAULT '' CHECK (char_length(assumptions) <= 2000),
  default_capacity numeric     NOT NULL DEFAULT 0 CHECK (default_capacity >= 0),
  periods          jsonb       NOT NULL
                   CHECK (jsonb_typeof(periods) = 'array'
                          AND jsonb_array_length(periods) BETWEEN 1 AND 400
                          AND pg_column_size(periods) <= 100000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- One name per person and kind; also serves "my patterns" lookups by owner.
CREATE UNIQUE INDEX IF NOT EXISTS weekly_patterns_owner_kind_name_idx
  ON public.weekly_patterns (owner_id, kind, lower(btrim(name)));

CREATE OR REPLACE FUNCTION public.set_weekly_patterns_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_weekly_patterns_updated_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_weekly_patterns_updated_at ON public.weekly_patterns;
CREATE TRIGGER trg_weekly_patterns_updated_at
  BEFORE UPDATE ON public.weekly_patterns
  FOR EACH ROW EXECUTE FUNCTION public.set_weekly_patterns_updated_at();

-- ── Row Level Security: the owner, and only the owner ────────────────────────
ALTER TABLE public.weekly_patterns ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.weekly_patterns FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.weekly_patterns TO authenticated;

CREATE POLICY "weekly_patterns: owner reads"
  ON public.weekly_patterns FOR SELECT TO authenticated
  USING (owner_id = (SELECT auth.uid()));

CREATE POLICY "weekly_patterns: owner inserts"
  ON public.weekly_patterns FOR INSERT TO authenticated
  WITH CHECK (owner_id = (SELECT auth.uid()));

CREATE POLICY "weekly_patterns: owner updates"
  ON public.weekly_patterns FOR UPDATE TO authenticated
  USING (owner_id = (SELECT auth.uid()))
  WITH CHECK (owner_id = (SELECT auth.uid()));

CREATE POLICY "weekly_patterns: owner deletes"
  ON public.weekly_patterns FOR DELETE TO authenticated
  USING (owner_id = (SELECT auth.uid()));
