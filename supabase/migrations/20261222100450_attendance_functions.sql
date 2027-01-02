-- Attendance PRD v1.2, step M4: the database functions every attendance write goes through.
-- File name note: the TSD called this 20261222100300_..., but it uses the corrections and leave tables
-- from M5 (20261222100400), so it is numbered after M5 to run after it.
--
-- Rules for every function here:
--   * SECURITY INVOKER, executable by service_role only (same pattern as import_training_attendance_records).
--   * The API passes the caller's identity (from the JWT) and has already checked who may mark.
--     The functions check the rules that must hold whoever calls: state, completeness, future date, self-approval.
--   * Every failure raises an exception with the message "CODE: text". The API reads the code before
--     the colon (VALIDATION_ERROR, NOT_FOUND, FORBIDDEN, SELF_APPROVAL, INVALID_STATE, ALREADY_SUBMITTED,
--     REGISTER_LOCKED, DUPLICATE_REGISTER, INCOMPLETE_ROSTER, FUTURE_DATE). A failure rolls back everything.
--
-- Not in this file (they need decisions that are not made yet):
--   * revise_register (an edit inside the lock window): the lock_rules format is not approved.
--   * the effect of an approved leave on attendance units: waits for the answer on pending requests (Q3).
--   * the policy lookup for a register: waits for the answer on cohort scope (Q2); the API passes policy_id.
--   * generate_school_registers (M4b): waits for the dated roster and school holidays (Q9, Q11).

-- ---------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.attendance_fail(p_code text, p_message text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '%: %', p_code, p_message USING ERRCODE = 'P0001';
END;
$$;

-- "Today" for the future-date rule: the policy timezone, or Asia/Kolkata when there is no policy or the policy has
-- no timezone. UTC was refused marking until about 05:30 India time every morning. Asia/Kolkata is an interim
-- default until Product answers open question Q20 (which timezone decides "today").
CREATE OR REPLACE FUNCTION public.attendance_local_today(p_policy_id uuid)
RETURNS date
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (now() AT TIME ZONE coalesce(
    nullif((SELECT timezone FROM public.attendance_policies WHERE id = p_policy_id), ''), 'Asia/Kolkata'))::date;
$$;

-- A register or session can be marked only while open or draft, and not for a future date (PRD FR-02).
CREATE OR REPLACE FUNCTION public.attendance_check_markable(p_state text, p_date date, p_policy_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_state IN ('submitted', 'revised') THEN
    PERFORM public.attendance_fail('ALREADY_SUBMITTED', 'attendance is already submitted');
  ELSIF p_state = 'locked' THEN
    PERFORM public.attendance_fail('REGISTER_LOCKED', 'the register is locked; use a correction');
  ELSIF p_state NOT IN ('open', 'draft') THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'the register must be open before marking (state is ' || p_state || ')');
  END IF;
  IF p_date > public.attendance_local_today(p_policy_id) THEN
    PERFORM public.attendance_fail('FUTURE_DATE', 'the register date is after today');
  END IF;
END;
$$;

-- Checks a list of marks: [{learner_id, status, time_in?, remarks?}].
-- p_complete = true (submit): every expected learner has a status, no extra learners, no duplicates.
-- p_complete = false (draft): marks may be partial; any status that is present must be valid.
CREATE OR REPLACE FUNCTION public.attendance_validate_marks(p_records jsonb, p_expected uuid[], p_complete boolean)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  r jsonb;
  ids uuid[] := '{}';
  sid text;
  st text;
BEGIN
  IF p_records IS NULL OR jsonb_typeof(p_records) <> 'array' OR jsonb_array_length(p_records) = 0 THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'records must be a non-empty list');
  END IF;
  IF p_expected IS NOT NULL AND jsonb_array_length(p_records) > cardinality(p_expected) THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'more records than learners on the roster');
  END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(p_records) LOOP
    IF jsonb_typeof(r) <> 'object' THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'each record must be an object');
    END IF;
    sid := r->>'learner_id';
    IF sid IS NULL OR sid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'each record needs a valid learner_id');
    END IF;
    IF sid::uuid = ANY (ids) THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'a learner appears twice');
    END IF;
    ids := ids || sid::uuid;
    st := r->>'status';
    IF st IS NULL THEN
      IF p_complete THEN
        PERFORM public.attendance_fail('INCOMPLETE_ROSTER', 'every learner needs a status');
      END IF;
    ELSIF st NOT IN ('present', 'absent', 'late', 'excused') THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'unknown status');
    END IF;
  END LOOP;

  IF p_complete THEN
    IF p_expected IS NULL OR cardinality(p_expected) = 0 THEN
      PERFORM public.attendance_fail('INCOMPLETE_ROSTER', 'the roster is empty');
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(p_expected) u WHERE NOT (u = ANY (ids)))
       OR EXISTS (SELECT 1 FROM unnest(ids) u WHERE NOT (u = ANY (p_expected))) THEN
      PERFORM public.attendance_fail('INCOMPLETE_ROSTER', 'the marks do not match the roster');
    END IF;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------------------------------
-- School register: create, open
-- ---------------------------------------------------------------------------------------------------

-- Creates a scheduled school register on demand. Scheduling a future date is allowed.
CREATE OR REPLACE FUNCTION public.create_school_register(
  p_school_id uuid, p_class_id uuid, p_unit text, p_slot_id uuid, p_part text, p_date date,
  p_assigned_educator_id uuid, p_policy_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  pol public.attendance_policies%ROWTYPE;
BEGIN
  IF p_unit IS NULL OR p_unit NOT IN ('period', 'daily', 'am_pm') OR p_date IS NULL THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'unit and date are required');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.school_classes WHERE id = p_class_id AND school_id = p_school_id) THEN
    PERFORM public.attendance_fail('FORBIDDEN', 'the class does not belong to this school');
  END IF;
  IF p_unit = 'period' AND NOT EXISTS (SELECT 1 FROM public.timetable_slots WHERE id = p_slot_id AND class_id = p_class_id) THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'the slot does not belong to this class');
  END IF;

  -- With an applicable policy, the register unit must match the policy unit. With none, any unit is accepted.
  IF p_policy_id IS NOT NULL THEN
    SELECT * INTO pol FROM public.attendance_policies WHERE id = p_policy_id;
    IF NOT FOUND OR pol.school_id IS DISTINCT FROM p_school_id OR pol.state <> 'approved' THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'the policy is not an approved policy of this school');
    END IF;
    IF pol.attendance_unit IS NOT NULL AND pol.attendance_unit <> p_unit THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'the register unit differs from the policy unit');
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.attendance_registers
      (school_id, class_id, attendance_unit, slot_id, session_part, register_date, assigned_educator_id, policy_id)
    VALUES
      (p_school_id, p_class_id, p_unit, p_slot_id, p_part, p_date, p_assigned_educator_id, p_policy_id)
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      PERFORM public.attendance_fail('DUPLICATE_REGISTER', 'a register for this class, date and unit already exists');
    WHEN check_violation THEN
      PERFORM public.attendance_fail('VALIDATION_ERROR', 'the slot or session part does not fit the unit');
  END;
  RETURN v_id;
END;
$$;

-- scheduled -> open for either kind ('school' register or 'college' session). Already open or draft is a no-op.
CREATE OR REPLACE FUNCTION public.open_register(p_kind text, p_id uuid, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_state text;
  v_date date;
  v_policy uuid;
BEGIN
  IF p_kind = 'school' THEN
    SELECT state, register_date, policy_id INTO v_state, v_date, v_policy
      FROM public.attendance_registers WHERE id = p_id FOR UPDATE;
  ELSIF p_kind = 'college' THEN
    SELECT state, date, policy_id INTO v_state, v_date, v_policy
      FROM public.college_attendance_sessions WHERE id = p_id FOR UPDATE;
  ELSE
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'kind must be school or college');
  END IF;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'register not found'); END IF;

  IF v_state IN ('open', 'draft') THEN
    RETURN jsonb_build_object('state', v_state);
  ELSIF v_state IN ('submitted', 'revised') THEN
    PERFORM public.attendance_fail('ALREADY_SUBMITTED', 'attendance is already submitted');
  ELSIF v_state = 'locked' THEN
    PERFORM public.attendance_fail('REGISTER_LOCKED', 'the register is locked; use a correction');
  ELSIF v_state <> 'scheduled' THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'a ' || v_state || ' register cannot be opened');
  END IF;

  -- A college session takes the approved institution policy for its date when it is opened (school registers
  -- get theirs when the API creates them). Done before the date check so the policy timezone decides "today".
  IF p_kind = 'college' AND v_policy IS NULL THEN
    SELECT public.resolve_attendance_policy('college', college_id, v_date) INTO v_policy
      FROM public.college_attendance_sessions WHERE id = p_id AND college_id IS NOT NULL;
    IF v_policy IS NOT NULL THEN
      UPDATE public.college_attendance_sessions SET policy_id = v_policy WHERE id = p_id;
    END IF;
  END IF;

  IF v_date > public.attendance_local_today(v_policy) THEN
    PERFORM public.attendance_fail('FUTURE_DATE', 'the register date is after today');
  END IF;

  IF p_kind = 'school' THEN
    UPDATE public.attendance_registers SET state = 'open' WHERE id = p_id;
  ELSE
    UPDATE public.college_attendance_sessions SET state = 'open' WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('state', 'open');
END;
$$;

-- ---------------------------------------------------------------------------------------------------
-- Draft, submit
-- ---------------------------------------------------------------------------------------------------

-- Saves partial marks in draft_marks only. Drafts never reach reports (PRD 8.3).
CREATE OR REPLACE FUNCTION public.save_attendance_draft(p_kind text, p_id uuid, p_marks jsonb, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_state text;
  v_date date;
  v_policy uuid;
BEGIN
  IF p_kind = 'school' THEN
    SELECT state, register_date, policy_id INTO v_state, v_date, v_policy
      FROM public.attendance_registers WHERE id = p_id FOR UPDATE;
  ELSIF p_kind = 'college' THEN
    SELECT state, date, policy_id INTO v_state, v_date, v_policy
      FROM public.college_attendance_sessions WHERE id = p_id FOR UPDATE;
  ELSE
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'kind must be school or college');
  END IF;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'register not found'); END IF;

  PERFORM public.attendance_check_markable(v_state, v_date, v_policy);
  PERFORM public.attendance_validate_marks(p_marks, NULL, false);

  IF p_kind = 'school' THEN
    UPDATE public.attendance_registers SET draft_marks = p_marks, state = 'draft' WHERE id = p_id;
  ELSE
    UPDATE public.college_attendance_sessions SET draft_marks = p_marks, state = 'draft' WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('state', 'draft');
END;
$$;

-- Throws away a saved draft: the register goes back to open with no draft marks (PRD 8.3 "Open <-> Draft: discard draft").
-- Only a draft can be discarded. An open or scheduled register has nothing to discard and is left as it is.
-- Submitted, locked and cancelled registers are refused with the same codes as marking.
CREATE OR REPLACE FUNCTION public.discard_attendance_draft(p_kind text, p_id uuid, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_state text;
  v_date date;
  v_policy uuid;
BEGIN
  IF p_kind = 'school' THEN
    SELECT state, register_date, policy_id INTO v_state, v_date, v_policy
      FROM public.attendance_registers WHERE id = p_id FOR UPDATE;
  ELSIF p_kind = 'college' THEN
    SELECT state, date, policy_id INTO v_state, v_date, v_policy
      FROM public.college_attendance_sessions WHERE id = p_id FOR UPDATE;
  ELSE
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'kind must be school or college');
  END IF;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'register not found'); END IF;

  IF v_state IN ('scheduled', 'open') THEN
    RETURN jsonb_build_object('state', v_state);
  END IF;
  PERFORM public.attendance_check_markable(v_state, v_date, v_policy);

  IF p_kind = 'school' THEN
    UPDATE public.attendance_registers SET draft_marks = NULL, state = 'open' WHERE id = p_id;
  ELSE
    UPDATE public.college_attendance_sessions SET draft_marks = NULL, state = 'open' WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('state', 'open');
END;
$$;

-- One transaction: check state, date and completeness, save every mark, mark the register submitted.
-- p_expected_ids is the roster the API computed on the server. p_educator_id is school_educators.id of the marker.
CREATE OR REPLACE FUNCTION public.submit_school_register(
  p_register_id uuid, p_records jsonb, p_expected_ids uuid[], p_actor uuid, p_educator_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  reg public.attendance_registers%ROWTYPE;
BEGIN
  SELECT * INTO reg FROM public.attendance_registers WHERE id = p_register_id FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'register not found'); END IF;

  PERFORM public.attendance_check_markable(reg.state, reg.register_date, reg.policy_id);
  PERFORM public.attendance_validate_marks(p_records, p_expected_ids, true);

  INSERT INTO public.attendance_records
    (learner_id, school_id, date, status, mode, time_in, marked_by, remarks, slot_id, register_id)
  SELECT (r->>'learner_id')::uuid, reg.school_id, reg.register_date, r->>'status', 'manual',
         NULLIF(r->>'time_in', '')::time, p_actor, NULLIF(r->>'remarks', ''), reg.slot_id, reg.id
  FROM jsonb_array_elements(p_records) AS r
  -- Marks saved before registers existed already hold this learner, date and period: take them over.
  ON CONFLICT (learner_id, date, slot_id) DO UPDATE
    SET status = EXCLUDED.status, mode = EXCLUDED.mode, time_in = EXCLUDED.time_in, remarks = EXCLUDED.remarks,
        marked_by = EXCLUDED.marked_by, register_id = EXCLUDED.register_id;

  UPDATE public.attendance_registers
     SET state = 'submitted', actual_educator_id = p_educator_id, draft_marks = NULL
   WHERE id = reg.id;

  RETURN jsonb_build_object('submitted', true, 'counts', (
    SELECT jsonb_build_object(
      'present', count(*) FILTER (WHERE r->>'status' = 'present'),
      'absent', count(*) FILTER (WHERE r->>'status' = 'absent'),
      'late', count(*) FILTER (WHERE r->>'status' = 'late'),
      'excused', count(*) FILTER (WHERE r->>'status' = 'excused'),
      'total', count(*))
    FROM jsonb_array_elements(p_records) AS r));
END;
$$;

-- Same rules for a college session. Session fields (subject, program, faculty, college) come from the session
-- row, never from the request. Learner name and roll number come from the API's roster.
-- Platform-staff sessions carry organization_staff_id on every record, as check_teaching_attendance_source requires.
CREATE OR REPLACE FUNCTION public.submit_college_session(
  p_session_id uuid, p_records jsonb, p_expected_ids uuid[], p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  ses public.college_attendance_sessions%ROWTYPE;
BEGIN
  SELECT * INTO ses FROM public.college_attendance_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'session not found'); END IF;

  PERFORM public.attendance_check_markable(ses.state, ses.date, ses.policy_id);
  PERFORM public.attendance_validate_marks(p_records, p_expected_ids, true);

  -- total_learners first: the existing row trigger uses it to recompute the session percentage as rows arrive.
  UPDATE public.college_attendance_sessions SET total_learners = jsonb_array_length(p_records) WHERE id = ses.id;

  -- Upsert: platform-staff sessions can already hold unmarked rows (status null).
  INSERT INTO public.college_attendance_records
    (session_id, learner_id, learner_name, roll_number, department_name, program_name, program_code, program_id,
     semester, section, date, status, time_in, subject_name, subject_code, faculty_id, faculty_name, location,
     remarks, marked_by, marked_at, college_id, organization_staff_id)
  SELECT ses.id, (r->>'learner_id')::uuid, coalesce(r->>'learner_name', ''), coalesce(r->>'roll_number', ''),
         ses.department_name, ses.program_name, ses.program_code, ses.program_id,
         ses.semester, ses.section, ses.date, r->>'status', NULLIF(r->>'time_in', '')::time,
         ses.subject_name, ses.subject_code, ses.faculty_id, ses.faculty_name, ses.room_number,
         NULLIF(r->>'remarks', ''), p_actor, now(), ses.college_id,
         CASE WHEN ses.instructor_source = 'platform_staff' THEN ses.organization_staff_id END
  FROM jsonb_array_elements(p_records) AS r
  ON CONFLICT (session_id, learner_id) DO UPDATE
    SET status = EXCLUDED.status, time_in = EXCLUDED.time_in, remarks = EXCLUDED.remarks,
        marked_by = EXCLUDED.marked_by, marked_at = EXCLUDED.marked_at,
        learner_name = EXCLUDED.learner_name, roll_number = EXCLUDED.roll_number;

  -- state = submitted also makes the sync trigger set status = completed.
  UPDATE public.college_attendance_sessions SET state = 'submitted', draft_marks = NULL WHERE id = ses.id;

  RETURN jsonb_build_object('submitted', true, 'counts', (
    SELECT jsonb_build_object(
      'present', count(*) FILTER (WHERE r->>'status' = 'present'),
      'absent', count(*) FILTER (WHERE r->>'status' = 'absent'),
      'late', count(*) FILTER (WHERE r->>'status' = 'late'),
      'excused', count(*) FILTER (WHERE r->>'status' = 'excused'),
      'total', count(*))
    FROM jsonb_array_elements(p_records) AS r));
END;
$$;

-- ---------------------------------------------------------------------------------------------------
-- Cancel, lock
-- ---------------------------------------------------------------------------------------------------

-- Cancel before submit, with a reason and who (PRD 8.3). Submitted or locked attendance is corrected, not cancelled.
CREATE OR REPLACE FUNCTION public.cancel_register(p_kind text, p_id uuid, p_actor uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_state text;
BEGIN
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'a cancel reason is required');
  END IF;
  IF p_actor IS NULL THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'who cancelled is required');
  END IF;

  IF p_kind = 'school' THEN
    SELECT state INTO v_state FROM public.attendance_registers WHERE id = p_id FOR UPDATE;
  ELSIF p_kind = 'college' THEN
    SELECT state INTO v_state FROM public.college_attendance_sessions WHERE id = p_id FOR UPDATE;
  ELSE
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'kind must be school or college');
  END IF;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'register not found'); END IF;

  IF v_state NOT IN ('scheduled', 'open', 'draft') THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'a ' || v_state || ' register cannot be cancelled');
  END IF;

  IF p_kind = 'school' THEN
    UPDATE public.attendance_registers
       SET state = 'cancelled', cancelled_by = p_actor, cancelled_reason = btrim(p_reason) WHERE id = p_id;
  ELSE
    UPDATE public.college_attendance_sessions
       SET state = 'cancelled', cancelled_by = p_actor, cancelled_reason = btrim(p_reason) WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('state', 'cancelled');
END;
$$;

-- submitted -> locked. Who may lock (policy deadline or an authorized role) is decided by the API.
-- A revised register is not locked again here: what follows a revise is an open question (Q14).
CREATE OR REPLACE FUNCTION public.lock_register(p_kind text, p_id uuid, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_state text;
BEGIN
  IF p_kind = 'school' THEN
    SELECT state INTO v_state FROM public.attendance_registers WHERE id = p_id FOR UPDATE;
  ELSIF p_kind = 'college' THEN
    SELECT state INTO v_state FROM public.college_attendance_sessions WHERE id = p_id FOR UPDATE;
  ELSE
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'kind must be school or college');
  END IF;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'register not found'); END IF;

  IF v_state <> 'submitted' THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'only a submitted register can be locked (state is ' || v_state || ')');
  END IF;

  IF p_kind = 'school' THEN
    UPDATE public.attendance_registers SET state = 'locked', locked_at = now() WHERE id = p_id;
  ELSE
    UPDATE public.college_attendance_sessions SET state = 'locked', locked_at = now() WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('state', 'locked');
END;
$$;

-- ---------------------------------------------------------------------------------------------------
-- Corrections and leave decisions
-- ---------------------------------------------------------------------------------------------------

-- Approve or reject a correction. Approve applies it in the same transaction: the record changes, the register
-- becomes revised, and the correction keeps old and new values (status applied). Someone else must decide.
CREATE OR REPLACE FUNCTION public.decide_correction(p_correction_id uuid, p_decision text, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.attendance_corrections%ROWTYPE;
  v_rec_status text;
  v_rec_decision text;
  v_reg_id uuid;
  v_reg_state text;
BEGIN
  IF p_decision NOT IN ('approve', 'reject') THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'decision must be approve or reject');
  END IF;
  IF p_actor IS NULL THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'who decided is required');
  END IF;

  SELECT * INTO c FROM public.attendance_corrections WHERE id = p_correction_id FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'correction not found'); END IF;
  IF c.status <> 'pending' THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'the correction is already ' || c.status);
  END IF;
  IF p_actor = c.requested_by THEN
    PERFORM public.attendance_fail('SELF_APPROVAL', 'the requester cannot decide their own correction');
  END IF;

  IF p_decision = 'reject' THEN
    UPDATE public.attendance_corrections
       SET status = 'rejected', approver_id = p_actor, decided_at = now() WHERE id = c.id;
    RETURN jsonb_build_object('id', c.id, 'status', 'rejected');
  END IF;

  -- Approve: find the record and its register or session, lock them, and check they still match the request.
  IF c.school_record_id IS NOT NULL THEN
    SELECT status, decision_code, register_id INTO v_rec_status, v_rec_decision, v_reg_id
      FROM public.attendance_records WHERE id = c.school_record_id FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'attendance record not found'); END IF;
    IF v_reg_id IS NOT NULL THEN
      SELECT state INTO v_reg_state FROM public.attendance_registers WHERE id = v_reg_id FOR UPDATE;
    END IF;
  ELSE
    SELECT status, decision_code, session_id INTO v_rec_status, v_rec_decision, v_reg_id
      FROM public.college_attendance_records WHERE id = c.college_record_id FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'attendance record not found'); END IF;
    IF v_reg_id IS NOT NULL THEN
      SELECT state INTO v_reg_state FROM public.college_attendance_sessions WHERE id = v_reg_id FOR UPDATE;
    END IF;
  END IF;

  -- Legacy rows with no register have no state to check or change. Otherwise only accepted attendance is corrected.
  IF v_reg_id IS NOT NULL AND v_reg_state NOT IN ('submitted', 'locked', 'revised') THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'a ' || v_reg_state || ' register cannot be corrected');
  END IF;
  IF c.old_status IS NOT NULL AND c.old_status IS DISTINCT FROM v_rec_status THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'the record changed after the request was made');
  END IF;
  IF c.old_decision IS NOT NULL AND c.old_decision IS DISTINCT FROM v_rec_decision THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'the record changed after the request was made');
  END IF;

  IF c.school_record_id IS NOT NULL THEN
    UPDATE public.attendance_records
       SET status = coalesce(c.new_status, status), decision_code = coalesce(c.new_decision, decision_code)
     WHERE id = c.school_record_id;
    IF v_reg_id IS NOT NULL THEN
      UPDATE public.attendance_registers SET state = 'revised' WHERE id = v_reg_id;
    END IF;
  ELSE
    UPDATE public.college_attendance_records
       SET status = coalesce(c.new_status, status), decision_code = coalesce(c.new_decision, decision_code)
     WHERE id = c.college_record_id;
    IF v_reg_id IS NOT NULL THEN
      UPDATE public.college_attendance_sessions SET state = 'revised' WHERE id = v_reg_id;
    END IF;
  END IF;

  UPDATE public.attendance_corrections
     SET status = 'applied', approver_id = p_actor, decided_at = now() WHERE id = c.id;
  RETURN jsonb_build_object('id', c.id, 'status', 'applied');
END;
$$;

-- Approve or reject a leave request and record the decision code. The factual attendance status is never touched.
-- Applying an approved leave to attendance units waits for the answer on pending requests (Q3).
CREATE OR REPLACE FUNCTION public.decide_leave(p_leave_id uuid, p_decision text, p_decision_code text, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  l public.attendance_leave_requests%ROWTYPE;
BEGIN
  IF p_decision NOT IN ('approve', 'reject') THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'decision must be approve or reject');
  END IF;
  IF p_actor IS NULL THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'who decided is required');
  END IF;

  SELECT * INTO l FROM public.attendance_leave_requests WHERE id = p_leave_id FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.attendance_fail('NOT_FOUND', 'leave request not found'); END IF;
  IF l.status <> 'pending' THEN
    PERFORM public.attendance_fail('INVALID_STATE', 'the leave request is already ' || l.status);
  END IF;
  IF p_actor = l.requested_by THEN
    PERFORM public.attendance_fail('SELF_APPROVAL', 'the requester cannot decide their own leave request');
  END IF;

  UPDATE public.attendance_leave_requests
     SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
         approver_id = p_actor, decided_at = now(),
         decision_code = CASE WHEN p_decision = 'approve' THEN nullif(btrim(p_decision_code), '') ELSE NULL END
   WHERE id = l.id;
  RETURN jsonb_build_object('id', l.id, 'status', CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END);
END;
$$;

-- The approved policy that applies to an institution on a date, or null when none does (PRD 7.1).
-- Institution level only for now: cohort and offering policies can be stored but are ignored here until the
-- meaning of "cohort" (Q2) and "compatible attendance profile" (Q5) is decided.
-- Two approved institution policies on one date are refused by the table (attendance_policies_no_overlap);
-- should that rule ever be missing, the function still refuses to guess.
CREATE OR REPLACE FUNCTION public.resolve_attendance_policy(p_kind text, p_institution_id uuid, p_date date)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('school', 'college') OR p_institution_id IS NULL OR p_date IS NULL THEN
    PERFORM public.attendance_fail('VALIDATION_ERROR', 'kind, institution and date are required');
  END IF;

  SELECT array_agg(id ORDER BY id) INTO v_ids
    FROM public.attendance_policies
   WHERE state = 'approved'
     AND scope_level = 'institution'
     AND ((p_kind = 'school' AND school_id = p_institution_id) OR (p_kind = 'college' AND college_id = p_institution_id))
     AND effective_from <= p_date
     AND (effective_to IS NULL OR effective_to >= p_date);

  IF v_ids IS NULL THEN
    RETURN NULL;
  END IF;
  IF array_length(v_ids, 1) > 1 THEN
    PERFORM public.attendance_fail('POLICY_AMBIGUOUS', 'more than one approved policy applies on this date');
  END IF;
  RETURN v_ids[1];
END;
$$;

-- ---------------------------------------------------------------------------------------------------
-- Access: service_role only. EXECUTE goes to PUBLIC by default, and this project's default privileges also
-- grant new functions to anon and authenticated, so all three are revoked explicitly.
-- ---------------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.attendance_fail(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_local_today(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_attendance_policy(text, uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_check_markable(text, date, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_validate_marks(jsonb, uuid[], boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_school_register(uuid, uuid, text, uuid, text, date, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.open_register(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_attendance_draft(text, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discard_attendance_draft(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_school_register(uuid, jsonb, uuid[], uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_college_session(uuid, jsonb, uuid[], uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_register(text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lock_register(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_correction(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_leave(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.attendance_fail(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.attendance_local_today(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_attendance_policy(text, uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.attendance_check_markable(text, date, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.attendance_validate_marks(jsonb, uuid[], boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_school_register(uuid, uuid, text, uuid, text, date, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.open_register(text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_attendance_draft(text, uuid, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.discard_attendance_draft(text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_school_register(uuid, jsonb, uuid[], uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_college_session(uuid, jsonb, uuid[], uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_register(text, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.lock_register(text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_correction(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_leave(uuid, text, text, uuid) TO service_role;
