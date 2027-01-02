-- College Admin Events: register many learners for one event in a single, capacity-safe transaction.
-- Called only by the Worker (service_role) after it has resolved the admin's college from the login.
-- All-or-nothing: any failed check raises and nothing is inserted.
--
-- Raised messages are stable codes mapped to API errors in functions/api/college-admin/events.ts:
--   EVENT_NOT_FOUND       event does not exist in p_college_id
--   EVENT_NOT_OPEN        event status is not 'published'
--   INVALID_SELECTION     empty list or more than 2000 learners
--   LEARNER_OUT_OF_SCOPE  a learner is not an approved, non-deleted learner of p_college_id
--   CAPACITY_EXCEEDED     DETAIL = {"remaining": n, "requested": m}

CREATE OR REPLACE FUNCTION public.register_learners_for_event(
  p_event_id uuid,
  p_college_id uuid,
  p_learner_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  v_capacity integer;
  v_status text;
  v_ids uuid[];
  v_valid integer;
  v_registered integer;
  v_new uuid[];
  v_remaining integer;
BEGIN
  -- Lock the event row so concurrent bulk adds for the same event run one after another.
  SELECT capacity, status INTO v_capacity, v_status
  FROM college_events
  WHERE id = p_event_id AND college_id = p_college_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EVENT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_status IS DISTINCT FROM 'published' THEN RAISE EXCEPTION 'EVENT_NOT_OPEN' USING ERRCODE='P0001'; END IF;

  SELECT coalesce(array_agg(DISTINCT u.learner_id), '{}') INTO v_ids FROM unnest(p_learner_ids) AS u(learner_id) WHERE u.learner_id IS NOT NULL;
  IF cardinality(v_ids) = 0 OR cardinality(v_ids) > 2000 THEN
    RAISE EXCEPTION 'INVALID_SELECTION' USING ERRCODE='22023';
  END IF;

  SELECT count(*) INTO v_valid
  FROM learners
  WHERE id = ANY(v_ids) AND college_id = p_college_id
    AND is_deleted IS NOT TRUE AND approval_status = 'approved';
  IF v_valid <> cardinality(v_ids) THEN RAISE EXCEPTION 'LEARNER_OUT_OF_SCOPE' USING ERRCODE='42501'; END IF;

  SELECT coalesce(array_agg(u.learner_id), '{}') INTO v_new
  FROM unnest(v_ids) AS u(learner_id)
  WHERE NOT EXISTS (SELECT 1 FROM college_event_registrations r WHERE r.event_id = p_event_id AND r.learner_id = u.learner_id);

  SELECT count(*) INTO v_registered FROM college_event_registrations WHERE event_id = p_event_id;

  IF v_capacity IS NOT NULL AND v_registered + cardinality(v_new) > v_capacity THEN
    RAISE EXCEPTION 'CAPACITY_EXCEEDED' USING ERRCODE='P0001',
      DETAIL = json_build_object('remaining', greatest(v_capacity - v_registered, 0), 'requested', cardinality(v_new))::text;
  END IF;

  INSERT INTO college_event_registrations (event_id, learner_id)
  SELECT p_event_id, u.learner_id FROM unnest(v_new) AS u(learner_id)
  ON CONFLICT (event_id, learner_id) DO NOTHING;

  v_remaining := CASE WHEN v_capacity IS NULL THEN NULL ELSE v_capacity - v_registered - cardinality(v_new) END;

  RETURN jsonb_build_object(
    'added', cardinality(v_new),
    'already_registered', cardinality(v_ids) - cardinality(v_new),
    'remaining_capacity', v_remaining
  );
END $$;

REVOKE ALL ON FUNCTION public.register_learners_for_event(uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.register_learners_for_event(uuid,uuid,uuid[]) TO service_role;
