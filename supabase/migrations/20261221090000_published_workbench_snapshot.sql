-- ADR-027 Phase 3: curated public experiments, presets, headline metrics,
-- goal visibility and the author's baseline result snapshot.
--
-- The owner edits curation settings on their draft row (RLS: owner only).
-- publish_model() validates them, together with the browser-computed baseline
-- passed as p_baseline, and snapshots everything into published_models
-- .public_payload. Draft settings edits and a different baseline do not alter
-- an existing public release until the owner publishes again.
--
-- Validation is server-side deliberately: the public page renders the
-- payload defensively, but a malformed or oversized payload must never reach
-- it in the first place.

ALTER TABLE public.published_models
  ADD COLUMN IF NOT EXISTS published_scenarios   jsonb   NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS published_experiments jsonb   NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS headline_metrics      jsonb   NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS show_goals            boolean NOT NULL DEFAULT true;

-- The one-argument signature is replaced by (uuid, jsonb) with a default for
-- the baseline, so existing RPC calls `{ p_model_id }` continue to work.
DROP FUNCTION IF EXISTS public.publish_model(uuid);

CREATE OR REPLACE FUNCTION public.publish_model(
  p_model_id uuid,
  p_baseline jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pub public.published_models%ROWTYPE;
  src jsonb;
  v_version integer;
  v_model jsonb;
  v_schedules jsonb;
  v_now timestamptz := now();
  v_payload jsonb;
  v_baseline jsonb;
  v_engine_version text;
  v_exposed_paths text[];
  v_item jsonb;
  v_path text;
  v_value text;
  v_number numeric;
  v_min numeric;
  v_max numeric;
  v_count integer;
  v_bad_count integer;
  v_allowed_kinds text[] := ARRAY['range', 'sensitivity', 'scenarios', 'map'];
  v_allowed_metrics text[] := ARRAY[
    'summary.avgWait', 'summary.avgTimeInSystem', 'summary.served',
    'summary.servedRatio', 'summary.totalCost'
  ];
  c_baseline_cap integer := 262144;   -- 256 KB, serialized baseline snapshot
  c_payload_cap  integer := 1048576;  -- 1 MB, whole public payload
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.des_models m
    WHERE m.id = p_model_id AND m.owner_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Only the model owner may publish';
  END IF;

  SELECT * INTO pub FROM public.published_models
  WHERE model_id = p_model_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is no publish record for this model yet';
  END IF;

  SELECT v.model_json, v.version INTO src, v_version
  FROM public.model_versions v
  WHERE v.id = pub.released_version_id AND v.model_id = p_model_id;
  IF NOT FOUND OR src IS NULL THEN
    RAISE EXCEPTION 'Choose a saved version of this model before publishing';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', s.id, 'name', s.name, 'isDefault', s.is_default,
    'scheduleJson', s.schedule_json
  )), '[]'::jsonb) INTO v_schedules
  FROM public.model_schedules s WHERE s.model_id = p_model_id;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(src->'bEvents', '[]'::jsonb)) b,
      jsonb_array_elements(COALESCE(b->'schedules', '[]'::jsonb)) schedule
    WHERE schedule->>'scheduleRef' IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.model_schedules s
      WHERE s.model_id = p_model_id AND s.id::text = schedule->>'scheduleRef'
    )
  ) THEN
    RAISE EXCEPTION 'A timetable referenced by the selected version is missing';
  END IF;

  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO v_model
  FROM jsonb_each(src)
  WHERE key = ANY(ARRAY[
    'schemaVersion', 'entityTypes', 'stateVariables', 'bEvents', 'cEvents',
    'queues', 'containerTypes', 'distances', 'skills', 'goals', 'sections',
    'graph', 'experimentDefaults', 'timeUnit', 'epoch'
  ]);
  v_model := v_model || jsonb_build_object('dataSources', '[]'::jsonb);

  -- ── Exposed settings (existing curation) ───────────────────────────────────
  SELECT COALESCE(array_agg(e->>'path'), ARRAY[]::text[]) INTO v_exposed_paths
  FROM jsonb_array_elements(COALESCE(pub.exposed_params, '[]'::jsonb)) e
  WHERE e ? 'path' AND COALESCE(e->>'path', '') <> '';

  -- ── Baseline result (browser-computed, validated + size-capped) ────────────
  IF p_baseline IS NOT NULL AND jsonb_typeof(p_baseline) <> 'null' THEN
    IF jsonb_typeof(p_baseline) <> 'object' OR jsonb_typeof(p_baseline->'summary') <> 'object' THEN
      RAISE EXCEPTION 'The baseline result is not a valid run summary';
    END IF;
    v_engine_version := NULLIF(btrim(COALESCE(p_baseline->>'engine_version', '')), '');
    IF v_engine_version IS NOT NULL AND char_length(v_engine_version) > 64 THEN
      RAISE EXCEPTION 'The baseline result carries an invalid build fingerprint';
    END IF;
    v_baseline := p_baseline - 'engine_version';
    IF octet_length(v_baseline::text) > c_baseline_cap THEN
      RAISE EXCEPTION 'The baseline result exceeds the 256 KB cap';
    END IF;
  END IF;

  -- ── Scenario presets ───────────────────────────────────────────────────────
  IF jsonb_typeof(COALESCE(pub.published_scenarios, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Published scenarios must be an array';
  END IF;
  IF jsonb_array_length(COALESCE(pub.published_scenarios, '[]'::jsonb)) > 12 THEN
    RAISE EXCEPTION 'At most 12 published scenarios are allowed';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(pub.published_scenarios, '[]'::jsonb)) LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR COALESCE(v_item->>'id', '') = ''
       OR char_length(COALESCE(v_item->>'name', '')) NOT BETWEEN 1 AND 60
       OR jsonb_typeof(v_item->'values') <> 'object' THEN
      RAISE EXCEPTION 'A published scenario needs an id, a name and numeric values';
    END IF;
    FOR v_path, v_value IN SELECT key, value FROM jsonb_each_text(v_item->'values') LOOP
      IF NOT (v_path = ANY(v_exposed_paths)) THEN
        RAISE EXCEPTION 'A published scenario references a setting that is not exposed: %', v_path;
      END IF;
      BEGIN
        v_number := v_value::numeric;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'A published scenario value is not a number: %', v_path;
      END;
      v_min := NULL;
      v_max := NULL;
      SELECT (e->>'min')::numeric, (e->>'max')::numeric INTO v_min, v_max
      FROM jsonb_array_elements(COALESCE(pub.exposed_params, '[]'::jsonb)) e
      WHERE e->>'path' = v_path LIMIT 1;
      IF v_min IS NOT NULL AND v_number < v_min THEN
        RAISE EXCEPTION 'A published scenario value is below the allowed minimum: %', v_path;
      END IF;
      IF v_max IS NOT NULL AND v_number > v_max THEN
        RAISE EXCEPTION 'A published scenario value is above the allowed maximum: %', v_path;
      END IF;
    END LOOP;
  END LOOP;

  -- ── Featured experiments (fixed allowlisted menu only) ─────────────────────
  IF jsonb_typeof(COALESCE(pub.published_experiments, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Published experiments must be an array';
  END IF;
  IF jsonb_array_length(COALESCE(pub.published_experiments, '[]'::jsonb)) > 10 THEN
    RAISE EXCEPTION 'At most 10 published experiments are allowed';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(pub.published_experiments, '[]'::jsonb)) LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR COALESCE(v_item->>'id', '') = ''
       OR NOT (COALESCE(v_item->>'kind', '') = ANY(v_allowed_kinds)) THEN
      RAISE EXCEPTION 'A published experiment has an unknown kind';
    END IF;
    IF char_length(COALESCE(v_item->>'title', '')) > 120
       OR char_length(COALESCE(v_item->>'guidance', '')) > 300 THEN
      RAISE EXCEPTION 'A published experiment title or guidance is too long';
    END IF;
    IF COALESCE(v_item->>'metric', '') <> '' AND NOT (v_item->>'metric' = ANY(v_allowed_metrics)) THEN
      RAISE EXCEPTION 'A published experiment uses an unknown outcome metric';
    END IF;
    IF v_item->>'kind' = 'range' THEN
      IF COALESCE(v_item->>'path', '') = '' OR NOT (v_item->>'path' = ANY(v_exposed_paths)) THEN
        RAISE EXCEPTION 'A range experiment must reference an exposed setting';
      END IF;
    ELSIF v_item->>'kind' = 'map' THEN
      IF COALESCE(v_item->>'pathA', '') = '' OR COALESCE(v_item->>'pathB', '') = ''
         OR v_item->>'pathA' = v_item->>'pathB'
         OR NOT (v_item->>'pathA' = ANY(v_exposed_paths))
         OR NOT (v_item->>'pathB' = ANY(v_exposed_paths)) THEN
        RAISE EXCEPTION 'A map experiment must reference two different exposed settings';
      END IF;
    ELSIF v_item->>'kind' = 'sensitivity' AND v_item ? 'params' THEN
      IF jsonb_typeof(v_item->'params') <> 'array' OR jsonb_array_length(v_item->'params') > 8 THEN
        RAISE EXCEPTION 'A sensitivity experiment may reference at most 8 exposed settings';
      END IF;
      SELECT count(*) INTO v_bad_count
      FROM jsonb_array_elements_text(v_item->'params') p
      WHERE NOT (p = ANY(v_exposed_paths));
      IF v_bad_count > 0 THEN
        RAISE EXCEPTION 'A sensitivity experiment references a setting that is not exposed';
      END IF;
    END IF;
  END LOOP;

  -- ── Headline metrics ───────────────────────────────────────────────────────
  IF jsonb_typeof(COALESCE(pub.headline_metrics, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(pub.headline_metrics, '[]'::jsonb)) > 4 THEN
    RAISE EXCEPTION 'At most 4 headline metrics are allowed';
  END IF;
  SELECT count(*) INTO v_bad_count
  FROM jsonb_array_elements_text(COALESCE(pub.headline_metrics, '[]'::jsonb)) m
  WHERE NOT (m = ANY(v_allowed_metrics));
  IF v_bad_count > 0 THEN
    RAISE EXCEPTION 'A headline metric is not a recognised outcome';
  END IF;

  -- ── Assemble the snapshot; adds the ADR-027 fields to the explicit list ────
  v_payload := jsonb_build_object(
    'model_id', p_model_id, 'title', pub.title, 'summary', pub.summary,
    'description', pub.description, 'category', pub.category,
    'licence', pub.licence, 'cover_image_url', pub.cover_image_url,
    'author', (SELECT full_name FROM public.profiles WHERE id = auth.uid()),
    'released_version_id', pub.released_version_id, 'released_version', v_version,
    'release_notes', pub.release_notes, 'show_evidence_register', pub.show_evidence_register,
    'exposed_params', COALESCE(pub.exposed_params, '[]'::jsonb), 'published_at', v_now,
    'model', v_model, 'schedules', v_schedules,
    'registers', CASE WHEN pub.show_evidence_register THEN jsonb_build_object(
      'evidence', COALESCE(src->'evidence', '[]'::jsonb),
      'assumptions', COALESCE(src->'assumptions', '[]'::jsonb),
      'backingLinks', COALESCE(src->'backingLinks', '[]'::jsonb)
    ) ELSE NULL END,
    'published_scenarios', COALESCE(pub.published_scenarios, '[]'::jsonb),
    'published_experiments', COALESCE(pub.published_experiments, '[]'::jsonb),
    'headline_metrics', COALESCE(pub.headline_metrics, '[]'::jsonb),
    'show_goals', COALESCE(pub.show_goals, true),
    'baseline_result', v_baseline,
    'engine_version', v_engine_version
  );

  IF octet_length(v_payload::text) > c_payload_cap THEN
    RAISE EXCEPTION 'The published payload exceeds the 1 MB cap';
  END IF;

  UPDATE public.published_models SET
    owner_id = auth.uid(), status = 'published', published_at = v_now,
    released_schedules = v_schedules,
    public_payload = v_payload
  WHERE model_id = p_model_id RETURNING * INTO pub;
  RETURN to_jsonb(pub);
END;
$$;

REVOKE ALL ON FUNCTION public.publish_model(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_model(uuid, jsonb) TO authenticated;
