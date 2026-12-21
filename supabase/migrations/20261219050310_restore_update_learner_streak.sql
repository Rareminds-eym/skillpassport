-- functions/api/streak calls public.update_learner_streak(p_learner_id, p_activity_date)
-- for POST /api/streak/:learnerId/complete and the daily streak processor, but the
-- function no longer exists: it was created as update_student_streak, renamed by
-- the students→learners migration, and dropped when the legacy schema files were
-- removed, so the squashed baseline never defined it. Every streak completion
-- therefore failed with "Could not find the function".
--
-- Restore it with its original behaviour against learner_streaks. EXECUTE is
-- limited to service_role: the only caller is the Functions layer, which verifies
-- that the learner belongs to the authenticated user before calling it.
CREATE OR REPLACE FUNCTION public.update_learner_streak(
  p_learner_id uuid,
  p_activity_date date DEFAULT CURRENT_DATE
) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path = public, pg_temp
    AS $$
DECLARE
  v_streak_record RECORD;
  v_new_streak INTEGER;
  v_new_longest INTEGER;
BEGIN
  SELECT * INTO v_streak_record
  FROM public.learner_streaks
  WHERE learner_id = p_learner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.learner_streaks (learner_id, current_streak, longest_streak, last_activity_date, streak_completed_today)
    VALUES (p_learner_id, 1, 1, p_activity_date, TRUE)
    RETURNING current_streak, longest_streak INTO v_new_streak, v_new_longest;
    RETURN jsonb_build_object(
      'success', TRUE,
      'current_streak', v_new_streak,
      'longest_streak', v_new_longest,
      'streak_broken', FALSE
    );
  END IF;

  IF p_activity_date = CURRENT_DATE THEN
    IF v_streak_record.streak_completed_today = TRUE THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'current_streak', v_streak_record.current_streak,
        'longest_streak', v_streak_record.longest_streak,
        'streak_broken', FALSE,
        'message', 'Already completed today'
      );
    END IF;

    IF v_streak_record.last_activity_date = CURRENT_DATE - INTERVAL '1 day'
       OR v_streak_record.last_activity_date = CURRENT_DATE
       OR v_streak_record.last_activity_date IS NULL THEN
      v_new_streak := v_streak_record.current_streak + 1;
    ELSE
      v_new_streak := 1;
    END IF;

    v_new_longest := GREATEST(v_streak_record.longest_streak, v_new_streak);

    UPDATE public.learner_streaks
    SET current_streak = v_new_streak,
        longest_streak = v_new_longest,
        last_activity_date = p_activity_date,
        streak_completed_today = TRUE
    WHERE learner_id = p_learner_id;

    RETURN jsonb_build_object(
      'success', TRUE,
      'current_streak', v_new_streak,
      'longest_streak', v_new_longest,
      'streak_broken', v_new_streak = 1 AND v_streak_record.current_streak > 1
    );
  END IF;

  RETURN jsonb_build_object(
    'success', FALSE,
    'message', 'Activity date is not today',
    'current_streak', v_streak_record.current_streak,
    'longest_streak', v_streak_record.longest_streak
  );
END;
$$;

COMMENT ON FUNCTION public.update_learner_streak(uuid, date) IS 'Updates a learner''s streak when they complete an activity';

REVOKE ALL ON FUNCTION public.update_learner_streak(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_learner_streak(uuid, date) TO service_role;
