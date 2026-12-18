-- The Pages API authorizes the authenticated school before invoking this
-- service-only operation. Keep session metadata and its entire record set in
-- one transaction; a failed record insert must never erase earlier attendance.
CREATE OR REPLACE FUNCTION public.save_club_attendance(
  p_school_id uuid,
  p_club_id uuid,
  p_session_date date,
  p_session_topic text,
  p_actor_type text,
  p_actor_id uuid,
  p_records jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_attendance_id uuid;
  v_record jsonb;
BEGIN
  IF p_school_id IS NULL OR p_club_id IS NULL OR p_session_date IS NULL
    OR p_actor_id IS NULL OR p_actor_type IS NULL
    OR p_actor_type NOT IN ('admin', 'educator')
    OR p_session_topic IS NULL OR btrim(p_session_topic) = ''
    OR p_records IS NULL OR jsonb_typeof(p_records) <> 'array' THEN
    RAISE EXCEPTION 'Invalid attendance input' USING ERRCODE = '22023';
  END IF;

  -- The club lock also serializes first-time saves before a session exists.
  PERFORM 1 FROM public.clubs
    WHERE club_id = p_club_id AND school_id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Club is outside the active school' USING ERRCODE = '42501';
  END IF;
  IF p_actor_type = 'admin' THEN
    IF p_actor_id <> p_school_id THEN
      RAISE EXCEPTION 'Invalid school administrator' USING ERRCODE = '42501';
    END IF;
  ELSE
    PERFORM 1 FROM public.school_educators
      WHERE id = p_actor_id AND school_id = p_school_id AND account_status = 'active' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Educator is outside the active school' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_records) AS items(item)
    WHERE jsonb_typeof(item) <> 'object'
      OR jsonb_typeof(item->'learner_email') IS DISTINCT FROM 'string'
      OR btrim(item->>'learner_email') = ''
      OR jsonb_typeof(item->'status') IS DISTINCT FROM 'string'
      OR NOT (item ?& ARRAY['learner_email', 'status'])
      OR (item - ARRAY['learner_email', 'status']) <> '{}'::jsonb
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_records) AS items(item)
    GROUP BY item->>'learner_email' HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Invalid or duplicate attendance record' USING ERRCODE = '22023';
  END IF;

  -- Recheck mutable references inside the transaction, retaining their locks
  -- until persistence finishes. Row constraints own the supported status list.
  FOR v_record IN SELECT item FROM jsonb_array_elements(p_records) AS items(item)
    ORDER BY item->>'learner_email'
  LOOP
    PERFORM 1 FROM public.learners AS l
      JOIN public.club_memberships AS m ON m.learner_email = l.email
      WHERE l.email = v_record->>'learner_email' AND l.school_id = p_school_id
        AND l.is_deleted = false AND m.club_id = p_club_id AND m.status = 'active'
      FOR SHARE OF l, m;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Learner is not an active club member in this school' USING ERRCODE = '42501';
    END IF;
  END LOOP;

  INSERT INTO public.club_attendance (
    club_id, session_date, session_topic, created_by_type,
    created_by_educator_id, created_by_admin_id
  ) VALUES (
    p_club_id, p_session_date, p_session_topic, p_actor_type,
    CASE WHEN p_actor_type = 'educator' THEN p_actor_id END,
    CASE WHEN p_actor_type = 'admin' THEN p_actor_id END
  ) ON CONFLICT (club_id, session_date) DO UPDATE
    SET session_topic = EXCLUDED.session_topic
  RETURNING attendance_id INTO v_attendance_id;

  DELETE FROM public.club_attendance_records WHERE attendance_id = v_attendance_id;
  INSERT INTO public.club_attendance_records (
    attendance_id, learner_email, status, marked_by_type,
    marked_by_educator_id, marked_by_admin_id
  ) SELECT v_attendance_id, item->>'learner_email', item->>'status', p_actor_type,
      CASE WHEN p_actor_type = 'educator' THEN p_actor_id END,
      CASE WHEN p_actor_type = 'admin' THEN p_actor_id END
    FROM jsonb_array_elements(p_records) AS items(item);
  RETURN v_attendance_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_club_attendance(uuid, uuid, date, text, text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_club_attendance(uuid, uuid, date, text, text, uuid, jsonb)
  TO service_role;
