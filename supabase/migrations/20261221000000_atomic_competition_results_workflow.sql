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

  -- Evaluate the current India calendar date after any row-lock wait. The API's
  -- earlier check cannot authorize a save against a concurrently changed date.
  IF checked_status = 'cancelled' OR checked_date IS NULL OR checked_date < DATE '2000-01-01'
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

-- Generate certificates from committed results, with serialized, repeatable retries.
-- Existing certificate identifiers are preserved and only newly issued rows are returned.
CREATE OR REPLACE FUNCTION public.generate_competition_certificates(
  p_school_id uuid, p_comp_id uuid, p_issuer_type text, p_issuer_id uuid
) RETURNS SETOF public.club_certificates
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  competition public.competitions;
  result public.competition_results;
  existing public.club_certificates;
  saved public.club_certificates;
  certificate_title text;
  certificate_description text;
  certificate_metadata jsonb;
  result_count integer := 0;
BEGIN
  IF p_issuer_type NOT IN ('admin', 'educator') OR p_issuer_type IS NULL OR p_issuer_id IS NULL THEN
    RAISE EXCEPTION 'Invalid issuer' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO competition FROM public.competitions
    WHERE comp_id = p_comp_id AND school_id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Competition is outside the active school' USING ERRCODE = '42501';
  END IF;
  IF competition.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Save results and complete the competition before generating certificates' USING ERRCODE = '40001';
  END IF;

  -- The competition lock also serializes result saves and concurrent certificate requests.
  -- Historical duplicate results are read consistently without adding further duplicates.
  FOR result IN SELECT DISTINCT ON (learner_email) * FROM public.competition_results
    WHERE comp_id = p_comp_id ORDER BY learner_email, recorded_at DESC NULLS LAST, result_id DESC
  LOOP
    result_count := result_count + 1;
    IF result.score IS NULL OR result.score < 1 OR result.score > 100 THEN
      RAISE EXCEPTION 'Invalid saved score' USING ERRCODE = '22023';
    END IF;
    PERFORM 1 FROM public.learners WHERE email = result.learner_email
      AND school_id = p_school_id AND is_deleted = false FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Result learner is outside the active school' USING ERRCODE = '42501';
    END IF;
    certificate_title := left(competition.name || ' - ' || coalesce(result.award, 'Certificate of Participation'), 255);
    certificate_description := 'Awarded for achieving ' || coalesce(result.award, 'Certificate of Participation') || ' in ' || competition.name;
    certificate_metadata := jsonb_build_object(
      'rank', result.rank, 'score', result.score, 'award', result.award,
      'competition_level', competition.level, 'competition_category', competition.category,
      'competition_date', competition.competition_date, 'performance_notes', result.performance_notes
    );
    SELECT * INTO existing FROM public.club_certificates
      WHERE school_id = p_school_id AND related_comp_id = p_comp_id
        AND learner_email = result.learner_email AND certificate_type = 'competition'
      ORDER BY certificate_id LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      -- Preserve credentials and dates on a retry; invalidate cached artwork only on changes.
      UPDATE public.club_certificates SET title = certificate_title, description = certificate_description,
        issuer = competition.name, metadata = certificate_metadata,
        certificate_pdf_url = NULL, certificate_image_url = NULL
        WHERE certificate_id = existing.certificate_id AND (
          title IS DISTINCT FROM certificate_title OR description IS DISTINCT FROM certificate_description
          OR issuer IS DISTINCT FROM competition.name OR metadata IS DISTINCT FROM certificate_metadata
        );
    ELSE
      INSERT INTO public.club_certificates (
        learner_email, school_id, title, description, certificate_type, issuer, issued_date,
        related_comp_id, template_used, metadata, issued_by_type, issued_by_educator_id, issued_by_admin_id
      ) VALUES (
        result.learner_email, p_school_id, certificate_title, certificate_description, 'competition', competition.name,
        (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date, p_comp_id, 'competition_standard', certificate_metadata,
        p_issuer_type, CASE WHEN p_issuer_type = 'educator' THEN p_issuer_id END,
        CASE WHEN p_issuer_type = 'admin' THEN p_issuer_id END
      ) RETURNING * INTO saved;
      RETURN NEXT saved;
    END IF;
    UPDATE public.competition_results SET certificate_issued = true
      WHERE comp_id = p_comp_id AND learner_email = result.learner_email;
  END LOOP;
  IF result_count = 0 THEN
    RAISE EXCEPTION 'No saved results exist for this competition' USING ERRCODE = '22023';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.generate_competition_certificates(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_competition_certificates(uuid, uuid, text, uuid) TO service_role;
