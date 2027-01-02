-- Skip former-school learners without blocking eligible certificate recipients.
-- Generate certificates from committed results, with serialized, repeatable retries.
-- Existing certificate identifiers are preserved and only newly issued rows are returned.
CREATE OR REPLACE FUNCTION public.generate_competition_certificates_with_summary(
  p_school_id uuid, p_comp_id uuid, p_issuer_type text, p_issuer_id uuid
) RETURNS jsonb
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
  created_certificates jsonb := '[]'::jsonb;
  skipped_learners jsonb := '[]'::jsonb;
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
    -- A historical result may belong to a learner who has since left the school.
    -- Do not issue or modify their certificate, or mark their result as issued.
    PERFORM 1 FROM public.learners WHERE email = result.learner_email
      AND school_id = p_school_id AND is_deleted = false FOR SHARE;
    IF NOT FOUND THEN
      skipped_learners := skipped_learners || jsonb_build_array(result.learner_email);
      CONTINUE;
    END IF;
    IF result.score IS NULL OR result.score < 1 OR result.score > 100 THEN
      RAISE EXCEPTION 'Invalid saved score' USING ERRCODE = '22023';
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
      created_certificates := created_certificates || jsonb_build_array(to_jsonb(saved));
    END IF;
    UPDATE public.competition_results SET certificate_issued = true
      WHERE comp_id = p_comp_id AND learner_email = result.learner_email;
  END LOOP;
  IF result_count = 0 THEN
    RAISE EXCEPTION 'No saved results exist for this competition' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('certificates', created_certificates, 'skippedLearners', skipped_learners);
END;
$function$;
REVOKE ALL ON FUNCTION public.generate_competition_certificates_with_summary(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_competition_certificates_with_summary(uuid, uuid, text, uuid) TO service_role;

-- Preserve the existing RPC contract for older callers: newly created rows only.
CREATE OR REPLACE FUNCTION public.generate_competition_certificates(
  p_school_id uuid, p_comp_id uuid, p_issuer_type text, p_issuer_id uuid
) RETURNS SETOF public.club_certificates
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT certificates.*
  FROM jsonb_populate_recordset(NULL::public.club_certificates,
    public.generate_competition_certificates_with_summary(p_school_id, p_comp_id, p_issuer_type, p_issuer_id)->'certificates'
  ) AS certificates;
$function$;
REVOKE ALL ON FUNCTION public.generate_competition_certificates(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_competition_certificates(uuid, uuid, text, uuid) TO service_role;
