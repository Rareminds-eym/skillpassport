-- Return a distinct cancellation error after locking the latest competition state.
-- Save results and completion together, retaining the locked date check.
-- Repeated submissions resolve to the existing per-learner result.
-- Only the trusted backend may call this function after resolving academic identity.
CREATE OR REPLACE FUNCTION public.save_competition_results_batch(
  p_school_id uuid, p_comp_id uuid, p_results jsonb
) RETURNS SETOF public.competition_results
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  item jsonb;
  candidate public.competition_results;
  saved public.competition_results;
  seen_ids uuid[] := ARRAY[]::uuid[];
  target_id uuid;
  checked_date date;
  checked_status text;
  seen_learners text[] := ARRAY[]::text[];
BEGIN
  IF p_results IS NULL OR jsonb_typeof(p_results) <> 'array' THEN
    RAISE EXCEPTION 'Results must be an array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_results) = 0 THEN
    RAISE EXCEPTION 'At least one result is required' USING ERRCODE = '22023';
  END IF;
  -- Serialize batches for this competition and prevent its ownership changing mid-save.
  SELECT competition_date, status INTO checked_date, checked_status FROM public.competitions
    WHERE comp_id = p_comp_id AND school_id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Competition is outside the active school' USING ERRCODE = '42501';
  END IF;

  IF checked_status = 'cancelled' THEN
    RAISE EXCEPTION 'Results cannot be saved because this competition is cancelled.'
      USING ERRCODE = 'P2001';
  END IF;

  -- Evaluate the current India calendar date after any row-lock wait. The API's
  -- earlier check cannot authorize a save against a concurrently changed date.
  IF checked_date IS NULL OR checked_date < DATE '2000-01-01'
    OR checked_date > DATE '2100-12-31'
    OR checked_date > (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'Competition schedule changed. Refresh and try saving results again.'
      USING ERRCODE = '40001';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_results) LOOP
    IF jsonb_typeof(item) <> 'object' OR EXISTS (
      SELECT 1 FROM jsonb_object_keys(item) AS fields(key)
      WHERE key <> ALL (ARRAY['result_id','comp_id','registration_id','learner_email','rank','score',
        'award','category','performance_notes','recorded_by_type','recorded_by_educator_id','recorded_by_admin_id'])
    ) THEN
      RAISE EXCEPTION 'Unsupported result fields' USING ERRCODE = '22023';
    END IF;
    IF item ? 'comp_id' AND (item->>'comp_id')::uuid IS DISTINCT FROM p_comp_id THEN
      RAISE EXCEPTION 'Result competition mismatch' USING ERRCODE = '42501';
    END IF;
    target_id := (item->>'result_id')::uuid;
    IF target_id IS NULL THEN
      SELECT result_id INTO target_id FROM public.competition_results
        WHERE comp_id = p_comp_id AND learner_email = item->>'learner_email'
        ORDER BY recorded_at DESC NULLS LAST, result_id DESC LIMIT 1 FOR UPDATE;
    END IF;
    candidate := NULL;
    IF target_id IS NOT NULL THEN
      IF target_id = ANY(seen_ids) THEN
        RAISE EXCEPTION 'Duplicate result ID' USING ERRCODE = '22023';
      END IF;
      seen_ids := array_append(seen_ids, target_id);
      SELECT * INTO candidate FROM public.competition_results
        WHERE result_id = target_id AND comp_id = p_comp_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Result is outside this competition' USING ERRCODE = '42501';
      END IF;
      IF item ? 'learner_email' AND item->>'learner_email' IS DISTINCT FROM candidate.learner_email THEN
        RAISE EXCEPTION 'Result learner cannot be changed' USING ERRCODE = '22023';
      END IF;
    END IF;
    candidate := jsonb_populate_record(candidate, item);
    IF jsonb_typeof(item->'score') IS DISTINCT FROM 'number' OR candidate.score IS NULL
      OR (item->>'score')::numeric < 1 OR (item->>'score')::numeric > 100 THEN
      RAISE EXCEPTION 'Score must be between 1 and 100' USING ERRCODE = '22023';
    END IF;
    IF candidate.learner_email IS NULL OR btrim(candidate.learner_email) = '' THEN
      RAISE EXCEPTION 'Learner email is required' USING ERRCODE = '22023';
    END IF;
    IF candidate.learner_email = ANY(seen_learners) THEN
      RAISE EXCEPTION 'Duplicate result learner' USING ERRCODE = '22023';
    END IF;
    seen_learners := array_append(seen_learners, candidate.learner_email);
    PERFORM 1 FROM public.learners WHERE email = candidate.learner_email
      AND school_id = p_school_id AND is_deleted = false FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Learner is outside the active school' USING ERRCODE = '42501';
    END IF;
    IF candidate.registration_id IS NOT NULL THEN
      PERFORM 1 FROM public.competition_registrations WHERE registration_id = candidate.registration_id
        AND comp_id = p_comp_id AND learner_email = candidate.learner_email FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Registration does not match competition and learner' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF target_id IS NULL THEN
      INSERT INTO public.competition_results (comp_id, registration_id, learner_email, rank, score,
        award, category, performance_notes, recorded_by_type, recorded_by_educator_id, recorded_by_admin_id)
      VALUES (p_comp_id, candidate.registration_id, candidate.learner_email, candidate.rank, candidate.score,
        candidate.award, candidate.category, candidate.performance_notes, candidate.recorded_by_type,
        candidate.recorded_by_educator_id, candidate.recorded_by_admin_id)
      RETURNING * INTO saved;
    ELSE
      UPDATE public.competition_results SET registration_id = candidate.registration_id,
        learner_email = candidate.learner_email, rank = candidate.rank, score = candidate.score,
        award = candidate.award, category = candidate.category, performance_notes = candidate.performance_notes,
        recorded_by_type = candidate.recorded_by_type, recorded_by_educator_id = candidate.recorded_by_educator_id,
        recorded_by_admin_id = candidate.recorded_by_admin_id, certificate_issued = false
      WHERE result_id = target_id AND comp_id = p_comp_id RETURNING * INTO saved;
    END IF;
    RETURN NEXT saved;
  END LOOP;
  UPDATE public.competitions SET status = 'completed' WHERE comp_id = p_comp_id AND school_id = p_school_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.save_competition_results_batch(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_competition_results_batch(uuid, uuid, jsonb) TO service_role;
