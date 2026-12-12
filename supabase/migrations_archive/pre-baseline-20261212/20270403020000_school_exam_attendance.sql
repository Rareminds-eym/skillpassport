BEGIN;
-- Exam attendance shares the existing attendance table; regular rows have no exam/session.
ALTER TABLE public.attendance_records
 ADD COLUMN assessment_id uuid REFERENCES public.assessments(id) ON DELETE CASCADE,
 ADD COLUMN session_id uuid REFERENCES public.exam_timetable(id) ON DELETE CASCADE,
 ADD CONSTRAINT attendance_exam_scope CHECK ((assessment_id IS NULL AND session_id IS NULL) OR (assessment_id IS NOT NULL AND session_id IS NOT NULL AND slot_id IS NULL)),
 ADD CONSTRAINT attendance_exam_learner_unique UNIQUE(session_id,learner_id);
CREATE OR REPLACE FUNCTION public.check_attendance_slot_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.slot_id IS NULL AND NEW.session_id IS NULL THEN
  RAISE WARNING 'Attendance record created without slot_id for learner_id: %, date: %',NEW.learner_id,NEW.date;
 END IF;
 RETURN NEW;
END $$;
CREATE INDEX attendance_records_exam ON public.attendance_records(assessment_id) WHERE assessment_id IS NOT NULL;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY regular_school_attendance_only ON public.attendance_records AS RESTRICTIVE FOR ALL TO anon,authenticated
 USING(assessment_id IS NULL) WITH CHECK(assessment_id IS NULL);
-- Preserve attendance already stored with legacy school marks.
INSERT INTO public.attendance_records(assessment_id,session_id,learner_id,school_id,date,status,marked_by)
SELECT DISTINCT m.assessment_id,t.id,l.id,a.school_id,t.exam_date,
 CASE WHEN m.is_absent THEN 'absent' WHEN m.is_exempt THEN 'excused' ELSE 'present' END,
 coalesce(m.entered_by,a.created_by)
FROM public.mark_entries m JOIN public.assessments a ON a.id=m.assessment_id AND a.school_id IS NOT NULL
JOIN public.zoho_recruiter_learners l ON l.user_id=m.learner_id AND l.school_id=a.school_id
JOIN public.exam_timetable t ON t.assessment_id=a.id AND (t.subject_id::text=m.subject_id OR EXISTS(
 SELECT 1 FROM jsonb_array_elements(a.syllabus_coverage->'subjects') subject WHERE subject->>'id'=m.subject_id AND subject->>'name'=t.course_name))
WHERE coalesce(m.entered_by,a.created_by) IS NOT NULL
ON CONFLICT(session_id,learner_id) DO NOTHING;
-- Reuse invigilator_type='chief' for the invigilator responsible for attendance.
CREATE FUNCTION public.school_exam_attendance_owner(p_session_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT invigilator_id FROM public.invigilator_assignments WHERE exam_timetable_id=p_session_id
 ORDER BY coalesce(invigilator_type='chief',false) DESC,created_at,id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.school_exam_attendance_owner(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.school_exam_attendance_owner(uuid) TO service_role;
-- Existing published duties remain immutable; the owner helper supplies their legacy default.
WITH ranked AS (
 SELECT i.id,row_number() OVER(PARTITION BY i.exam_timetable_id ORDER BY coalesce(i.invigilator_type='chief',false) DESC,i.created_at,i.id) AS priority
 FROM public.invigilator_assignments i JOIN public.exam_timetable t ON t.id=i.exam_timetable_id
 JOIN public.assessments a ON a.id=t.assessment_id WHERE a.school_id IS NOT NULL AND a.status<>'published' AND NOT coalesce(a.is_locked,false) AND NOT coalesce(a.is_published,false)
)
UPDATE public.invigilator_assignments i SET invigilator_type=CASE WHEN ranked.priority=1 THEN 'chief' ELSE 'regular' END
FROM ranked WHERE ranked.id=i.id AND (ranked.priority=1 OR i.invigilator_type='chief');
CREATE FUNCTION public.guard_school_exam_invigilator() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE session public.exam_timetable; exam public.assessments;
BEGIN
 SELECT * INTO session FROM public.exam_timetable WHERE id=NEW.exam_timetable_id;
 SELECT * INTO exam FROM public.assessments WHERE id=session.assessment_id FOR UPDATE;
 IF exam.school_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (OLD.exam_timetable_id,OLD.invigilator_id) IS DISTINCT FROM (NEW.exam_timetable_id,NEW.invigilator_id) THEN RAISE EXCEPTION 'Remove this duty and assign a new one instead.'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('school-exam-invigilator:'||NEW.invigilator_id::text,0));
 IF EXISTS(SELECT 1 FROM public.invigilator_assignments i WHERE i.exam_timetable_id=NEW.exam_timetable_id AND i.invigilator_id=NEW.invigilator_id AND i.id<>NEW.id) THEN
  RAISE EXCEPTION 'This teacher is already assigned to this exam session.';
 END IF;
 IF EXISTS(SELECT 1 FROM public.invigilator_assignments i WHERE i.invigilator_id=NEW.invigilator_id AND i.exam_timetable_id<>NEW.exam_timetable_id
 AND i.duty_date=NEW.duty_date AND i.duty_start_time<NEW.duty_end_time AND i.duty_end_time>NEW.duty_start_time) THEN
  RAISE EXCEPTION 'This teacher already has another exam duty at this time.';
 END IF;
 IF TG_OP='INSERT' AND NOT EXISTS(SELECT 1 FROM public.invigilator_assignments WHERE exam_timetable_id=NEW.exam_timetable_id) THEN NEW.invigilator_type:='chief'; END IF;
 IF NEW.invigilator_type='chief' AND EXISTS(SELECT 1 FROM public.invigilator_assignments WHERE exam_timetable_id=NEW.exam_timetable_id AND invigilator_type='chief' AND id<>NEW.id) THEN
  RAISE EXCEPTION 'Select one attendance owner for this session.';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_school_exam_invigilator() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_school_exam_invigilator BEFORE INSERT OR UPDATE ON public.invigilator_assignments FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_invigilator();
CREATE FUNCTION public.promote_school_exam_attendance_owner() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.exam_timetable t JOIN public.assessments a ON a.id=t.assessment_id WHERE t.id=OLD.exam_timetable_id AND a.school_id IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM public.invigilator_assignments WHERE exam_timetable_id=OLD.exam_timetable_id AND invigilator_type='chief') THEN
 UPDATE public.invigilator_assignments SET invigilator_type='chief' WHERE id=(SELECT id FROM public.invigilator_assignments WHERE exam_timetable_id=OLD.exam_timetable_id ORDER BY created_at,id LIMIT 1);
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.promote_school_exam_attendance_owner() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER promote_school_exam_attendance_owner AFTER DELETE ON public.invigilator_assignments FOR EACH ROW EXECUTE FUNCTION public.promote_school_exam_attendance_owner();
CREATE FUNCTION public.set_school_exam_attendance_owner(p_session_id uuid,p_school_id uuid,p_actor_id uuid,p_assignment_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public AS $$
DECLARE exam public.assessments;
BEGIN
 SELECT a.* INTO exam FROM public.assessments a JOIN public.exam_timetable t ON t.assessment_id=a.id WHERE t.id=p_session_id AND a.school_id=p_school_id FOR UPDATE OF a;
 IF NOT FOUND OR exam.is_locked OR exam.is_published OR exam.status='published' THEN RAISE EXCEPTION 'Exam session is missing or published results are locked.'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.invigilator_assignments i JOIN public.school_educators e ON e.user_id=i.invigilator_id
 WHERE i.id=p_assignment_id AND i.exam_timetable_id=p_session_id AND e.school_id=p_school_id AND e.account_status='active') THEN RAISE EXCEPTION 'Select an active invigilator assigned to this session.'; END IF;
 UPDATE public.invigilator_assignments SET invigilator_type='regular' WHERE exam_timetable_id=p_session_id AND invigilator_type='chief' AND id<>p_assignment_id;
 UPDATE public.invigilator_assignments SET invigilator_type='chief' WHERE id=p_assignment_id;
END $$;
REVOKE ALL ON FUNCTION public.set_school_exam_attendance_owner(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_school_exam_attendance_owner(uuid,uuid,uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.save_school_exam_attendance(p_session_id uuid,p_school_id uuid,p_actor_id uuid,p_entries jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public AS $$
DECLARE session public.exam_timetable; exam public.assessments; exam_subject jsonb;
BEGIN
 SELECT * INTO session FROM public.exam_timetable WHERE id=p_session_id AND school_id=p_school_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exam session not found.'; END IF;
 SELECT * INTO exam FROM public.assessments WHERE id=session.assessment_id AND school_id=p_school_id FOR UPDATE;
 IF NOT FOUND OR exam.is_locked OR exam.is_published OR exam.status='published' THEN RAISE EXCEPTION 'Published results are locked.'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.school_educators e JOIN public.organization_members m ON m.user_id=e.user_id AND m.organization_id=e.school_id AND m.status='active'
  WHERE e.user_id=p_actor_id AND e.school_id=p_school_id AND e.account_status='active') OR
 NOT EXISTS(SELECT 1 FROM public.invigilator_assignments WHERE exam_timetable_id=session.id AND invigilator_id=p_actor_id) THEN RAISE EXCEPTION 'Only an assigned invigilator can record attendance.'; END IF;
 IF public.school_exam_attendance_owner(session.id) IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'Only the attendance owner can record attendance. Other invigilators can view it.'; END IF;
 IF exam.timetable_published_at IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(exam.published_timetable) t WHERE t->>'id'=session.id::text AND t->>'exam_date'=session.exam_date::text AND (t->>'start_time')::time=session.start_time AND (t->>'end_time')::time=session.end_time AND t->>'room'=session.room)
 THEN RAISE EXCEPTION 'Publish the latest timetable before recording attendance.'; END IF;
 IF (session.exam_date+session.start_time) AT TIME ZONE 'Asia/Kolkata'>now() THEN RAISE EXCEPTION 'Attendance opens when the exam session starts (IST).'; END IF;
 SELECT value INTO exam_subject FROM jsonb_array_elements(exam.syllabus_coverage->'subjects') WHERE value->>'id'=session.subject_id::text OR value->>'name'=session.course_name LIMIT 1;
 IF exam_subject IS NULL THEN RAISE EXCEPTION 'Subject not found in this exam.'; END IF;
 IF EXISTS(SELECT 1 FROM public.mark_entries WHERE assessment_id=exam.id AND subject_id=exam_subject->>'id') THEN
 RAISE EXCEPTION 'Attendance is locked because marks entry has started. Contact your administrator.'; END IF;
 IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Attendance entries are required.'; END IF;
 IF jsonb_array_length(p_entries)=0 OR jsonb_array_length(p_entries)>2000 OR
 (SELECT count(DISTINCT value->>'learner_id') FROM jsonb_array_elements(p_entries))<>jsonb_array_length(p_entries) OR
 EXISTS(SELECT 1 FROM jsonb_array_elements(p_entries) r WHERE coalesce(r->>'status','') NOT IN ('present','absent') OR NOT EXISTS(
 SELECT 1 FROM public.zoho_recruiter_learners l WHERE l.id::text=r->>'learner_id' AND l.school_id=p_school_id AND l.user_id IS NOT NULL
 AND NOT coalesce(l.is_deleted,false) AND exam.target_classes->'class_ids' ? l.school_class_id::text)) OR
 (SELECT count(*) FROM public.zoho_recruiter_learners l WHERE l.school_id=p_school_id AND NOT coalesce(l.is_deleted,false) AND exam.target_classes->'class_ids' ? l.school_class_id::text)<>jsonb_array_length(p_entries)
 THEN RAISE EXCEPTION 'Record attendance for every learner in the exam classes.'; END IF;
 INSERT INTO public.attendance_records(assessment_id,session_id,learner_id,school_id,date,status,marked_by)
 SELECT exam.id,session.id,l.id,p_school_id,session.exam_date,r->>'status',p_actor_id FROM jsonb_array_elements(p_entries) r
 JOIN public.zoho_recruiter_learners l ON l.id::text=r->>'learner_id' AND l.school_id=p_school_id
 ON CONFLICT(session_id,learner_id) DO UPDATE SET status=excluded.status,marked_by=excluded.marked_by,updated_at=now();
END; $$;
REVOKE ALL ON FUNCTION public.save_school_exam_attendance(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_school_exam_attendance(uuid,uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.apply_school_exam_attendance_to_marks() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE exam public.assessments; exam_subject jsonb; expected integer; recorded integer; absent boolean; exempt boolean;
BEGIN
 SELECT * INTO exam FROM public.assessments WHERE id=NEW.assessment_id FOR UPDATE;
 IF exam.school_id IS NULL THEN RETURN NEW; END IF;
 SELECT value INTO exam_subject FROM jsonb_array_elements(exam.syllabus_coverage->'subjects') WHERE value->>'id'=NEW.subject_id;
 SELECT count(*),count(a.session_id),bool_or(a.status='absent'),bool_and(a.status='excused') INTO expected,recorded,absent,exempt
 FROM jsonb_array_elements(exam.published_timetable) t LEFT JOIN public.attendance_records a
 ON a.session_id=(t->>'id')::uuid AND a.assessment_id=exam.id AND EXISTS(SELECT 1 FROM public.learners l WHERE l.id=a.learner_id AND l.user_id=NEW.learner_id)
 WHERE t->>'subject_id'=NEW.subject_id OR t->>'course_name'=exam_subject->>'name';
 IF expected=0 OR recorded<>expected THEN RAISE EXCEPTION 'Ask the invigilator to record attendance before entering marks.'; END IF;
 NEW.is_absent=coalesce(absent,false); NEW.is_exempt=NOT NEW.is_absent AND coalesce(exempt,false);
 IF NEW.is_absent OR NEW.is_exempt THEN NEW.marks_obtained=NULL; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.apply_school_exam_attendance_to_marks() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER apply_school_exam_attendance BEFORE INSERT OR UPDATE ON public.mark_entries FOR EACH ROW EXECUTE FUNCTION public.apply_school_exam_attendance_to_marks();
CREATE FUNCTION public.guard_school_exam_attendance_schedule() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.attendance_records WHERE assessment_id=OLD.assessment_id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Attendance has been recorded. This exam session cannot be removed.'; END IF;
  IF (OLD.exam_date,OLD.start_time,OLD.end_time,OLD.subject_id,OLD.course_name,OLD.assessment_id) IS DISTINCT FROM
     (NEW.exam_date,NEW.start_time,NEW.end_time,NEW.subject_id,NEW.course_name,NEW.assessment_id) THEN
   RAISE EXCEPTION 'Attendance has been recorded. This exam session cannot be rescheduled.';
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.guard_school_exam_attendance_schedule() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_school_exam_attendance_schedule BEFORE UPDATE OR DELETE ON public.exam_timetable
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_attendance_schedule();
DO $migration$
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('public.check_attendance_alerts()'::regprocedure);
 definition:=replace(definition,'WHERE learner_id = v_learner.id','WHERE assessment_id IS NULL AND learner_id = v_learner.id');
 EXECUTE definition;
END $migration$;
COMMIT;

-- Commit the admin's complete draft atomically. Notifications fire only for committed duties.
CREATE OR REPLACE FUNCTION public.save_school_exam_invigilation(p_assessment_id uuid,p_school_id uuid,p_actor_id uuid,p_entries jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public AS $$
DECLARE exam public.assessments; entry record;
BEGIN
 SELECT * INTO exam FROM public.assessments WHERE id=p_assessment_id AND school_id=p_school_id FOR UPDATE;
 IF NOT FOUND OR exam.is_locked OR exam.is_published OR exam.status='published' THEN
  RAISE EXCEPTION 'Exam not found or published results are locked.';
 END IF;
 IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' OR jsonb_array_length(p_entries)>1000 THEN
  RAISE EXCEPTION 'Provide a valid invigilation list.';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(session_id uuid,invigilator_id uuid,attendance_owner boolean)
 LEFT JOIN public.exam_timetable t ON t.id=e.session_id AND t.assessment_id=exam.id AND t.school_id=p_school_id
 WHERE t.id IS NULL OR e.attendance_owner IS NULL OR NOT EXISTS(
 SELECT 1 FROM public.school_educators se WHERE se.user_id=e.invigilator_id AND se.school_id=p_school_id AND se.account_status='active')) THEN
  RAISE EXCEPTION 'Choose valid exam sessions and active school teachers.';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(session_id uuid,invigilator_id uuid,attendance_owner boolean)
 GROUP BY session_id,invigilator_id HAVING count(*)>1) THEN RAISE EXCEPTION 'A teacher can only be assigned once to each session.'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(session_id uuid,invigilator_id uuid,attendance_owner boolean)
 GROUP BY session_id HAVING count(*) FILTER(WHERE attendance_owner)<>1) THEN RAISE EXCEPTION 'Choose one attendance owner per session.'; END IF;
 -- Lock teachers in a stable order across concurrent exam saves.
 FOR entry IN SELECT DISTINCT invigilator_id FROM jsonb_to_recordset(p_entries) AS e(invigilator_id uuid) ORDER BY invigilator_id LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('school-exam-invigilator:'||entry.invigilator_id::text,0));
 END LOOP;
 DELETE FROM public.invigilator_assignments i USING public.exam_timetable t
 WHERE i.exam_timetable_id=t.id AND t.assessment_id=exam.id AND NOT EXISTS(
 SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(session_id uuid,invigilator_id uuid)
 WHERE e.session_id=i.exam_timetable_id AND e.invigilator_id=i.invigilator_id);
 UPDATE public.invigilator_assignments i SET invigilator_type='regular' FROM public.exam_timetable t
 WHERE i.exam_timetable_id=t.id AND t.assessment_id=exam.id AND i.invigilator_type='chief' AND NOT EXISTS(
 SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(session_id uuid,invigilator_id uuid,attendance_owner boolean)
 WHERE e.session_id=i.exam_timetable_id AND e.invigilator_id=i.invigilator_id AND e.attendance_owner);
 FOR entry IN SELECT e.*,t.exam_date,t.start_time,t.end_time,se.first_name,se.last_name
 FROM jsonb_to_recordset(p_entries) AS e(session_id uuid,invigilator_id uuid,attendance_owner boolean)
 JOIN public.exam_timetable t ON t.id=e.session_id
 JOIN public.school_educators se ON se.user_id=e.invigilator_id AND se.school_id=p_school_id
 ORDER BY e.session_id,e.attendance_owner DESC,e.invigilator_id LOOP
  IF EXISTS(SELECT 1 FROM public.invigilator_assignments WHERE exam_timetable_id=entry.session_id AND invigilator_id=entry.invigilator_id) THEN
   UPDATE public.invigilator_assignments SET invigilator_type=CASE WHEN entry.attendance_owner THEN 'chief' ELSE 'regular' END
   WHERE exam_timetable_id=entry.session_id AND invigilator_id=entry.invigilator_id
   AND invigilator_type IS DISTINCT FROM CASE WHEN entry.attendance_owner THEN 'chief' ELSE 'regular' END;
  ELSE
   INSERT INTO public.invigilator_assignments(exam_timetable_id,invigilator_id,invigilator_name,invigilator_type,duty_date,duty_start_time,duty_end_time,assigned_by)
   VALUES(entry.session_id,entry.invigilator_id,trim(entry.first_name||' '||coalesce(entry.last_name,'')),CASE WHEN entry.attendance_owner THEN 'chief' ELSE 'regular' END,entry.exam_date,entry.start_time,entry.end_time,p_actor_id);
  END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.save_school_exam_invigilation(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_school_exam_invigilation(uuid,uuid,uuid,jsonb) TO service_role;
